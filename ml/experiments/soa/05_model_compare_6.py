"""[모델 선택] 6개 분류 모델을 같은 조건으로 비교 (중간발표 17·18번 장, 결정 D7).

- 입력: 특징 v2 413개 (PS4 제외)
- 평가: 순서 블록 5겹 (섞지 않음, 결정 D3)
- 모델: 모두 기본 설정(튜닝 전). 거리·선형 모델은 표준화 후 학습, 트리 모델은 그대로
- 지표: macro F1, 고장 직전 등급 재현율, 5겹 전체 학습 시간(초)
결과: outputs/05_model_compare.csv. 약 15분 (GBM이 부품당 2~3분).
"""
import time
import warnings

import pandas as pd
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import f1_score, recall_score
from sklearn.model_selection import KFold, cross_val_predict
from sklearn.neighbors import KNeighborsClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import SVC

from features import OUT, WORST, load

warnings.filterwarnings("ignore")
X1, X2, prof = load()
BLOCK = KFold(5, shuffle=False)


def scaled(model):
    return make_pipeline(StandardScaler(), model)


MODELS = {
    "LDA": lambda: scaled(LinearDiscriminantAnalysis()),
    "로지스틱": lambda: scaled(LogisticRegression(max_iter=3000, C=1.0)),
    "SVM(RBF)": lambda: scaled(SVC(C=1.0)),
    "kNN": lambda: scaled(KNeighborsClassifier(5)),
    "RF": lambda: RandomForestClassifier(n_estimators=300, n_jobs=-1, random_state=0, class_weight="balanced"),
    "GBM": lambda: HistGradientBoostingClassifier(random_state=0),
}

rows = []
for target in ["cooler", "valve", "pump", "acc"]:
    y = prof[target].to_numpy()
    for name, make in MODELS.items():
        t = time.time()
        pred = cross_val_predict(make(), X2, y, cv=BLOCK)
        row = {
            "부품": target,
            "모델": name,
            "macro_F1": round(f1_score(y, pred, average="macro"), 3),
            "고장직전_재현율": round(recall_score(y == WORST[target], pred == WORST[target]), 3),
            "학습시간_초": round(time.time() - t, 1),
        }
        rows.append(row)
        print(row, flush=True)

df = pd.DataFrame(rows)
df.to_csv(OUT / "05_model_compare.csv", index=False, encoding="utf-8-sig")
print(df.pivot(index="모델", columns="부품", values="macro_F1").loc[list(MODELS)])
