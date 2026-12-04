"""보고서 2장 그림 생성 (data/processed/hyd_cycles.csv, data/raw/PS1.txt 사용)."""
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
import numpy as np
import pandas as pd
from scipy.stats import kruskal

ROOT = Path(sys.argv[1])
OUT = Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)

font_manager.fontManager.addfont(r"C:\Windows\Fonts\NotoSansKR-Regular.ttf")
plt.rcParams.update({
    "font.family": "Noto Sans KR", "font.size": 9, "axes.unicode_minus": False,
    "axes.edgecolor": "#c2c2c2", "axes.linewidth": 0.8, "axes.labelcolor": "#666666",
    "xtick.color": "#666666", "ytick.color": "#666666", "axes.titlesize": 10,
    "axes.titleweight": "bold", "axes.titlecolor": "#191919", "axes.titlelocation": "left",
    "axes.grid": True, "grid.color": "#e7e7e7", "grid.linewidth": 0.6,
    "axes.spines.top": False, "axes.spines.right": False, "legend.frameon": False,
    "savefig.dpi": 200, "axes.axisbelow": True, "savefig.bbox": "tight",
})
INK, INK2 = "#191919", "#666666"
SEQ3 = ["#84b9f3", "#257de0", "#0f4a96"]
SEQ4 = ["#84b9f3", "#338ced", "#1b64be", "#0e3d7e"]
CAT = ["#257de0", "#f47230", "#00b894"]

d = pd.read_csv(ROOT / "data/processed/hyd_cycles.csv")
print(d.shape)

# 그림 2-1: 냉각기 상태별 냉각 효율 (H01)
fig, ax = plt.subplots(figsize=(4.2, 2.8))
states = [3, 20, 100]
data = [d.loc[d.cooler_pct == s, "CE_mean"] for s in states]
bp = ax.boxplot(data, patch_artist=True, widths=0.5, medianprops=dict(color="white", lw=1.5),
                whiskerprops=dict(color=INK2), capprops=dict(color=INK2),
                flierprops=dict(marker="o", ms=3, mfc="none", mec=INK2))
for p, c in zip(bp["boxes"], SEQ3):
    p.set_facecolor(c); p.set_edgecolor(c)
ax.set_xticks([1, 2, 3], ["3% (고장 직전)", "20% (효율 저하)", "100% (정상)"])
ax.set_ylabel("냉각 효율 CE 평균 (%)")
ax.set_title("냉각기 상태에 따라 냉각 효율이 뚜렷이 갈린다")
ax.grid(axis="x", visible=False)
fig.savefig(OUT / "f2_1.png"); plt.close(fig)

# 그림 2-2: PS4 위장 결측 비율 (H11)
ps4 = pd.read_csv(ROOT / "data/raw/PS4.txt", sep="	", header=None).to_numpy()
z = pd.Series((ps4 == 0).all(1))
rate = [z[d.cooler_pct == s].mean() * 100 for s in states]
print("PS4 zero rate", rate, int(z.sum()))
fig, ax = plt.subplots(figsize=(4.2, 2.6))
b = ax.bar(["3%", "20%", "100%"], rate, color="#257de0", width=0.55)
for r, v in zip(b, rate):
    ax.text(r.get_x() + r.get_width() / 2, v + 2, f"{v:.0f}%", ha="center", color=INK, fontsize=9)
ax.set_ylim(0, 105); ax.set_ylabel("PS4가 60초 내내 0인 사이클 비율 (%)")
ax.set_xlabel("냉각기 상태")
ax.set_title("PS4 결측은 냉각기 불량 구간에만 있다 (정답 누수)")
ax.grid(axis="x", visible=False)
fig.savefig(OUT / "f2_2.png"); plt.close(fig)

# 그림 2-3: 밸브 상태 효과 크기, PS1 5초 구간별 (H03)
ps1 = pd.read_csv(ROOT / "data/raw/PS1.txt", sep="\t", header=None).to_numpy()
segs = np.array_split(ps1, 12, axis=1)
eps = []
groups = d.valve_pct.to_numpy()
k, n = len(np.unique(groups)), len(groups)
for g in segs + [ps1]:
    m = g.mean(1)
    H, _ = kruskal(*[m[groups == v] for v in np.unique(groups)])
    eps.append((H - k + 1) / (n - k))
