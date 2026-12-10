"""P-F 그래프 데이터와 사이클별 RUL 값을 프론트엔드용으로 내보낸다 (D8 특징, 415개).

1) P-F 곡선 (그래프용)
   - soa/04_rul_pf.py의 run()을 그대로 사용: 궤적 단위로 빼고 학습한 건강 지수 예측,
     5사이클 이동 중앙값이 P 경계 아래로 5사이클 연속이면 P 탐지,
     RUL(t) = 다른 궤적의 평균 P-F 간격 - (t - P 탐지 시점)  ("이력 기반 RUL")
   - 출력: results/pf_curves.json, results/pf_curves.png

2) 사이클별 RUL (화면용, ml/models/uci-lda-health.json에 추가)
   - 화면이 쓰는 정적 파일은 사이클마다 독립된 값이어야 하므로 이력 없이 건강 지수만으로 계산
     ("정적 RUL"): 건강 지수가 P와 F 경계 사이를 직선으로 내려간다고 보고
         RUL = 평균 P-F 간격 x (건강 지수 - F 경계) / (P 경계 - F 경계)
     건강 지수가 P 경계 이상이면 아직 열화가 시작되지 않은 것으로 보고 하한만 준다
         (평균 P-F 간격 - P 탐지 지연).
   - 하한(rulLowerCycles) = 점추정 - 검증 궤적 오차의 90% 분위수 (0 미만은 0)
   - 건강 지수는 화면에 이미 표시되는 값(uci-lda-health.json의 health)을 그대로 쓴다.
   - 검증된 부품만 rulValidated=true: 펌프·밸브. 축압기(오차 큼)·냉각기(궤적 1개)는 false, RUL 값 없음.
   - 화면의 가상 시간 환산: 1사이클 = 가상 1일 (하루 1회 대표 사이클 측정, PM 결정 12/7). 분 필드는 1사이클 = 1,440분으로 쓴다.
   - 화면은 이 정적 값 대신 이력 기반 RUL(평균 P-F - 모델 예측이 처음 정상을 벗어난 뒤 경과, 밸브는 관찰부터)을 계산한다(D14, 12/8 확정:
     밸브 P-F 20사이클은 관찰 10 + 주의 10을 합친 값이라 관찰부터 센다. 펌프는 관찰 단계가 없어 주의부터와 같다). 그 계산에 쓰는 평균 P-F와
     탐지 지연을 부품마다 rulPfCycles·rulDetectDelayCycles로 함께 내보낸다.
   - 출력: ml/models/uci-lda-health.json (기존 필드 유지, RUL 필드 추가, version 변경), results/rul_static_validation.json

실행: 저장소 루트에서  python ml/experiments/round2/rul/export_rul.py   (약 5분, data/raw 또는 soa/cache 필요)
      재학습 파이프라인(ml/pipeline)은 --feed staging/uci-lda-health.json --curves staging/pf-curves.json 으로 부른다.
"""
import argparse
import importlib.util
import json
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

HERE = Path(__file__).resolve().parent
SOA = HERE.parents[1] / "soa"
sys.path.insert(0, str(SOA))
spec = importlib.util.spec_from_file_location("rul_pf", SOA / "04_rul_pf.py")
rp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rp)          # 데이터 로드 + 함수 정의만 (본 실행은 __main__ 안)

ROOT = rp.OUT.parents[3]
_args = argparse.ArgumentParser(description="P-F 곡선과 사이클별 RUL 내보내기")
_args.add_argument("--feed", type=Path, default=ROOT / "ml" / "models" / "uci-lda-health.json",
                   help="RUL을 붙일 결과 파일 (재학습 파이프라인은 staging 파일을 넘긴다)")
