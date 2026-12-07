"""시계열 분해 (중간평가 피드백, WBS 4.1.14): 대표 센서의 사이클 평균을 추세·주기·잔차로 나눈다.

- 대상: TS1(유온), PS1(압력), CE(냉각 효율) 사이클 평균 (특징 v1, D8 features.py)
- 방법: MSTL(주기 41, 133사이클). 주기는 실험 설계에서 부품 상태를 바꾼 간격
  (펌프 41사이클, 축압기 133사이클)이며 주기도(periodogram) 상위 주기와도 일치한다.
- 출력: results/ts_decompose.png, results/ts_decompose.json
- 실행: 저장소 루트에서 `pip install -r ml/requirements.txt` (statsmodels 포함) 후
  `python ml/experiments/round2/timeseries/ts_decompose.py` (data/raw 또는 soa/cache 필요, 약 1분)
"""
import json
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from statsmodels.tsa.seasonal import MSTL

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "soa"))
from features import load  # noqa: E402

OUT = HERE / "results"
OUT.mkdir(exist_ok=True)
plt.rcParams["font.family"] = "Malgun Gothic"
plt.rcParams["axes.unicode_minus"] = False

X1, _, prof = load()
PERIODS = (41, 133)
SENSORS = {"TS1_mean": "TS1 유온 (°C)", "PS1_mean": "PS1 압력 (bar)", "CE_mean": "CE 냉각 효율 (%)"}


def strength(comp, resid):
    """Hyndman 강도: 1 - Var(잔차) / Var(성분 + 잔차), 0~1."""
    return float(max(0.0, 1 - np.var(resid) / np.var(comp + resid)))


def eta2(x, groups):
    """상관비 η²: 성분 분산 중 부품 상태로 설명되는 비율."""
    df = pd.DataFrame({"x": x, "g": groups})
    m = df.x.mean()
    between = df.groupby("g").x.apply(lambda s: len(s) * (s.mean() - m) ** 2).sum()
    return float(between / ((df.x - m) ** 2).sum())


res, fits = {}, {}
for col in SENSORS:
    fit = MSTL(X1[col].to_numpy(), periods=PERIODS).fit()
    s41, s133 = fit.seasonal[:, 0], fit.seasonal[:, 1]
    fits[col] = fit
    res[col] = {
        "trend_strength": round(strength(fit.trend, fit.resid), 3),
        "season41_strength": round(strength(s41, fit.resid), 3),
        "season133_strength": round(strength(s133, fit.resid), 3),
        "eta2_season41_pump": round(eta2(s41, prof["pump"]), 3),
        "eta2_season133_acc": round(eta2(s133, prof["acc"]), 3),
        "eta2_trend_cooler": round(eta2(fit.trend, prof["cooler"]), 3),
        "resid_share_of_var": round(float(np.var(fit.resid) / np.var(X1[col])), 3),
    }
(OUT / "ts_decompose.json").write_text(json.dumps({"periods": PERIODS, "sensors": res}, ensure_ascii=False, indent=2), encoding="utf-8")

# 그림: 센서 3개 × (원 신호, 추세, 주기 41, 주기 133, 잔차)
x = np.arange(1, len(X1) + 1)
cool = prof["cooler"].to_numpy()
fig, axes = plt.subplots(5, 3, figsize=(15, 10), sharex=True)
rows = ["원 신호", "추세", "주기 41 (펌프 교체 간격)", "주기 133 (축압기 교체 간격)", "잔차"]
for j, (col, name) in enumerate(SENSORS.items()):
    f = fits[col]
    comps = [X1[col].to_numpy(), f.trend, f.seasonal[:, 0], f.seasonal[:, 1], f.resid]
    for i, y in enumerate(comps):
        ax = axes[i, j]
        for lvl, c in [(3, "#fde2e2"), (20, "#fff4d6")]:
            ax.fill_between(x, 0, 1, where=cool == lvl, color=c, transform=ax.get_xaxis_transform(), lw=0)
        ax.plot(x, y, lw=0.6, color="#1f4e79" if i else "#444")
        if j == 0:
            ax.set_ylabel(rows[i], fontsize=8.5)
        if i == 0:
            ax.set_title(name, fontsize=11, loc="left", fontweight="bold")
        ax.tick_params(labelsize=7.5)
        for sp in ["top", "right"]:
            ax.spines[sp].set_visible(False)
for ax in axes[-1]:
    ax.set_xlabel("사이클 순서", fontsize=8.5)
fig.suptitle("대표 센서 시계열 분해 (MSTL, 주기 41·133사이클) · 배경: 냉각기 3%(분홍)·20%(노랑) 구간",
             x=0.01, ha="left", fontsize=12.5, fontweight="bold")
fig.tight_layout(rect=(0, 0, 1, 0.96))
fig.savefig(OUT / "ts_decompose.png", dpi=150, facecolor="white")
print(json.dumps(res, ensure_ascii=False, indent=1))
