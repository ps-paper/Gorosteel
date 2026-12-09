"""WBS 4.1.8 RUL 궤적 단위 검증·기준선 보정·설정 확정 (12/8 PM 실행, PM 대행).

왜 하는가
  화면은 결정 D14에 따라 "이력 기반 RUL"을 보여 준다.
      RUL 점추정 = 평균 P-F 간격(rulPfCycles) - (분류 모델이 처음 정상을 벗어난 뒤 지난 사이클)
      RUL 하한   = 점추정 - 탐지 지연(rulDetectDelayCycles)
      (frontend/src/maintenance-simulation.ts historyRul·trackAbnormal, 모델이 다시 정상이면 시계를 지운다)
  그런데 지금까지의 검증(soa/04_rul_pf.py, export_rul.py)은 **회귀 건강 지수**가 P 경계 아래로 5사이클 연속
  내려간 때부터 센 RUL이었다. 화면이 실제로 쓰는 **분류 판정 기준 시작점**은 궤적 단위로 검증된 적이 없다.
  이 스크립트가 그 빈칸을 채운다.

무엇을 하는가
  1) 화면 규칙 검증: 화면이 쓰는 결과 파일(ml/models/uci-lda-health.json)의 분류 판정(시간 블록 5-fold,
     그 사이클이 속한 블록을 학습에서 뺀 예측)을 열화 궤적을 따라 재생해 화면과 똑같이 RUL을 계산하고,
     실제 남은 사이클(F 경계까지)과 비교한다. 시작 조건을 연속 1·2·3사이클로 바꿔 민감도도 본다.
  2) 회귀 이력 RUL 설정 민감도: 이동 중앙값 창·연속 횟수 W를 3·5·7로 바꿔 탐지 지연·오경보·RUL 오차를 본다.
  3) 축압기 기준선 보정: 보정 전/후 비교 (축압기를 검증 대상에 넣을 수 있는지).

실행: 저장소 루트에서  python ml/experiments/round2/rul/validate_screen_rul.py   (약 10분)
결과: results/screen_rul_validation_1210.json, results/screen_rul_validation_1210.png
"""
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
spec.loader.exec_module(rp)

ROOT = HERE.parents[3]
FEED = ROOT / "ml" / "models" / "uci-lda-health.json"
OUT = HERE / "results"
FEED_KEY = {"pump": "pump", "valve": "valve", "acc": "accumulator"}
NAMES = {"pump": "펌프", "valve": "밸브", "acc": "축압기"}

plt.rcParams["font.family"] = "Malgun Gothic"
plt.rcParams["axes.unicode_minus"] = False

feed = json.loads(FEED.read_text(encoding="utf-8"))
PRED = {c: [row["components"][FEED_KEY[c]]["predicted"] for row in feed["cycles"]] for c in NAMES}
PARAMS = {c: feed["rul"]["validation"][FEED_KEY[c]] for c in NAMES}


def screen_replay(c, seg, k=1):
    """화면 규칙을 궤적 하나에 재생. k = 정상이 아닌 판정이 몇 사이클 연속이어야 시계를 시작하는가 (화면은 1).
    시작 시점은 연속 구간의 첫 사이클(화면과 같음). 정상 판정이 나오면 시계를 지운다."""
    pf, delay = PARAMS[c]["pfMean"], PARAMS[c]["detectDelay"]
    h = rp.HI[c][seg]
    P, F = int(np.argmax(h < rp.PTH[c])), int(np.argmax(h < rp.FTH[c]))
    since, run, starts, resets = None, 0, [], 0
    rows = []
    for t, i in enumerate(seg[:F + 1]):
        g = PRED[c][i]
        if g == "normal":
            if since is not None and t > P:
                resets += 1
            since, run = None, 0
        else:
            run += 1
            if since is None and run >= k:
                since = t - k + 1
                starts.append(since)
        true = F - t
        if since is None:
            rows.append(dict(t=t, true=true, point=None, lower=None, grade=g))
            continue
        passed = t - since
        risk = g == "risk"
        point = 0.0 if risk else max(0.0, pf - passed)
        lower = 0.0 if risk else max(0.0, pf - delay - passed)
        rows.append(dict(t=t, true=true, point=point, lower=lower, grade=g, over=pf - passed - true))
    first = starts[0] if starts else None
    return dict(P=P, F=F, first=first, early=first is not None and first < P,
                delay=None if first is None else first - P, resets=resets, rows=rows)


