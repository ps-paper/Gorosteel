"""가설 1~9 검정 (특징 v1 = data/processed/hyd_cycles.csv, 가설 3은 원본 PS1.txt)
실행: python hyp_tests.py  (ROOT 경로를 각자 저장소 위치로) → 결과 hyp_results.json
가설 7은 설계를 세 번 고쳤습니다. 결과 보고서에 쓰는 것은 H7d(부품 상태가 고정된 200사이클 이상 구간 안의 앞뒤 비교)입니다.
H7(실험 앞 30% vs 뒤 30%)은 냉각기 상태와 완전히 겹치고, H7b·H7c도 다른 부품 상태가 섞여 참고용으로만 남겨 둡니다.
"""
import json, warnings, itertools
from pathlib import Path
import numpy as np, pandas as pd
from scipy import stats
from statsmodels.stats.multitest import multipletests
from statsmodels.tsa.stattools import adfuller, kpss
from statsmodels.stats.diagnostic import acorr_ljungbox
from statsmodels.stats.contingency_tables import mcnemar
import statsmodels.formula.api as smf
import statsmodels.api as sm
from sklearn.model_selection import KFold, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis as LDA
from sklearn.ensemble import RandomForestClassifier

warnings.filterwarnings("ignore")
ROOT = Path(r"c:\Gorosteel")
cyc = pd.read_csv(ROOT / "data/processed/hyd_cycles.csv")
COMP = ["cooler_pct", "valve_pct", "pump_leak", "accumulator_bar"]
LABELS = COMP + ["stable_flag"]
FEAT = [c for c in cyc.columns if c not in LABELS + ["cycle"]]
SEED, ALPHA, BLOCK = 42, 0.05, 50
R = {}

def dunn(x, g):
    """Dunn 사후검정 (순위, 동점 보정) + Holm"""
    d = pd.DataFrame({"x": x, "g": g}).dropna()
    d["r"] = stats.rankdata(d["x"]); N = len(d)
    _, cnt = np.unique(d["x"], return_counts=True)
    tie = (cnt ** 3 - cnt).sum() / (12 * (N - 1))
    m = d.groupby("g")["r"].agg(["mean", "size"])
    pairs, ps = [], []
    for a, b in itertools.combinations(m.index, 2):
        se = np.sqrt((N * (N + 1) / 12 - tie) * (1 / m.loc[a, "size"] + 1 / m.loc[b, "size"]))
        z = (m.loc[a, "mean"] - m.loc[b, "mean"]) / se
        pairs.append(f"{a} vs {b}"); ps.append(2 * stats.norm.sf(abs(z)))
    adj = multipletests(ps, method="holm")[1]
    return {p: float(q) for p, q in zip(pairs, adj)}

def kw(x, g):
    d = pd.DataFrame({"x": x, "g": g}).dropna()
    groups = [v["x"].values for _, v in d.groupby("g")]
    H, p = stats.kruskal(*groups)
    return dict(H=float(H), df=len(groups) - 1, p=float(p), eps2=float(H / (len(d) - 1)), n=len(d))

