"""12/9 모델 인계물 만들기·검증 (결정 D16, WBS 4.1.6).

    python -m ml.pipeline.handoff            # 모델 8개 학습·저장 + manifest 작성 + 다시 불러 검증
    python -m ml.pipeline.handoff --verify   # 받은 쪽: 해시·버전·입력 열·기준 예측만 다시 확인

만드는 것 (ml/models/handoff/):
- 분류 4개: 냉각기·밸브·펌프·축압기 모두 StandardScaler + LDA (D7)
- 회귀 4개 (건강 지수 0~1): 펌프·밸브 RandomForest(300그루), 냉각기·축압기 StandardScaler + Ridge (D7)
- manifest.json: 입력 열 415개 순서, 등급 매핑, 라이브러리 버전, 파일 SHA-256, 기준 사이클 예측값

학습 데이터는 UCI 2,205 사이클 전체(D8 특징 415개, ml/experiments/soa/features.py)다. 하이퍼파라미터는 화면 결과 파일을
만드는 export_lda_health.py와 같다. 성능 수치는 학습에 쓴 데이터로 잰 값이 아니라, 화면 결과 파일과 같은
시간 순서 블록 5-fold 값을 manifest에 옮겨 적는다(학습 데이터 점수는 참고로만 따로 적는다).

저장소에 올린 파일은 백엔드 Docker와 같은 환경(Python 3.10, scikit-learn 1.7.2, numpy 2.2.6)에서
ml/pipeline/handoff_docker.sh로 만들었다. 다른 버전에서 --verify를 돌리면 "라이브러리 버전 다름"으로 알려 준다.

백엔드 입력: data/processed/hyd_cycles_v2.csv의 특징 열이 manifest의 inputColumns와 같은 이름·같은 순서다
(cycle·라벨 열 제외). 모델 파일은 scikit-learn 버전이 다르면 불러오지 못하거나 결과가 달라질 수 있으니
manifest의 libraries와 같은 버전을 쓴다.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import platform
import subprocess
import sys
import time
import warnings
from pathlib import Path

import numpy as np

from ml.pipeline.steps import FEED_KEY, GRADES, MODELS, ROOT, SOA, _summarize_warnings

OUT = MODELS / "handoff"
PARTS = ("cooler", "valve", "pump", "acc")
REGRESSOR = {"cooler": "Ridge", "valve": "RandomForest", "pump": "RandomForest", "acc": "Ridge"}
# 기준 사이클: 블록마다 처음·가운데·끝과 상태가 바뀌는 지점 몇 개. 받은 쪽은 이 사이클의 예측이 같은지 본다.
REFERENCE_CYCLES = (1, 100, 221, 441, 442, 600, 882, 883, 1100, 1323, 1324, 1500, 1764, 1765, 2000, 2205)


def _sha256(path: Path) -> str:
    """파일 해시(1 MB씩 읽음). manifest에 적어 두고 받는 쪽이 같은 파일인지 확인한다."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _libraries() -> dict:
    """모델을 만든 Python·라이브러리 버전. 버전이 다르면 joblib 모델을 읽어도 결과가 달라질 수 있어 함께 기록한다."""
    import joblib
    import pandas
    import sklearn

    return {"python": platform.python_version(), "scikit-learn": sklearn.__version__, "numpy": np.__version__,
            "pandas": pandas.__version__, "joblib": joblib.__version__}


def _git_commit() -> str | None:
    """인계물을 만든 코드 커밋(짧은 해시). git이 없는 환경(도커 등)이면 None."""
    try:
        return subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True, text=True,
                              check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def _data():
    """학습 데이터: D8 특징 415개 × 2,205 사이클, 라벨, 건강 지수 정답. 모양이나 값이 틀리면 바로 멈춘다."""
    sys.path.insert(0, str(SOA))
    from features import health_index, load  # noqa: PLC0415 - D8 단일 특징 출처

    _, X, prof = load()
    if X.shape != (2205, 415) or not np.isfinite(X.to_numpy()).all():
        raise ValueError("D8 특징 415개 × 2,205 사이클이 아님")
    return X, prof, health_index(prof)


