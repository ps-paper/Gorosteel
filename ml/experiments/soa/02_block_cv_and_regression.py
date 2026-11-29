"""[주 평가] 순서 블록 5겹으로 RF vs LDA 분류, 건강 지수 회귀 비교 (SOA 4~5절, 기획안 9절 표).

- [a] 분류: 사이클을 섞지 않고 순서대로 5등분 (결정 D3)
- [b] 축압기가 냉각기 신호를 지름길로 쓰는지 점검 (요구사항 MR-06)
- [c] 건강 지수 회귀: 무작위 5겹과 블록 5겹을 함께 기록 (차이 = 부풀려진 정도)
결과: outputs/02_block_classification.csv, outputs/02_regression.csv. 약 30~40분 (RF·HGB 회귀가 오래 걸림).
"""
import time
import warnings

import pandas as pd
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
from sklearn.dummy import DummyRegressor
from sklearn.ensemble import HistGradientBoostingRegressor, RandomForestClassifier, RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import f1_score, mean_absolute_error, r2_score
from sklearn.model_selection import KFold, StratifiedKFold, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from features import OUT, health_index, load

warnings.filterwarnings("ignore")
X1, X2, prof = load()


def rf():
    return RandomForestClassifier(n_estimators=300, n_jobs=-1, random_state=0, class_weight="balanced")


def lda():
    return make_pipeline(StandardScaler(), LinearDiscriminantAnalysis())


# [a] 순서 블록 5겹 분류
print("[a] 순서 블록 5겹 macro F1")
blk = KFold(5, shuffle=False)
rows = []
for fs, X in [("v1", X1), ("v2", X2)]:
    for tgt in ["cooler", "valve", "pump", "acc"]:
        y = prof[tgt]
        for mn, mk in [("RF", rf), ("LDA", lda)]:
            p = cross_val_predict(mk(), X, y, cv=blk)
            rows.append(dict(features=fs, target=tgt, model=mn, macroF1=round(f1_score(y, p, average="macro"), 3)))
            print(rows[-1], flush=True)
pd.DataFrame(rows).to_csv(OUT / "02_block_classification.csv", index=False)

# [b] 축압기 지름길 점검
print("\n[b] 축압기 지름길 점검 (RF, v2, 무작위 5겹)")
cv = StratifiedKFold(5, shuffle=True, random_state=0)
y = prof["acc"]
p = cross_val_predict(rf(), X2, y, cv=cv)
for c in [3, 20, 100]:
    m = prof.cooler == c
    print(" 냉각기", c, "% 구간 안에서 축압기 macro F1", round(f1_score(y[m], p[m], average="macro"), 3))
Xn = X2[[c for c in X2.columns if not c.startswith(("CE_", "CP_"))]]
p2 = cross_val_predict(rf(), Xn, y, cv=cv)
print(" CE·CP 제외 macro F1", round(f1_score(y, p2, average="macro"), 3))
imp = pd.Series(rf().fit(X2, y).feature_importances_, X2.columns).sort_values(ascending=False)
print(" 중요도 상위 10:", imp.head(10).round(3).to_dict())
print(" CE/CP 중요도 합", round(imp[[c for c in imp.index if c.startswith(("CE_", "CP_"))]].sum(), 3))

# [c] 건강 지수 회귀
print("\n[c] 건강 지수 회귀 (무작위 5겹 / 순서 블록 5겹)")
regs = {"Dummy": lambda: DummyRegressor(),
        "Ridge": lambda: make_pipeline(StandardScaler(), Ridge(alpha=1.0)),
        "RF": lambda: RandomForestRegressor(n_estimators=300, n_jobs=-1, random_state=0),
        "HGB": lambda: HistGradientBoostingRegressor(max_iter=300, learning_rate=0.08, random_state=0)}
rows = []
for tgt, yv in health_index(prof).items():
    for rn, mk in regs.items():
        for cvn, cvo in [("random", KFold(5, shuffle=True, random_state=0)), ("block", KFold(5, shuffle=False))]:
            t = time.time()
            p = cross_val_predict(mk(), X2, yv, cv=cvo)
            rows.append(dict(target=tgt, model=rn, cv=cvn, MAE=round(mean_absolute_error(yv, p), 3),
                             R2=round(r2_score(yv, p), 3), sec=round(time.time() - t)))
            print(rows[-1], flush=True)
pd.DataFrame(rows).to_csv(OUT / "02_regression.csv", index=False)