_args.add_argument("--curves", type=Path, help="화면용 P-F 곡선 파일 (기본: 결과 파일 옆 pf-curves.json)")
ARGS = _args.parse_args()
FEED = ARGS.feed
OUT = HERE / "results"
OUT.mkdir(exist_ok=True)
MIN_PER_CYCLE = 1440                 # 1사이클 = 가상 1일
VERSION = "lda-hi-v2-block5-rul-v2"
NAMES = {"pump": "펌프", "valve": "밸브", "acc": "축압기"}
VALIDATED = {"pump": True, "valve": True, "acc": False}
FEED_KEY = {"pump": "pump", "valve": "valve", "acc": "accumulator"}

plt.rcParams["font.family"] = "Malgun Gothic"
plt.rcParams["axes.unicode_minus"] = False


def static_rul(h, c, pf, delay):
    """건강 지수 → (점추정 또는 None, 하한 기준값). P 경계 이상이면 점추정 없음."""
    P, F = rp.PTH[c], rp.FTH[c]
    if h >= P:
        return None, max(0.0, pf - delay)
    if h <= F:
        return 0.0, 0.0
    return pf * (h - F) / (P - F), None


# ---------------------------------------------------------------- 1) P-F 곡선
curves_out, summary = {}, {}
for c, base in [("pump", False), ("valve", False), ("acc", True)]:
    trajs = rp.trajectories(c)
    rows, curves = rp.run(c, base)
    items = []
    for seg, row, cv in zip(trajs, rows, curves):
        det, pf = cv["det"], float(cv["pf"])
        n = len(seg)
        rul_true = [max(0, cv["F"] - t) for t in range(n)]
        rul_pred = [None if det is None or t < det else round(max(0.0, pf - (t - det)), 1) for t in range(n)]
        items.append({
            "trajectory": row["traj"], "sourceCycles": [int(i) + 1 for i in seg],
            "healthTrue": cv["true"], "healthPred": cv["pred"],
            "P": cv["P"], "F": cv["F"], "detected": det, "pfMeanOthers": round(pf, 1),
            "rulTrue": rul_true, "rulPred": rul_pred,
            "delay": row["delay"], "falseAlarm": row["false_alarm"], "rulMae": row["rul_mae"],
        })
    pfs = [r["PF"] for r in rows]
    delays = [r["delay"] for r in rows if r["delay"] is not None and not r["false_alarm"]]
    summary[c] = {
        "trajectories": len(rows), "pfMean": float(np.mean(pfs)),
        "detectDelayMedian": float(np.median(delays)) if delays else None,
        "falseAlarms": int(sum(r["false_alarm"] for r in rows)),
        "rulMaeMean": round(float(np.mean([r["rul_mae"] for r in rows if r["rul_mae"] is not None])), 1),
        "baselineCorrected": base,
    }
    curves_out[FEED_KEY[c]] = {
        "name": NAMES[c], "validated": VALIDATED[c], "pThreshold": rp.PTH[c], "fThreshold": rp.FTH[c],
        "pseudoTrajectory": c != "acc", **{k: v for k, v in summary[c].items() if k != "trajectories"},
        "trajectories": items,
    }
    print(c, summary[c], flush=True)