def _models():
    """채택 모델(D7) 생성 함수. 분류 = 표준화 + LDA, 회귀 = 밸브·펌프 RF(300그루, seed 0), 냉각기·축압기 표준화 + Ridge."""
    from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
    from sklearn.ensemble import RandomForestRegressor
    from sklearn.linear_model import Ridge
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import StandardScaler

    def classifier():
        return make_pipeline(StandardScaler(), LinearDiscriminantAnalysis())

    def regressor(part):
        if REGRESSOR[part] == "RandomForest":
            return RandomForestRegressor(n_estimators=300, n_jobs=4, random_state=0)
        return make_pipeline(StandardScaler(), Ridge(alpha=1.0, solver="svd"))

    return classifier, regressor


def _reference(classifiers: dict, regressors: dict, X) -> list[dict]:
    """기준 사이클 16개의 예측(등급·최대 확률·건강 지수). 받는 쪽이 같은 값이 나오는지 비교하는 정답표다."""
    rows = X.iloc[[cycle - 1 for cycle in REFERENCE_CYCLES]]
    result = [{"sourceCycle": cycle} for cycle in REFERENCE_CYCLES]
    for part in PARTS:
        labels = classifiers[part].predict(rows)
        probabilities = classifiers[part].predict_proba(rows)
        health = regressors[part].predict(rows)
        for index, row in enumerate(result):
            row[FEED_KEY[part]] = {
                "label": int(labels[index]),
                "grade": GRADES[part][int(labels[index])],
                "maxProbability": round(float(probabilities[index].max()), 6),
                "health": round(float(health[index]), 6),
            }
    return result


def _screen_scores() -> dict:
    """화면 결과 파일과 같은 블록 5-fold 성능 (배포 manifest의 blockCvF1)."""
    deployed = MODELS / "manifest.json"
    if not deployed.exists():
        return {}
    manifest = json.loads(deployed.read_text(encoding="utf-8"))
    return {"modelVersion": manifest.get("modelVersion"), "blockCvF1": manifest.get("blockCvF1")}


