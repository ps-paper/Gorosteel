"""블록 평가에서 왜 RF가 냉각기·축압기에서 무너지는지 진단 (SOA 4절 해설).

- 블록마다 시험 구간에 어떤 등급이 들어가는지
- 블록별 축압기 F1 (RF vs LDA), 블록별 평균 유온(TS1) → 운전 조건 이동
- 온도처럼 천천히 변하는 센서(TS, CE, CP)를 빼면 어떻게 되는지
결과는 화면 출력만 합니다. 약 5~10분.
"""
import warnings

import pandas as pd
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import f1_score
from sklearn.model_selection import KFold, StratifiedKFold, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from features import load

warnings.filterwarnings("ignore")
X1, X2, prof = load()
blk = KFold(5, shuffle=False)


def rf():
    return RandomForestClassifier(n_estimators=300, n_jobs=-1, random_state=0, class_weight="balanced")


def lda():
    return make_pipeline(StandardScaler(), LinearDiscriminantAnalysis())


print("== 블록별 시험 구간: 사이클 범위, 축압기 등급(학습/시험), 냉각기 등급(시험)")
for k, (tr, te) in enumerate(blk.split(X2)):
    print(k, te.min(), te.max(), "축압기 학습", sorted(prof.acc.iloc[tr].unique().tolist()),
          "시험", prof.acc.iloc[te].value_counts().sort_index().to_dict(),
          "냉각기 시험", prof.cooler.iloc[te].value_counts().sort_index().to_dict())

for name, mk in [("RF", rf), ("LDA", lda)]:
    p = cross_val_predict(mk(), X2, prof.acc, cv=blk)
    print(name, "블록별 축압기 F1", [round(f1_score(prof.acc.iloc[te], p[te], average="macro"), 3) for _, te in blk.split(X2)])
print("블록별 평균 TS1 (°C)", [round(float(X2.TS1_mean.iloc[te].mean()), 1) for _, te in blk.split(X2)])

print("== 지름길 점검 (RF, v2)")
y = prof.acc
cv = StratifiedKFold(5, shuffle=True, random_state=0)
Xn = X2[[c for c in X2.columns if not c.startswith(("CE_", "CP_"))]]
print(" CE/CP 제외, 블록 F1", round(f1_score(y, cross_val_predict(rf(), Xn, y, cv=blk), average="macro"), 3))
imp = pd.Series(rf().fit(X2, y).feature_importances_, X2.columns)
print(" TS 중요도 합", round(imp[[c for c in imp.index if c.startswith("TS")]].sum(), 3))

print("== 천천히 변하는 센서(TS, CE, CP) 제외, 블록 F1")
Xs = X2[[c for c in X2.columns if not c.startswith(("CE_", "CP_", "TS"))]]
for name, mk in [("RF", rf), ("LDA", lda)]:
    print(" ", name, round(f1_score(y, cross_val_predict(mk(), Xs, y, cv=blk), average="macro"), 3))
