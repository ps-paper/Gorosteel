"""가설검정 v0.2 추가분
1) EDA에서 나온 가설 10~15
2) 정상성: 전체 특징 ADF + KPSS
3) 통계·ML vs 딥러닝 파일럿: 1D-CNN(1초 단위 원 파형) vs LDA·RF, 순서 블록 5겹, McNemar
실행: python hyp_tests2.py  → hyp_results2.json
"""
import json, warnings, itertools, time
from pathlib import Path
import numpy as np, pandas as pd
from scipy import stats
from scipy.signal import welch
from statsmodels.stats.multitest import multipletests
from statsmodels.tsa.stattools import adfuller, kpss
from statsmodels.stats.outliers_influence import variance_inflation_factor
from statsmodels.stats.contingency_tables import mcnemar
from sklearn.model_selection import KFold, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis as LDA
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import f1_score

warnings.filterwarnings("ignore")
ROOT = Path(r"c:\Gorosteel")
cyc = pd.read_csv(ROOT / "data/processed/hyd_cycles.csv")
COMP = ["cooler_pct", "valve_pct", "pump_leak", "accumulator_bar"]
FEAT = [c for c in cyc.columns if c not in COMP + ["stable_flag", "cycle"]]
MEAN = [c for c in FEAT if c.endswith("_mean")]
SEED, ALPHA = 42, 0.05
raw = lambda s: pd.read_csv(ROOT / f"data/raw/{s}.txt", sep="\t", header=None).values
R = {}

def kw(x, g):
    d = pd.DataFrame({"x": x, "g": g}).dropna()
    H, p = stats.kruskal(*[v["x"].values for _, v in d.groupby("g")])
    return dict(H=float(H), df=int(d.g.nunique() - 1), p=float(p), eps2=float(H / (len(d) - 1)))

def cramers(tab):
    chi2, p, dof, exp = stats.chi2_contingency(tab)
    return dict(chi2=float(chi2), df=int(dof), p=float(p), V=float(np.sqrt(chi2 / (tab.values.sum() * (min(tab.shape) - 1)))),
                min_exp=float(exp.min()))

# H10 가정 확인: 정규성(D'Agostino K²)·등분산(Levene) — 가설 1~3 특징, 상태 그룹별
h10 = []
for f, c in [("CE_mean", "cooler_pct"), ("FS1_mean", "pump_leak"), ("SE_mean", "pump_leak"), ("PS1_mean", "valve_pct"), ("PS1_std", "accumulator_bar")]:
    groups = [g[f].dropna().values for _, g in cyc.groupby(c)]
    norm_p = [float(stats.normaltest(g)[1]) for g in groups]
    lev = stats.levene(*groups, center="median")
    h10.append(dict(feature=f, label=c, normal_p_min=min(norm_p), normal_rejected=int(sum(p < ALPHA for p in norm_p)),
                    n_groups=len(groups), levene_W=float(lev.statistic), levene_p=float(lev.pvalue)))
R["H10"] = h10

# H11 PS4 위장 결측(60초 내내 0) × 부품 상태 (라벨 누수)
ps4_dead = (raw("PS4") == 0).all(axis=1)
h11 = []
for c in COMP:
    r = cramers(pd.crosstab(ps4_dead, cyc[c])); r["label"] = c
    r["dead_ratio"] = {str(k): float(v) for k, v in pd.Series(ps4_dead).groupby(cyc[c].values).mean().items()}
    h11.append(r)
adj = multipletests([h["p"] for h in h11], method="holm")[1]
for h, a in zip(h11, adj): h["p_holm"] = float(a)
R["H11"] = h11

# H12 FS1 포화 횟수 × 펌프 누설
fs1 = raw("FS1"); sat_n = np.isclose(fs1, fs1.max()).sum(axis=1)
R["H12"] = dict(kw=kw(sat_n, cyc["pump_leak"]), mean_by_state={str(k): float(v) for k, v in pd.Series(sat_n).groupby(cyc["pump_leak"].values).mean().items()},
                kw_valve=kw(sat_n, cyc["valve_pct"]))

# H13 모터 전력(EPS1) 주파수 대역 에너지 × 펌프 누설
eps = raw("EPS1"); f, pxx = welch(eps, fs=100, nperseg=1024, axis=1)
bands = [(0, 1), (1, 3), (3, 5), (5, 10), (10, 20), (20, 50)]
h13 = []
for lo, hi in bands:
    m = (f >= lo) & (f < hi); e = np.log10(pxx[:, m].sum(axis=1) + 1e-12)
    r = kw(e, cyc["pump_leak"]); r["band"] = f"{lo}~{hi} Hz"; h13.append(r)
adj = multipletests([h["p"] for h in h13], method="holm")[1]
for h, a in zip(h13, adj): h["p_holm"] = float(a)
R["H13"] = dict(bands=h13, compare_mean=kw(cyc["EPS1_mean"], cyc["pump_leak"]))

# H14 부품 상태끼리 독립 (실험 설계 균형, 지름길 위험)
h14 = []
for a, b in itertools.combinations(COMP, 2):
    r = cramers(pd.crosstab(cyc[a], cyc[b])); r["pair"] = f"{a} × {b}"; h14.append(r)
adj = multipletests([h["p"] for h in h14], method="holm")[1]
for h, a_ in zip(h14, adj): h["p_holm"] = float(a_)
R["H14"] = h14