def build() -> dict:
    """전체 데이터로 인계 모델 8개(분류 4 + 회귀 4)를 학습해 저장하고, 해시·버전·기준 예측을 manifest에 적는다."""
    import joblib
    from sklearn.metrics import f1_score, mean_absolute_error

    X, prof, hi = _data()
    classifier, regressor = _models()
    OUT.mkdir(parents=True, exist_ok=True)
    classifiers, regressors, files, training = {}, {}, {}, {}
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        for part in PARTS:
            key = FEED_KEY[part]
            y = prof[part].to_numpy()
            classifiers[part] = classifier().fit(X, y)
            regressors[part] = regressor(part).fit(X, hi[part])
            for kind, model in (("classifier", classifiers[part]), ("health", regressors[part])):
                path = OUT / f"{key}_{kind}.joblib"
                joblib.dump(model, path, compress=3)
                files[f"{key}_{kind}"] = path.name
            training[key] = {
                "trainMacroF1": round(float(f1_score(y, classifiers[part].predict(X), average="macro")), 4),
                "trainHealthMae": round(float(mean_absolute_error(
                    hi[part], np.clip(regressors[part].predict(X), 0, 1))), 4),
            }
    for item in _summarize_warnings(caught):
        print(f"[학습 경고] {item['category']} ×{item['count']}: {item['message']}", file=sys.stderr)

    manifest = {
        "handoff": "D16 · 12/9 모델 인계 (분류 4 + 회귀 4)",
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "gitCommit": _git_commit(),
        "trainingData": {
            "source": "UCI hydraulic 2,205 사이클 전체 (raw/profile.txt + 센서 원본)",
            "features": "D8 v2 415개 (ml/experiments/soa/features.py)",
            "profileSha256": hashlib.sha256((ROOT / "data" / "raw" / "profile.txt").read_bytes()).hexdigest()
            if (ROOT / "data" / "raw" / "profile.txt").exists() else None,
            "backendCsv": "data/processed/hyd_cycles_v2.csv (특징 열이 inputColumns와 같은 이름·순서)",
        },
        "inputColumns": list(X.columns),
        "components": {
            FEED_KEY[part]: {
                "classifier": {"file": files[f"{FEED_KEY[part]}_classifier"], "model": "StandardScaler + LDA",
                               "output": "UCI 원래 라벨값", "labels": {str(k): v for k, v in GRADES[part].items()}},
                "health": {"file": files[f"{FEED_KEY[part]}_health"],
                           "model": ("RandomForestRegressor(n_estimators=300, random_state=0)"
                                     if REGRESSOR[part] == "RandomForest" else "StandardScaler + Ridge(alpha=1.0)"),
                           "output": "건강 지수 (1 = 정상, 0 = 고장 직전). 화면은 0~1로 자름"},
                **({"lowConfidence": True, "note": "목표 F1 0.85 미달. 냉각기 위험(3%) 예측 시 판정 보류 (D12)"}
                   if part == "acc" else {}),
            } for part in PARTS
        },
        "evaluation": {
            "official": "시간 순서 블록 5-fold, 학습에서 뺀 블록 예측 (화면 결과 파일과 같은 값)",
            **_screen_scores(),
            "trainingFit": training,
            "trainingFitNote": "학습에 쓴 데이터로 잰 값이라 성능 근거로 쓰지 않음 (불러오기 확인용)",
        },
        "libraries": _libraries(),
        "files": {name: {"sha256": _sha256(OUT / name), "bytes": (OUT / name).stat().st_size}
                  for name in sorted(files.values())},
        "referencePredictions": _reference(classifiers, regressors, X),
        "timeAssumption": "1 Cycle = 가상 1일 (D13)",
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"저장: {OUT} (모델 {len(files)}개 + manifest.json)")
    return manifest


def verify() -> dict:
    """받은 쪽 확인: 파일 해시, 라이브러리 버전, 입력 열, 기준 사이클 예측이 manifest와 같은지."""
    import joblib

    manifest = json.loads((OUT / "manifest.json").read_text(encoding="utf-8"))
    problems = []
    for name, meta in manifest["files"].items():
        if _sha256(OUT / name) != meta["sha256"]:
            problems.append(f"해시 다름: {name}")
    current = _libraries()
    mismatched = {k: (v, current.get(k)) for k, v in manifest["libraries"].items()
                  if k in ("scikit-learn", "numpy") and current.get(k) != v}
    if mismatched:
        problems.append(f"라이브러리 버전 다름 (manifest, 지금): {mismatched}")
    X, _, _ = _data()
    if list(X.columns) != manifest["inputColumns"]:
        problems.append("입력 열 이름·순서가 manifest와 다름")
    classifiers, regressors = {}, {}
    for part in PARTS:
        component = manifest["components"][FEED_KEY[part]]
        classifiers[part] = joblib.load(OUT / component["classifier"]["file"])
        regressors[part] = joblib.load(OUT / component["health"]["file"])
    again = _reference(classifiers, regressors, X)
    for expected, actual in zip(manifest["referencePredictions"], again):
        for key, value in expected.items():
            if key == "sourceCycle":
                continue
            got = actual[key]
            if (value["label"] != got["label"] or abs(value["health"] - got["health"]) > 1e-6
                    or abs(value["maxProbability"] - got["maxProbability"]) > 1e-6):
                problems.append(f"기준 예측 다름: 사이클 {expected['sourceCycle']} {key}")
    result = {"ok": not problems, "problems": problems, "checkedCycles": len(again), "libraries": current}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return result


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--verify", action="store_true", help="저장된 인계물만 다시 확인")
    args = parser.parse_args()
    if not args.verify:
        build()
    if not verify()["ok"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