def block_check(f, c):
    """50사이클 블록 × 상태별 평균으로 다시 Kruskal (자기상관 대응)"""
    b = cyc.assign(block=cyc["cycle"] // BLOCK).groupby(["block", c], as_index=False)[f].mean()
    r = kw(b[f], b[c]); r["n_blocks"] = len(b); return r

def group_test(name, pairs):
    out = []
    for f, c in pairs:
        r = kw(cyc[f], cyc[c]); r.update(feature=f, label=c, dunn=dunn(cyc[f], cyc[c]), block=block_check(f, c))
        out.append(r)
    adj = multipletests([o["p"] for o in out], method="holm")[1]
    for o, a in zip(out, adj): o["p_holm"] = float(a)
    R[name] = out

# H1, H2
group_test("H1", [("CE_mean", "cooler_pct")])
group_test("H2", [("FS1_mean", "pump_leak"), ("SE_mean", "pump_leak")])

# H3: PS1 12구간 평균 × 밸브 (구간 12개 Holm), 비교용 60초 전체 평균
ps1 = pd.read_csv(ROOT / "data/raw/PS1.txt", sep="\t", header=None).values
seg = ps1.reshape(len(ps1), 12, -1).mean(axis=2)
h3 = []
for k in range(12):
    r = kw(seg[:, k], cyc["valve_pct"]); r["segment"] = f"{k*5}~{k*5+5}초"; h3.append(r)
adj = multipletests([o["p"] for o in h3], method="holm")[1]
for o, a in zip(h3, adj): o["p_holm"] = float(a)
best = int(np.argmax([o["eps2"] for o in h3]))
cyc["PS1_seg_best"] = seg[:, best]
R["H3"] = dict(segments=h3, best=h3[best], best_dunn=dunn(seg[:, best], cyc["valve_pct"]),
               best_block=block_check("PS1_seg_best", "valve_pct"),
               overall=kw(cyc["PS1_mean"], cyc["valve_pct"]))

# H4: ANCOVA
def anc(formula, effect):
    m = smf.ols(formula, data=cyc).fit(); t = sm.stats.anova_lm(m, typ=2)
    ss_e, ss_r = t.loc[effect, "sum_sq"], t.loc["Residual", "sum_sq"]
    return dict(F=float(t.loc[effect, "F"]), df1=int(t.loc[effect, "df"]), df2=int(t.loc["Residual", "df"]),
                p=float(t.loc[effect, "PR(>F)"]), partial_eta2=float(ss_e / (ss_e + ss_r)))
R["H4"] = dict(
    anova_no_cov=anc("PS1_std ~ C(accumulator_bar)", "C(accumulator_bar)"),
    ancova=anc("PS1_std ~ C(accumulator_bar) + TS1_mean", "C(accumulator_bar)"),
    temp=anc("PS1_std ~ C(accumulator_bar) + TS1_mean", "TS1_mean"),
    slopes=anc("PS1_std ~ C(accumulator_bar) * TS1_mean", "C(accumulator_bar):TS1_mean"),
    corr_temp_acc=float(stats.spearmanr(cyc["TS1_mean"], cyc["accumulator_bar"])[0]),
)

# H5: 정상성
h5 = []
for f in ["TS1_mean", "PS1_mean", "CE_mean", "SE_mean", "FS1_mean"]:
    for nm, x in [("원값", cyc[f]), ("1차 차분", cyc[f].diff())]:
        x = x.dropna()
        a, k = adfuller(x)[1], kpss(x, regression="c", nlags="auto")[1]
        verdict = ("정상" if a < ALPHA and k >= ALPHA else "비정상" if a >= ALPHA and k < ALPHA
                   else "판단 보류(둘 다 기각)" if a < ALPHA else "판단 보류(둘 다 기각 못 함)")
        h5.append(dict(feature=f, series=nm, adf_p=float(a), kpss_p=float(k), verdict=verdict))
R["H5"] = h5

# H6: Ljung-Box (전체 / 라벨 고정 가장 긴 구간)
key = cyc[COMP].astype(str).agg("-".join, axis=1); run = (key != key.shift()).cumsum()
seg_run = cyc[run == run.value_counts().idxmax()]
h6 = []
for f in ["TS1_mean", "PS1_mean", "CE_mean", "SE_mean", "FS1_mean"]:
    for nm, x in [("전체", cyc[f]), (f"라벨 고정 구간({len(seg_run)}개)", seg_run[f])]:
        lb = acorr_ljungbox(x.dropna(), lags=[10, 20])
        ac1 = float(x.autocorr(1))
        h6.append(dict(feature=f, scope=nm, Q10=float(lb.lb_stat.iloc[0]), p10=float(lb.lb_pvalue.iloc[0]),
                       Q20=float(lb.lb_stat.iloc[1]), p20=float(lb.lb_pvalue.iloc[1]), acf1=ac1))
R["H6"] = h6

# H7: KS 앞 30% vs 뒤 30%
n = len(cyc); e, l = cyc.iloc[: int(n * .3)], cyc.iloc[int(n * .7):]
ks = []
for f in FEAT:
    D, p = stats.ks_2samp(e[f].dropna(), l[f].dropna()); ks.append(dict(feature=f, D=float(D), p=float(p)))
adj = multipletests([k["p"] for k in ks], method="holm")[1]
for k, a in zip(ks, adj): k["p_holm"] = float(a)
ks.sort(key=lambda k: -k["D"])
R["H7"] = dict(n_features=len(ks), n_sig=int(sum(k["p_holm"] < ALPHA for k in ks)),
               n_large=int(sum(k["D"] >= 0.5 for k in ks)), top=ks[:8],
               label_shift={c: float(stats.ks_2samp(e[c], l[c])[0]) for c in COMP})

# H8: McNemar, 순서 블록 5겹, RF vs LDA
X = cyc[FEAT].fillna(cyc[FEAT].median()).drop(columns=["PS1_seg_best"], errors="ignore")
cv = KFold(5, shuffle=False)
h8 = []
for c in COMP:
    y = cyc[c].values
    pr = cross_val_predict(RandomForestClassifier(300, random_state=SEED, n_jobs=-1), X, y, cv=cv)
    pl = cross_val_predict(make_pipeline(StandardScaler(), LDA()), X, y, cv=cv)
    rf_ok, lda_ok = pr == y, pl == y
    b, c_ = int((rf_ok & ~lda_ok).sum()), int((~rf_ok & lda_ok).sum())
    t = mcnemar([[int((rf_ok & lda_ok).sum()), b], [c_, int((~rf_ok & ~lda_ok).sum())]], exact=False, correction=True)
    h8.append(dict(label=c, rf_acc=float(rf_ok.mean()), lda_acc=float(lda_ok.mean()),
                   only_rf=b, only_lda=c_, chi2=float(t.statistic), p=float(t.pvalue)))
adj = multipletests([h["p"] for h in h8], method="holm")[1]
for h, a in zip(h8, adj): h["p_holm"] = float(a)
R["H8"] = h8

# H9: 카이제곱 stable_flag × 부품
h9 = []
for c in COMP:
    tab = pd.crosstab(cyc["stable_flag"], cyc[c])
    chi2, p, dof, exp = stats.chi2_contingency(tab)
    V = np.sqrt(chi2 / (tab.values.sum() * (min(tab.shape) - 1)))
    h9.append(dict(label=c, chi2=float(chi2), df=int(dof), p=float(p), cramers_v=float(V),
                   min_expected=float(exp.min()), unstable_ratio={str(k): float(v) for k, v in
                   (tab.loc[1] / tab.sum()).items()}))
adj = multipletests([h["p"] for h in h9], method="holm")[1]
for h, a in zip(h9, adj): h["p_holm"] = float(a)
R["H9"] = h9

json.dump(R, open(Path(__file__).with_name("hyp_results.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print(json.dumps(R, ensure_ascii=False, indent=1)[:20000])

# H7 보정판: 냉각기 상태가 같은 블록 안에서 앞 30% vs 뒤 30% (냉각기 상태 차이를 빼고 순수 시간 변화만)
h7b = []
for lv, blk in cyc.groupby("cooler_pct"):
    blk = blk.sort_values("cycle"); m = len(blk); e2, l2 = blk.iloc[: int(m * .3)], blk.iloc[int(m * .7):]
    rows = []
    for f in FEAT:
        if f == "PS1_seg_best": continue
        D, p = stats.ks_2samp(e2[f].dropna(), l2[f].dropna()); rows.append((f, D, p))
    adj = multipletests([r[2] for r in rows], method="holm")[1]
    rows = sorted([(f, D, a) for (f, D, _), a in zip(rows, adj)], key=lambda r: -r[1])
    h7b.append(dict(cooler=int(lv), cycles=f"{blk.cycle.min()}~{blk.cycle.max()}", n_sig=int(sum(r[2] < ALPHA for r in rows)),
                    n_large=int(sum(r[1] >= 0.5 for r in rows)), n=len(rows), top=[(r[0], round(float(r[1]), 3)) for r in rows[:6]],
                    ts1_early=float(e2.TS1_mean.mean()), ts1_late=float(l2.TS1_mean.mean()),
                    other_label_D={c: round(float(stats.ks_2samp(e2[c], l2[c])[0]), 3) for c in ["valve_pct", "pump_leak", "accumulator_bar"]}))
R["H7b"] = h7b
json.dump(R, open(Path(__file__).with_name("hyp_results.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
for h in h7b: print(h)

# H7 최종판: 부품 상태 4개(+조합)로 설명되는 부분을 빼고 남은 잔차가 앞뒤로 다른가
cell = cyc[COMP].astype(str).agg("-".join, axis=1)          # 부품 상태 조합 (최대 144칸)
h7c = []
for f in FEAT:
    if f == "PS1_seg_best": continue
    x = cyc[f]
    resid = x - x.groupby(cell).transform("mean")            # 같은 상태 조합의 평균을 뺌
    ok = resid.notna()
    r = resid[ok]; idx = cyc.index[ok]
    e3, l3 = r[idx < int(n * .3)], r[idx >= int(n * .7)]
    D, p = stats.ks_2samp(e3, l3)
    rho = stats.spearmanr(r, cyc.loc[ok, "TS1_mean"])[0]
    h7c.append(dict(feature=f, D=float(D), p=float(p), rho_temp=float(rho)))
adj = multipletests([h["p"] for h in h7c], method="holm")[1]
for h, a in zip(h7c, adj): h["p_holm"] = float(a)
h7c.sort(key=lambda h: -h["D"])
R["H7c"] = dict(n=len(h7c), n_sig=int(sum(h["p_holm"] < ALPHA for h in h7c)), n_large=int(sum(h["D"] >= 0.5 for h in h7c)),
                n_mid=int(sum(h["D"] >= 0.3 for h in h7c)), top=h7c[:10],
                n_cells=int(cell.nunique()))
json.dump(R, open(Path(__file__).with_name("hyp_results.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("H7c", {k: v for k, v in R["H7c"].items() if k != "top"})
for h in h7c[:12]: print(h["feature"], round(h["D"], 3), f'{h["p_holm"]:.2g}', "rho_temp", round(h["rho_temp"], 2))

# H7 최종: 부품 상태 4개가 전혀 안 바뀌는 200사이클 이상 구간 안에서, 앞 30% vs 뒤 30% (순수 시간 변화)
lens = run.value_counts(); long_runs = lens[lens >= 200].index
h7d = []
for rid in long_runs:
    s = cyc[run == rid].sort_values("cycle"); m = len(s); e4, l4 = s.iloc[: int(m * .3)], s.iloc[int(m * .7):]
    rows = []
    for f in FEAT:
        if f == "PS1_seg_best": continue
        a, b = e4[f].dropna(), l4[f].dropna()
        if len(a) < 5 or len(b) < 5 or (a.nunique() == 1 and b.nunique() == 1): continue
        D, p = stats.ks_2samp(a, b); rho = stats.spearmanr(s[f], s["cycle"], nan_policy="omit")[0]
        rows.append((f, D, p, rho))
    adj = multipletests([r[2] for r in rows], method="holm")[1]
    rows = sorted([(f, D, q, rho) for (f, D, _, rho), q in zip(rows, adj)], key=lambda r: -r[1])
    h7d.append(dict(cycles=f"{s.cycle.min()}~{s.cycle.max()}", n_cycles=m, state=key[s.index[0]],
                    stable_ratio=float((s.stable_flag == 0).mean()), n=len(rows),
                    n_sig=int(sum(r[2] < ALPHA for r in rows)), n_large=int(sum(r[1] >= 0.5 for r in rows)),
                    top=[(r[0], round(float(r[1]), 2), round(float(r[3]), 2)) for r in rows[:6]],
                    ts1=(round(float(e4.TS1_mean.mean()), 1), round(float(l4.TS1_mean.mean()), 1))))
R["H7d"] = h7d
json.dump(R, open(Path(__file__).with_name("hyp_results.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
for h in h7d: print(h)