print("valve eps", np.round(eps, 3))
fig, ax = plt.subplots(figsize=(6.4, 2.6))
labels = [f"{5*i}–{5*i+5}" for i in range(12)]
cols = ["#257de0" if i == 1 else "#b6d5f8" for i in range(12)]
b = ax.bar(labels, eps[:12], color=cols, width=0.7)
ax.axhline(eps[12], color=INK2, lw=1, ls="--")
ax.text(11.4, eps[12] + 0.02, f"60초 전체 평균 ε² = {eps[12]:.2f}", ha="right", color=INK2, fontsize=8)
ax.text(1, eps[1] + 0.02, f"{eps[1]:.2f}", ha="center", color=INK, fontsize=9)
ax.set_ylim(0, 0.62); ax.set_ylabel("효과 크기 ε²"); ax.set_xlabel("사이클 내 구간 (초)")
ax.set_title("밸브 신호는 5–10초 구간에만 몰려 있다")
ax.grid(axis="x", visible=False)
fig.savefig(OUT / "f2_3.png"); plt.close(fig)

# 그림 2-4: 축압기 — 온도가 신호를 가린다 (H04)
fig, ax = plt.subplots(figsize=(4.6, 3.0))
for s, c in zip([90, 100, 115, 130], SEQ4):
    q = d[d.accumulator_bar == s]
    ax.scatter(q.TS1_mean, q.PS1_std, s=6, color=c, alpha=0.55, lw=0, label=f"{s} bar")
ax.set_xlabel("기름 온도 TS1 평균 (°C)"); ax.set_ylabel("압력 PS1 표준편차")
ax.set_title("축압기 상태보다 온도 영향이 더 크다")
ax.legend(title="축압기", markerscale=2.5, fontsize=8, title_fontsize=8, loc="upper left")
fig.savefig(OUT / "f2_4.png"); plt.close(fig)

# 그림 2-5: 온도 드리프트 (H05~H07)
fig, ax = plt.subplots(figsize=(6.4, 2.5))
ax.plot(d.cycle, d.TS1_mean, color="#257de0", lw=1.2)
st = d.stable_flag.to_numpy()
start = None
for i, v in enumerate(np.append(st, 0)):
    if v == 1 and start is None: start = i
    if v != 1 and start is not None:
        ax.axvspan(start, i, color="#efefef", lw=0); start = None
for c, s in zip([0, 732, 1464], ["냉각기 3%", "냉각기 20%", "냉각기 100%"]):
    ax.text(c + 15, ax.get_ylim()[1] - 1.2, s, color=INK2, fontsize=8, va="top")
ax.set_xlabel("사이클 번호 (시간 순서)"); ax.set_ylabel("기름 온도 (°C)")
ax.set_title("부품 상태가 그대로여도 온도는 계속 흘러간다 (회색: 불안정 구간)")
ax.set_xlim(0, len(d))
fig.savefig(OUT / "f2_5.png"); plt.close(fig)

# 그림 2-6: 통계·ML vs 딥러닝 (가설검정 결과 v0.2 4.2절 표)
comp = ["냉각기", "밸브", "펌프", "축압기"]
res = {"1D-CNN": [0.995, 0.941, 0.928, 0.224], "LDA": [0.989, 0.996, 0.982, 0.396], "RF": [0.840, 0.689, 0.857, 0.143]}
fig, ax = plt.subplots(figsize=(6.4, 2.7))
x = np.arange(4); w = 0.26
for j, (name, vals) in enumerate(res.items()):
    bars = ax.bar(x + (j - 1) * w, vals, w - 0.02, color=CAT[j], label=name)
    for r, v in zip(bars, vals):
        ax.text(r.get_x() + r.get_width() / 2, v + 0.015, f"{v:.2f}", ha="center", fontsize=7, color=INK)
ax.set_xticks(x, comp); ax.set_ylim(0, 1.12); ax.set_ylabel("macro F1 (순서 블록 5-fold)")
ax.set_title("딥러닝은 가장 어려운 축압기에서 오히려 낮다")
ax.legend(ncol=3, loc="lower right", bbox_to_anchor=(1, 1.0), fontsize=8)
ax.grid(axis="x", visible=False)
fig.savefig(OUT / "f2_6.png"); plt.close(fig)
print("done")