# H15 센서 중복 (다중공선성): 온도 센서끼리 상관, VIF
ts = ["TS1_mean", "TS2_mean", "TS3_mean", "TS4_mean"]
corr = [(a, b, *map(float, stats.spearmanr(cyc[a], cyc[b]))) for a, b in itertools.combinations(ts, 2)]
vcols = [c for c in MEAN if c != "PS4_mean"]
Z = StandardScaler().fit_transform(cyc[vcols])
vif = {c: float(variance_inflation_factor(Z, i)) for i, c in enumerate(vcols)}
R["H15"] = dict(ts_corr=[dict(pair=f"{a}-{b}", rho=r, p=p) for a, b, r, p in corr],
                vif=dict(sorted(vif.items(), key=lambda kv: -kv[1])), n_vif_over10=int(sum(v > 10 for v in vif.values())), n=len(vif))

# 정상성: 전체 특징
st = []
for f_ in FEAT:
    x = cyc[f_].dropna()
    if x.nunique() < 3: continue
    a, k = adfuller(x)[1], kpss(x, regression="c", nlags="auto")[1]
    v = "정상" if a < ALPHA and k >= ALPHA else "비정상" if a >= ALPHA and k < ALPHA else "추세·구조변화(둘 다 기각)" if a < ALPHA else "판단 불가"
    st.append(dict(feature=f_, adf_p=float(a), kpss_p=float(k), verdict=v))
R["stationarity"] = dict(table=st, counts=pd.Series([s["verdict"] for s in st]).value_counts().to_dict())

# 딥러닝 파일럿: 1D-CNN on 1초 단위 원 파형 (PS4 제외: 위장 결측 누수)
import torch, torch.nn as nn
torch.manual_seed(SEED); np.random.seed(SEED)
SENS = ["PS1", "PS2", "PS3", "PS5", "PS6", "EPS1", "FS1", "FS2", "TS1", "TS2", "TS3", "TS4", "VS1", "CE", "CP", "SE"]
Xw = np.stack([raw(s).reshape(len(cyc), 60, -1).mean(axis=2) for s in SENS], axis=1).astype(np.float32)  # (2205,16,60)

class CNN(nn.Module):
    def __init__(s, c_in, n_cls):
        super().__init__()
        s.f = nn.Sequential(nn.Conv1d(c_in, 32, 5, padding=2), nn.ReLU(), nn.BatchNorm1d(32),
                            nn.Conv1d(32, 64, 5, padding=2), nn.ReLU(), nn.BatchNorm1d(64),
                            nn.AdaptiveAvgPool1d(1), nn.Flatten(), nn.Dropout(0.3), nn.Linear(64, n_cls))
    def forward(s, x): return s.f(x)

def cnn_cv(y):
    classes = np.unique(y); yi = np.searchsorted(classes, y); pred = np.empty_like(yi)
    for tr, te in KFold(5, shuffle=False).split(Xw):
        mu, sd = Xw[tr].mean(axis=(0, 2), keepdims=True), Xw[tr].std(axis=(0, 2), keepdims=True) + 1e-6
        xtr, xte = torch.tensor((Xw[tr] - mu) / sd), torch.tensor((Xw[te] - mu) / sd)
        ytr = torch.tensor(yi[tr]); m = CNN(Xw.shape[1], len(classes)); opt = torch.optim.Adam(m.parameters(), 1e-3)
        for ep in range(40):
            m.train(); perm = torch.randperm(len(xtr))
            for i in range(0, len(xtr), 64):
                b = perm[i:i + 64]; opt.zero_grad(); nn.functional.cross_entropy(m(xtr[b]), ytr[b]).backward(); opt.step()
        m.eval()
        with torch.no_grad(): pred[te] = m(xte).argmax(1).numpy()
    return classes[pred]

X = cyc[FEAT].fillna(cyc[FEAT].median())
cv = KFold(5, shuffle=False); dl = []
for c in COMP:
    t0 = time.time(); y = cyc[c].values
    p_cnn = cnn_cv(y)
    p_lda = cross_val_predict(make_pipeline(StandardScaler(), LDA()), X, y, cv=cv)
    p_rf = cross_val_predict(RandomForestClassifier(300, random_state=SEED, n_jobs=-1), X, y, cv=cv)
    best_name, best = max([("LDA", p_lda), ("RF", p_rf)], key=lambda t: f1_score(y, t[1], average="macro"))
    a_ok, b_ok = p_cnn == y, best == y
    tb = [[int((a_ok & b_ok).sum()), int((a_ok & ~b_ok).sum())], [int((~a_ok & b_ok).sum()), int((~a_ok & ~b_ok).sum())]]
    t = mcnemar(tb, exact=False, correction=True)
    dl.append(dict(label=c, f1_cnn=float(f1_score(y, p_cnn, average="macro")), f1_lda=float(f1_score(y, p_lda, average="macro")),
                   f1_rf=float(f1_score(y, p_rf, average="macro")), best_classic=best_name, only_cnn=tb[0][1], only_classic=tb[1][0],
                   chi2=float(t.statistic), p=float(t.pvalue), sec=round(time.time() - t0, 1)))
    print(dl[-1], flush=True)
adj = multipletests([d["p"] for d in dl], method="holm")[1]
for d, a in zip(dl, adj): d["p_holm"] = float(a)
R["DL"] = dl

json.dump(R, open(Path(__file__).with_name("hyp_results2.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("saved")
