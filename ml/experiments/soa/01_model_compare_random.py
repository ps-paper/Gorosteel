"""[참고용] 무작위 5겹 교차검증으로 분류 후보 4개 비교 (SOA 3절 첫 비교표).

사이클을 섞어서 평가하므로 점수가 부풀려집니다(결정 D3). 주 평가는 02번(블록 5겹)입니다.
결과: outputs/01_model_compare_random.csv. HGB 때문에 오래 걸립니다(약 20~30분).
"""
import time
import warnings

import pandas as pd
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import f1_score, recall_score
from sklearn.model_selection import StratifiedKFold, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from features import OUT, WORST, load

warnings.filterwarnings("ignore")
X1, X2, prof = load()
print("특징 v1", X1.shape[1], "v2", X2.shape[1])

models = {
    "LDA": make_pipeline(StandardScaler(), LinearDiscriminantAnalysis()),
    "LogReg": make_pipeline(StandardScaler(), LogisticRegression(max_iter=3000, C=1.0)),
    "RF": RandomForestClassifier(n_estimators=300, n_jobs=-1, random_state=0, class_weight="balanced"),
    "HGB": HistGradientBoostingClassifier(max_iter=300, learning_rate=0.08, random_state=0, class_weight="balanced"),
}
cv = StratifiedKFold(5, shuffle=True, random_state=0)
rows = []
for fs_name, X in [("v1", X1), ("v2", X2)]:
    for tgt in ["cooler", "valve", "pump", "acc"]:
        y = prof[tgt]
        for mn, m in models.items():
            t = time.time()
            p = cross_val_predict(m, X, y, cv=cv, n_jobs=1 if mn == "RF" else -1)
            rows.append(dict(features=fs_name, target=tgt, model=mn, macroF1=f1_score(y, p, average="macro"),
                             worst_recall=recall_score(y, p, labels=[WORST[tgt]], average="macro"), sec=time.time() - t))
            print(rows[-1], flush=True)
df = pd.DataFrame(rows)
df.to_csv(OUT / "01_model_compare_random.csv", index=False)
print(df.pivot_table(index=["features", "model"], columns="target", values="macroF1").round(3))
