"""고로쇠 재학습 파이프라인 단계 (결정 D9, Airflow).

UCI 2,205 사이클을 시간 순서대로 441 사이클씩 5개 블록으로 나눠 "새 데이터가 블록 단위로 도착한다"고 본다.
블록 k가 도착하면 블록 1..k-1로 학습하고 새로 도착한 블록 k로 평가한다(미래 데이터로 미리 학습하지 않는 평가).
게이트를 통과하고 5개 블록이 모두 모였을 때만 화면용 결과 파일(블록 5-fold, 학습에서 뺀 블록 예측)을 다시 만들어
ml/models에 배포한다. 백엔드는 파일이 바뀌면 다음 요청부터 새 결과를 읽고 /api/health의 modelVersion으로 알린다.

각 단계는 Airflow 없이도 돈다 (python -m ml.pipeline --blocks 5). Airflow DAG(dags/gorosteel_retrain.py)는
이 함수들을 순서대로 부를 뿐이다. 단계 사이 자료는 run_dir 아래 파일로 넘긴다.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import warnings
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SOA = ROOT / "ml" / "experiments" / "soa"
RUL = ROOT / "ml" / "experiments" / "round2" / "rul"
MODELS = Path(os.environ.get("GOROSTEEL_MODEL_DIR", ROOT / "ml" / "models"))
RUNS = Path(os.environ.get("GOROSTEEL_RUN_DIR", ROOT / "ml" / "pipeline" / "runs"))

BLOCK = 441
BLOCKS = 5
FEATURES = 415
PARTS = ("cooler", "valve", "pump", "acc")
FEED_KEY = {"cooler": "cooler", "valve": "valve", "pump": "pump", "acc": "accumulator"}
GRADES = {
    "cooler": {100: "normal", 20: "caution", 3: "risk"},
    "valve": {100: "normal", 90: "observe", 80: "caution", 73: "risk"},
    "pump": {0: "normal", 1: "caution", 2: "risk"},
    "acc": {130: "normal", 115: "observe", 100: "caution", 90: "risk"},
}
# 게이트: 냉각기·밸브·펌프는 새 블록 macro F1 0.85 이상 (요구사항 분류 목표).
# 축압기는 목표 미달 상태로 쓰기로 했으므로(D12, 신뢰도 낮음·참고) 막지 않고 표시만 한다.
F1_TARGET = 0.85
GATED = ("cooler", "valve", "pump")
DEPLOY_FILES = ("uci-lda-health.json", "pf-curves.json")


def _features():
    """D8 특징 415개(X), 실험 라벨(prof), 부품별 건강 지수 정답을 soa/features.py에서 읽는다(학습·서버와 같은 함수)."""
    sys.path.insert(0, str(SOA))
    from features import health_index, load  # noqa: PLC0415 - soa/features.py is the single feature source (D8)

    _, X, prof = load()
    return X, prof, health_index(prof)


def _write(path: Path, value) -> None:
    """단계 결과를 실행 폴더에 JSON으로 남긴다. 다음 단계와 Airflow 로그가 이 파일을 읽는다."""
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, default=float), encoding="utf-8")


def _read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def new_run(blocks: int, corrupt: str | None = None, run_id: str | None = None) -> Path:
    """실행 폴더(runs/<시각>-b<블록 수>)를 만들고 run.json에 조건을 적는다.

    blocks = 지금까지 도착한 블록 수(1~5), corrupt = 게이트 실패를 일부러 보는 시험용 오류(labels·sensor).
    """
    if not 1 <= blocks <= BLOCKS:
        raise ValueError(f"blocks must be 1..{BLOCKS}")
    run_id = run_id or time.strftime("%Y%m%d-%H%M%S") + f"-b{blocks}"
    run_dir = RUNS / run_id
    run_dir.mkdir(parents=True, exist_ok=True)
    _write(run_dir / "run.json", {"runId": run_id, "blocks": blocks, "corrupt": corrupt,
                                  "startedAt": time.strftime("%Y-%m-%dT%H:%M:%S")})
    return run_dir


def ingest(run_dir: Path) -> dict:
    """1. 수집: 도착한 블록까지의 사이클만 꺼낸다. corrupt로 데이터 오류 시나리오(게이트 실패 시험)를 만든다."""
    run = _read(run_dir / "run.json")
    X, prof, _ = _features()
    n = run["blocks"] * BLOCK
    arrived_X, arrived_prof = X.iloc[:n].copy(), prof.iloc[:n].copy()
    new = slice((run["blocks"] - 1) * BLOCK, n)
    if run["corrupt"] == "labels":       # 새 블록 라벨이 뒤섞여 들어온 경우
        rng = np.random.default_rng(0)
        for part in PARTS:
            arrived_prof.iloc[new, arrived_prof.columns.get_loc(part)] = rng.permutation(arrived_prof[part].iloc[new].to_numpy())
    elif run["corrupt"] == "sensor":     # 새 블록에서 PS1 센서 값이 끊긴 경우
        columns = [c for c in arrived_X.columns if c.startswith("PS1_")]
        arrived_X.iloc[new, [arrived_X.columns.get_loc(c) for c in columns]] = np.nan
    elif run["corrupt"]:
        raise ValueError(f"unknown corrupt scenario {run['corrupt']}")
    pd.to_pickle((arrived_X, arrived_prof), run_dir / "arrived.pkl")
    raw = ROOT / "data" / "raw" / "profile.txt"
    result = {"cycles": n, "newBlock": run["blocks"], "newCycles": [new.start + 1, n],
              "profileSha256": hashlib.sha256(raw.read_bytes()).hexdigest() if raw.exists() else None}
    _write(run_dir / "ingest.json", result)
    return result


def quality(run_dir: Path) -> dict:
    """2. 품질 점검: 특징 수 415, 결측·무한값 없음, 라벨이 정해진 등급, PS4 제외(D1)."""
    X, prof = pd.read_pickle(run_dir / "arrived.pkl")
    problems = []
    if X.shape[1] != FEATURES:
        problems.append(f"특징 수 {X.shape[1]} (기대 {FEATURES})")
    bad = ~np.isfinite(X.to_numpy(dtype=float))
    if bad.any():
        rows = np.flatnonzero(bad.any(axis=1))
        problems.append(f"결측·무한값 {int(bad.sum())}개 (사이클 {rows[0] + 1}–{rows[-1] + 1})")
    if any(c.startswith("PS4_") for c in X.columns):
        problems.append("PS4 특징 포함 (D1에서 제외)")
    for part in PARTS:
        unknown = sorted(set(prof[part]) - set(GRADES[part]))
        if unknown:
            problems.append(f"{part} 미정의 등급 {unknown}")
    result = {"passed": not problems, "problems": problems, "features": X.shape[1], "cycles": len(X),
              "stableCycles": int((prof["stable"] == 0).sum())}
    _write(run_dir / "quality.json", result)
    return result


def train_evaluate(run_dir: Path) -> dict:
    """3–4. 학습·평가: 블록 1..k-1로 학습, 새 블록 k로 평가 (LDA 분류, 건강 지수는 펌프·밸브 RF / 냉각기·축압기 Ridge)."""
    from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
    from sklearn.ensemble import RandomForestRegressor
    from sklearn.linear_model import Ridge
    from sklearn.metrics import f1_score, mean_absolute_error
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import StandardScaler

    run = _read(run_dir / "run.json")
    if not _read(run_dir / "quality.json")["passed"]:
        result = {"evaluated": False, "reason": "품질 점검 실패"}
        _write(run_dir / "evaluation.json", result)
        return result
    k = run["blocks"]
    if k < 2:
        result = {"evaluated": False, "reason": "학습할 이전 블록이 없음 (블록 1)"}
        _write(run_dir / "evaluation.json", result)
        return result
    X, prof = pd.read_pickle(run_dir / "arrived.pkl")
    sys.path.insert(0, str(SOA))
    from features import health_index  # noqa: PLC0415

    hi = health_index(prof)
    train, test = slice(0, (k - 1) * BLOCK), slice((k - 1) * BLOCK, k * BLOCK)
    parts = {}
    # 학습 경고는 숨기지 않고 모아서 evaluation.json과 로그에 남긴다 (PR #44 리뷰: 이호성).
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        for part in PARTS:
            y = prof[part].to_numpy()
            classifier = make_pipeline(StandardScaler(), LinearDiscriminantAnalysis()).fit(X.iloc[train], y[train])
            predicted = classifier.predict(X.iloc[test])
            regressor = (RandomForestRegressor(n_estimators=100, n_jobs=4, random_state=0) if part in ("pump", "valve")
                         else make_pipeline(StandardScaler(), Ridge(alpha=1.0, solver="svd")))
            regressor.fit(X.iloc[train], hi[part].iloc[train])
            health = np.clip(regressor.predict(X.iloc[test]), 0, 1)
            unseen = sorted(int(v) for v in set(y[test]) - set(y[train]))
            parts[FEED_KEY[part]] = {
                "macroF1": round(float(f1_score(y[test], predicted, average="macro")), 4),
                "healthMae": round(float(mean_absolute_error(hi[part].iloc[test], health)), 4),
                "unseenGrades": unseen,
            }
    raised = _summarize_warnings(caught)
    for item in raised:
        print(f"[학습 경고] {item['category']} ×{item['count']}: {item['message']}", file=sys.stderr)
    result = {"evaluated": True, "trainCycles": [1, (k - 1) * BLOCK], "testCycles": [(k - 1) * BLOCK + 1, k * BLOCK],
              "components": parts, "warnings": raised}
    _write(run_dir / "evaluation.json", result)
    return result


def _summarize_warnings(caught) -> list[dict]:
    """같은 종류·같은 문구의 경고는 한 줄로 묶어 개수와 함께 돌려준다."""
    counts: dict[tuple[str, str], int] = {}
    for item in caught:
        key = (item.category.__name__, str(item.message).splitlines()[0][:300])
        counts[key] = counts.get(key, 0) + 1
    return [{"category": category, "message": message, "count": count} for (category, message), count in counts.items()]


def gate(run_dir: Path) -> dict:
    """5. 게이트: 배포해도 되는지 판단한다. 5개 블록이 다 모였고 기준을 넘을 때만 deploy=True."""
    run = _read(run_dir / "run.json")
    quality_result = _read(run_dir / "quality.json")
    evaluation = _read(run_dir / "evaluation.json")
    reasons, notes = [], []
    if not quality_result["passed"]:
        reasons += [f"품질: {p}" for p in quality_result["problems"]]
    if evaluation.get("evaluated"):
        for part, metrics in evaluation["components"].items():
            if metrics["unseenGrades"]:
                (reasons if part in {FEED_KEY[p] for p in GATED} else notes).append(
                    f"{part}: 학습에 없던 등급 {metrics['unseenGrades']} 등장 · 재학습 데이터 더 필요")
            if part in {FEED_KEY[p] for p in GATED} and metrics["macroF1"] < F1_TARGET:
                reasons.append(f"{part}: 새 블록 F1 {metrics['macroF1']:.3f} < {F1_TARGET}")
        acc = evaluation["components"]["accumulator"]["macroF1"]
        notes.append(f"accumulator: 새 블록 F1 {acc:.3f} · 목표 미달이라 화면은 신뢰도 낮음·참고 (D12), 게이트 제외")
    elif quality_result["passed"]:
        reasons.append(evaluation.get("reason", "평가 없음"))
    passed = not reasons
    deploy = passed and run["blocks"] == BLOCKS
    if passed and not deploy:
        notes.append(f"블록 {run['blocks']}/{BLOCKS} · 평가만 하고 배포는 전체 블록이 모였을 때")
    result = {"passed": passed, "deploy": deploy, "reasons": reasons, "notes": notes}
    _write(run_dir / "gate.json", result)
    return result


def export(run_dir: Path) -> dict:
    """6. 결과 파일 생성: 블록 5-fold 예측(export_lda_health) + RUL·P-F(export_rul)을 staging에 만든다."""
    if not _read(run_dir / "gate.json")["deploy"]:
        return {"exported": False}
    staging = run_dir / "staging"
    staging.mkdir(exist_ok=True)
    feed = staging / "uci-lda-health.json"
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "MPLBACKEND": "Agg"}
    subprocess.run([sys.executable, str(SOA / "export_lda_health.py"), "--output", str(feed)], check=True, env=env)
    subprocess.run([sys.executable, str(RUL / "export_rul.py"), "--feed", str(feed),
                    "--curves", str(staging / "pf-curves.json")], check=True, env=env)
    result = {"exported": True, "files": [str(staging / name) for name in DEPLOY_FILES]}
    _write(run_dir / "export.json", result)
    return result


def _check_cycles(rows: list, total: int) -> None:
    """sourceCycle이 1..total을 빠짐없이, 겹치지 않게, 순서대로 담는지 확인한다.

    F1은 행 순서로 원본 라벨과 맞대므로, 사이클이 중복·누락·뒤섞이면 잘못된 파일도 통과할 수 있다 (PR #44 리뷰: 이호성).
    """
    cycles = [row.get("sourceCycle") for row in rows]
    if any(not isinstance(cycle, int) or isinstance(cycle, bool) for cycle in cycles):
        raise ValueError("sourceCycle이 정수가 아닌 행이 있음")
    outside = sorted({cycle for cycle in cycles if not 1 <= cycle <= total})
    if outside:
        raise ValueError(f"sourceCycle 범위(1~{total}) 밖: {outside[:5]}")
    seen, duplicated = set(), set()
    for cycle in cycles:
        (duplicated if cycle in seen else seen).add(cycle)
    if duplicated:
        raise ValueError(f"sourceCycle 중복: {sorted(duplicated)[:5]}")
    if cycles != list(range(1, total + 1)):
        raise ValueError("sourceCycle이 1부터 순서대로가 아님")


def _verify_feed(feed: dict) -> dict:
    """배포 전 마지막 확인: 결과 파일이 2,205 사이클을 순서대로 모두 담고, 부품마다 등급별 확률이 있는지.

    결과 파일의 판정으로 다시 계산한 부품별 macro F1을 돌려준다(학습 단계 점수와 같아야 한다).
    """
    from sklearn.metrics import f1_score

    X, prof, _ = _features()
    if feed.get("rigId") != "HYD-01" or len(feed.get("cycles", [])) != len(prof):
        raise ValueError("결과 파일이 2,205 사이클 전체를 담지 않음")
    _check_cycles(feed["cycles"], len(prof))
    scores = {}
    for part in PARTS:
        inverse = {grade: label for label, grade in GRADES[part].items()}
        predicted = [inverse[row["components"][FEED_KEY[part]]["predicted"]] for row in feed["cycles"]]
        if any("probabilities" not in row["components"][FEED_KEY[part]] for row in feed["cycles"]):
            raise ValueError(f"{part} 등급별 확률 누락")
        scores[FEED_KEY[part]] = round(float(f1_score(prof[part], predicted, average="macro")), 4)
    return scores


def deploy(run_dir: Path) -> dict:
    """7. 배포: 결과 파일을 검증하고 ml/models에 원자적으로 교체한 뒤 manifest.json을 남긴다."""
    if not _read(run_dir / "gate.json")["deploy"]:
        result = {"deployed": False, "reason": "게이트에서 배포 보류"}
        _write(run_dir / "deploy.json", result)
        return result
    staging = run_dir / "staging"
    feed = _read(staging / "uci-lda-health.json")
    scores = _verify_feed(feed)
    low = [part for part in ("cooler", "valve", "pump") if scores[part] < F1_TARGET]
    if low:
        result = {"deployed": False, "reason": f"전체 블록 5-fold F1 미달: {low}", "blockCvF1": scores}
        _write(run_dir / "deploy.json", result)
        return result
    MODELS.mkdir(parents=True, exist_ok=True)
    for name in DEPLOY_FILES:
        temporary = MODELS / (name + ".tmp")
        shutil.copyfile(staging / name, temporary)
        os.replace(temporary, MODELS / name)
    run = _read(run_dir / "run.json")
    manifest = {
        "modelVersion": feed["version"], "runId": run["runId"], "deployedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "files": list(DEPLOY_FILES), "features": FEATURES, "evaluation": "블록 5-fold (시간 순서 441 사이클씩), 학습에서 뺀 블록 예측",
        "blockCvF1": scores, "lowConfidence": ["accumulator"],
        "data": _read(run_dir / "ingest.json"), "gate": _read(run_dir / "gate.json"),
        "timeAssumption": "1 Cycle = 가상 1일 (D13)",
    }
    _write(MODELS / "manifest.json", manifest)
    result = {"deployed": True, "modelVersion": feed["version"], "blockCvF1": scores}
    _write(run_dir / "deploy.json", result)
    return result


def check_backend(run_dir: Path, url: str | None = None) -> dict:
    """8. 확인: 백엔드 /api/health의 modelVersion이 배포한 버전과 같은지 본다 (백엔드가 없으면 건너뜀)."""
    import urllib.request

    deployed = _read(run_dir / "deploy.json") if (run_dir / "deploy.json").exists() else {}
    url = url or os.environ.get("GOROSTEEL_BACKEND_URL")
    if not deployed.get("deployed") or not url:
        return {"checked": False}
    with urllib.request.urlopen(url.rstrip("/") + "/api/health", timeout=10) as response:
        health = json.loads(response.read())
    result = {"checked": True, "backendModelVersion": health.get("modelVersion"),
              "matches": health.get("modelVersion") == deployed["modelVersion"]}
    _write(run_dir / "backend.json", result)
    return result


STEPS = (ingest, quality, train_evaluate, gate, export, deploy, check_backend)