(OUT / "pf_curves.json").write_text(json.dumps({
    "features": "D8 (415, soa/features.py)",
    "note": "healthPred: 궤적 단위로 빼고 학습한 예측의 5사이클 이동 중앙값. rulPred: 이력 기반 RUL (P 탐지 후). "
            "펌프·밸브는 시간 역순 의사 궤적, 축압기는 실제 시간 순서 + 기준선 보정. 단위: UCI 사이클.",
    "components": curves_out}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

# 그림: 부품마다 대표 궤적 1개 (건강 지수 위, RUL 아래)
fig, axes = plt.subplots(2, 3, figsize=(15, 7.5), sharex="col")
for j, c in enumerate(["pump", "valve", "acc"]):
    comp = curves_out[FEED_KEY[c]]
    tr = comp["trajectories"][0 if c != "acc" else 1]
    x = np.arange(len(tr["healthTrue"]))
    ax = axes[0, j]
    ax.plot(x, tr["healthTrue"], color="#888", lw=1.2, label="실제 건강 지수")
    ax.plot(x, tr["healthPred"], color="#1f4e79", lw=1.6, label="예측 (5사이클 중앙값)")
    ax.axhline(comp["pThreshold"], color="#b26a00", ls="--", lw=1)
    ax.axhline(comp["fThreshold"], color="#c0392b", ls="--", lw=1)
    ax.text(x[-1], comp["pThreshold"], " P 경계", va="center", fontsize=8, color="#b26a00")
    ax.text(x[-1], comp["fThreshold"], " F 경계", va="center", fontsize=8, color="#c0392b")
    for t, col, lab in [(tr["P"], "#b26a00", "P"), (tr["F"], "#c0392b", "F")]:
        ax.axvline(t, color=col, lw=0.8, alpha=.6)
    if tr["detected"] is not None:
        ax.axvline(tr["detected"], color="#1b7f3b", lw=1.4)
        ax.text(tr["detected"], 0.5, " 경고", color="#1b7f3b", fontsize=8.5, fontweight="bold", transform=ax.get_xaxis_transform())
    tag = "" if comp["validated"] else "  (참고용, 미검증)"
    ax.set_title(f"{comp['name']} P-F 곡선{tag}", loc="left", fontsize=11.5, fontweight="bold")
    ax.set_ylim(-0.05, 1.08)
    if j == 0:
        ax.set_ylabel("건강 지수 (1=정상)")
    ax.legend(fontsize=8, loc="lower left", frameon=False)
    ax = axes[1, j]
    ax.plot(x, tr["rulTrue"], color="#888", lw=1.2, label="실제 남은 사이클 (F까지)")
    rp_ = np.array([np.nan if v is None else v for v in tr["rulPred"]], dtype=float)
    ax.plot(x, rp_, color="#1f4e79", lw=1.6, label="예측 RUL")
    ax.set_xlabel("궤적 내 사이클")
    if j == 0:
        ax.set_ylabel("RUL (사이클)")
    ax.set_title(f"평균 P-F {comp['pfMean']:.0f}사이클 · RUL 오차 ±{comp['rulMaeMean']:.0f} · 오경보 {comp['falseAlarms']}건",
                 loc="left", fontsize=9.5)
    ax.legend(fontsize=8, frameon=False)
    for a in axes[:, j]:
        for sp in ["top", "right"]:
            a.spines[sp].set_visible(False)
fig.suptitle("P-F 곡선과 잔여 수명(RUL) · D8 특징 · 궤적 단위 교차 검증", x=0.01, ha="left", fontsize=13, fontweight="bold")
fig.tight_layout(rect=(0, 0, 1, 0.95))
fig.savefig(OUT / "pf_curves.png", dpi=150, facecolor="white")

# ---------------------------------------------------------------- 2) 정적 RUL
feed = json.loads(FEED.read_text(encoding="utf-8"))
health = {c: np.array([row["components"][FEED_KEY[c]]["health"] for row in feed["cycles"]]) for c in NAMES}

validation = {}
for c in NAMES:
    s = summary[c]
    pf, delay = s["pfMean"], s["detectDelayMedian"] or 0.0
    errs, cover_n, cover_ok = [], 0, 0
    for seg in rp.trajectories(c):
        F = int(np.argmax(rp.HI[c][seg] < rp.FTH[c]))
        for t in range(F + 1):
            true = F - t
            point, lower = static_rul(health[c][seg[t]], c, pf, delay)
            if point is not None:
                errs.append(abs(point - true))
            else:
                cover_n += 1
                cover_ok += lower <= true
    q90 = float(np.quantile(errs, .9)) if errs else None
    # 하한이 실제보다 짧은지 (보수적인지) 확인
    lo_ok, lo_n = 0, 0
    for seg in rp.trajectories(c):
        F = int(np.argmax(rp.HI[c][seg] < rp.FTH[c]))
        for t in range(F + 1):
            point, lower = static_rul(health[c][seg[t]], c, pf, delay)
            lo = lower if point is None else max(0.0, point - q90)
            lo_n += 1
            lo_ok += lo <= F - t
    validation[c] = {
        "pfMean": pf, "detectDelay": delay, "pointMae": round(float(np.mean(errs)), 1) if errs else None,
        "pointErrorQ90": round(q90, 1) if q90 is not None else None, "pointCycles": len(errs),
        "lowerBoundCoverage": round(lo_ok / lo_n, 3), "healthyLowerCoverage": round(cover_ok / cover_n, 3) if cover_n else None,
        "validated": VALIDATED[c],
    }
    print("static", c, validation[c], flush=True)

for i, row in enumerate(feed["cycles"]):
    for c in NAMES:
        comp = row["components"][FEED_KEY[c]]
        for k in [k for k in comp if k.startswith("rul") or k == "continuedOperationAllowed"]:
            del comp[k]
        comp["rulUnit"], comp["rulLimit"] = "virtual-minutes", "risk-entry"
        if not VALIDATED[c]:
            comp["rulValidated"] = False
            continue
        v = validation[c]
        point, lower = static_rul(health[c][i], c, v["pfMean"], v["detectDelay"])
        if point is not None:
            lower = max(0.0, point - v["pointErrorQ90"])
            comp["rulCycles"] = round(point, 1)
            comp["rulMinutes"] = round(point * MIN_PER_CYCLE)
        comp["rulLowerCycles"] = round(lower, 1)
        comp["rulLowerMinutes"] = round(lower * MIN_PER_CYCLE)
        comp["rulValidated"] = True
        comp["continuedOperationAllowed"] = comp["predicted"] != "risk"
        comp["rulPfCycles"] = round(v["pfMean"], 1)
        comp["rulDetectDelayCycles"] = round(v["detectDelay"], 1)
    row["components"]["cooler"].update({"rulUnit": "virtual-minutes", "rulLimit": "risk-entry", "rulValidated": False})

feed["version"] = VERSION
feed["rul"] = {
    "method": "정적 RUL: 건강 지수가 P~F 경계 사이를 직선으로 내려간다고 보고 평균 P-F 간격에 비례 배분. "
              "P 경계 이상은 하한만(평균 P-F - 탐지 지연). 하한 = 점추정 - 검증 오차 90% 분위수.",
    "limit": "risk-entry = 건강 지수가 F 경계(마지막 주의와 위험 등급의 중간) 아래로 내려가는 시점",
    "minutesPerCycle": MIN_PER_CYCLE, "timeAssumption": "1사이클 = 가상 1일 (하루 1회 대표 사이클 측정)",
    "screenRul": "화면은 이력 기반 RUL = rulPfCycles - (모델 예측이 처음 정상을 벗어난 뒤 경과 사이클, 밸브는 관찰부터), 하한 = 여기서 rulDetectDelayCycles를 더 뺀 값. 밸브 P-F 20 = 관찰 10 + 주의 10",
    "validated": {FEED_KEY[c]: VALIDATED[c] for c in NAMES} | {"cooler": False},
    "validation": {FEED_KEY[c]: v for c, v in validation.items()},
    "script": "ml/experiments/round2/rul/export_rul.py",
}
tmp = FEED.with_suffix(".tmp")
tmp.write_text(json.dumps(feed, separators=(",", ":"), allow_nan=False), encoding="utf-8")
tmp.replace(FEED)
(ARGS.curves or FEED.parent / "pf-curves.json").write_text((OUT / "pf_curves.json").read_text(encoding="utf-8"), encoding="utf-8")
(OUT / "rul_static_validation.json").write_text(
    json.dumps({"summary_history_rul": summary, "static_rul": validation}, ensure_ascii=False, indent=2), encoding="utf-8")
print("done:", FEED, OUT)