def summarize_screen(c, k):
    reps = [screen_replay(c, seg, k) for seg in rp.trajectories(c)]
    pts = [r for rep in reps for r in rep["rows"] if r["point"] is not None]
    after_p = [r for rep in reps for r in rep["rows"] if r["t"] >= rep["P"]]
    errs = np.array([abs(r["point"] - r["true"]) for r in pts])
    over = np.array([r["over"] for r in pts])           # 점추정이 실제보다 긴 만큼 (+면 위험한 쪽)
    lower_ok = np.mean([r["lower"] <= r["true"] for r in pts])
    delays = [rep["delay"] for rep in reps if rep["delay"] is not None]
    return dict(
        k=k, trajectories=len(reps), detected=sum(rep["first"] is not None for rep in reps),
        earlyStart=sum(rep["early"] for rep in reps), resets=sum(rep["resets"] for rep in reps),
        delayMedian=float(np.median(delays)) if delays else None, delayMax=int(max(delays)) if delays else None,
        delays=sorted(set(delays)),
        coverageAfterP=round(float(np.mean([r["point"] is not None for r in after_p])), 3),
        pointMae=round(float(errs.mean()), 2), pointErrorQ90=round(float(np.quantile(errs, .9)), 2),
        lowerCoverage=round(float(lower_ok), 3),
        overQ95=round(float(np.quantile(over, .95)), 2), overMax=round(float(over.max()), 2),
        pointCycles=len(pts),
    ), reps


result = {"screenRule": {}, "regressionSensitivity": {}, "accBaseline": {}, "params": PARAMS}

# ---------------------------------------------------------------- 1) 화면 규칙 검증
example = {}
for c in NAMES:
    result["screenRule"][FEED_KEY[c]] = {}
    for k in (1, 2, 3):
        s, reps = summarize_screen(c, k)
        result["screenRule"][FEED_KEY[c]][f"k{k}"] = s
        print("screen", c, s, flush=True)
        if k == 1:
            example[c] = reps

# ---------------------------------------------------------------- 2) 회귀 이력 RUL: W 민감도
for c, base in [("pump", False), ("valve", False)]:
    result["regressionSensitivity"][FEED_KEY[c]] = {}
    for w in (3, 5, 7):
        rp.W = w
        rows, _ = rp.run(c, base)
        ok = [r for r in rows if not r["false_alarm"] and r["delay"] is not None]
        maes = [r["rul_mae"] for r in rows if r["rul_mae"] is not None]
        s = dict(W=w, falseAlarms=sum(r["false_alarm"] for r in rows), missed=sum(r["P_det"] is None for r in rows),
                 delayMedian=float(np.median([r["delay"] for r in ok])) if ok else None,
                 rulMaeMean=round(float(np.mean(maes)), 2) if maes else None)
        result["regressionSensitivity"][FEED_KEY[c]][f"W{w}"] = s
        print("regression", c, s, flush=True)
rp.W = 5

# ---------------------------------------------------------------- 3) 축압기 기준선 보정 전/후
for base in (False, True):
    rows, _ = rp.run("acc", base)
    maes = [r["rul_mae"] for r in rows if r["rul_mae"] is not None]
    s = dict(baselineCorrected=base, trajectories=len(rows), falseAlarms=sum(r["false_alarm"] for r in rows),
             delays=[r["delay"] for r in rows], rulMae=[r["rul_mae"] for r in rows],
             rulMaeMean=round(float(np.mean(maes)), 1) if maes else None, PF=[r["PF"] for r in rows])
    result["accBaseline"]["after" if base else "before"] = s
    print("acc", s, flush=True)

(OUT / "screen_rul_validation_1210.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")

# ---------------------------------------------------------------- 그림: 펌프·밸브 화면 RUL vs 실제
fig, axes = plt.subplots(1, 3, figsize=(15, 4.6))
for ax, c in zip(axes, ["pump", "valve", "acc"]):
    for n, rep in enumerate(example[c]):
        xs = [r["t"] - rep["P"] for r in rep["rows"]]
        ax.plot(xs, [r["true"] for r in rep["rows"]], color="#999", lw=1, alpha=.5, label="실제 남은 사이클" if n == 0 else None)
        pt = [np.nan if r["point"] is None else r["point"] for r in rep["rows"]]
        lo = [np.nan if r["lower"] is None else r["lower"] for r in rep["rows"]]
        ax.plot(xs, pt, color="#1f4e79", lw=1.2, alpha=.6, label="화면 점추정" if n == 0 else None)
        ax.plot(xs, lo, color="#c0392b", lw=1, ls="--", alpha=.6, label="화면 하한" if n == 0 else None)
    s = result["screenRule"][FEED_KEY[c]]["k1"]
    ax.axvline(0, color="#b26a00", lw=.8)
    ax.set_title(f"{NAMES[c]} · 궤적 {s['trajectories']}개 · 오차 ±{s['pointMae']} · 하한 포함 {s['lowerCoverage']:.1%}",
                 loc="left", fontsize=10.5, fontweight="bold")
    ax.set_xlabel("실제 열화 시작(P)으로부터 지난 사이클")
    ax.set_ylabel("RUL (사이클 = 가상 일)")
    ax.legend(fontsize=8, frameon=False)
    for sp in ["top", "right"]:
        ax.spines[sp].set_visible(False)
fig.suptitle("화면 RUL 규칙(D14) 궤적 단위 검증 · 분류 판정이 처음 정상을 벗어난 날부터", x=.01, ha="left",
             fontsize=12.5, fontweight="bold")
fig.tight_layout(rect=(0, 0, 1, .93))
fig.savefig(OUT / "screen_rul_validation_1210.png", dpi=150, facecolor="white")
print("done")
