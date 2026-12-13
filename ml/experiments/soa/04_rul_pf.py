"""잔여 수명(RUL)·P-F 사전 검증 (SOA 6절, 요구사항 MR-09~11).

- 건강 지수 회귀: 채택 모델 그대로. 밸브·펌프 RandomForest, 축압기 Ridge(alpha=10) + StandardScaler. 특징 v2
- 열화 궤적: 축압기 = 실제 시간 순서 3개 / 펌프 12개·밸브 36개 = 시간 역순(의사 궤적)
- 검증: 궤적 단위로 빼고 학습 (축압기 3겹, 펌프·밸브 5겹) (결정 D3)
- P 탐지: 건강 지수 5사이클 이동 중앙값이 P 경계 아래로 5사이클 연속
- RUL(t) = 학습 궤적의 평균 P-F 간격 − (t − P 탐지 시점)
- 축압기는 기준선 보정도 비교: 궤적 시작 50사이클(정비 직후 정상)의 평균을 빼서 표준화
결과: outputs/04_rul_pf.json (궤적별 표), outputs/04_rul_fig.json (그림용 곡선). 약 5분.
"""
import json

import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.model_selection import GroupKFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from features import OUT, health_index, load

_, X2, p = load()
X = X2.values.astype(float)
HI = {k: v.values for k, v in health_index(p).items() if k != "cooler"}   # 냉각기는 궤적 1개라 검증 불가
PTH = {"acc": .8125, "valve": .815, "pump": .75}     # 정상과 첫 주의 단계의 중간
FTH = {"acc": .125, "valve": .13, "pump": .25}       # 마지막 주의와 위험 단계의 중간
W = 5


def trajectories(c):
    """정상(P 위) → 위험(F 아래)으로 단조 감소하는 구간들"""
    idx = np.arange(len(X))
    h = HI[c]
    if c != "acc":
        idx = idx[::-1]                               # 시간 역순 (의사 궤적)
    out, s = [], 0
    for i in range(1, len(idx) + 1):
        if i == len(idx) or h[idx[i]] > h[idx[i - 1]] + 1e-9:
            seg = idx[s:i]
            hs = h[seg]
            if hs.min() < FTH[c] and hs.max() > PTH[c]:
                out.append(seg)
            s = i
    return out


def baseline(Xa, trajs, nb=50):
    """기준선 보정: 궤적마다 시작 nb사이클(정비 직후 정상)의 평균을 빼고 전체 표준편차로 나눈다. 축압기 비교 실험용."""
    Z = np.full_like(Xa, np.nan)
    sd = Xa.std(0) + 1e-9
    for seg in trajs:
        Z[seg] = (Xa[seg] - Xa[seg[:nb]].mean(0)) / sd
    return Z


def model(c):
    """부품별 건강 지수 회귀 모델 (채택 모델과 같은 설정)."""
    if c in ("pump", "valve"):
        return RandomForestRegressor(n_estimators=300, n_jobs=-1, random_state=0)
    return make_pipeline(StandardScaler(), Ridge(alpha=10))


def run(c, base=False):
    """궤적 단위 교차검증으로 건강 지수를 예측하고, 궤적마다 P 탐지 시점·RUL 오차·하한 포함 여부를 계산한다.

    P-F 간격은 시험 궤적을 뺀 나머지 궤적의 평균을 쓴다(시험 궤적의 정답을 미리 보지 않기 위해).
    """
    T = trajectories(c)
    g = np.full(len(X), -1)
    for k, seg in enumerate(T):
        g[seg] = k
    Xa = baseline(X, T) if base else X
    usable = g >= 0 if base else np.ones(len(X), bool)
    pred = np.full(len(X), np.nan)
    for _, te_runs in GroupKFold(min(5, len(T))).split(np.arange(len(T)), groups=np.arange(len(T))):
        te = np.concatenate([T[k] for k in te_runs])
        tr = np.where(usable & ~np.isin(np.arange(len(X)), te))[0]
        pred[te] = model(c).fit(Xa[tr], HI[c][tr]).predict(Xa[te])
    rows, curves = [], []
    for k, seg in enumerate(T):
        h = HI[c][seg]
        P, F = int(np.argmax(h < PTH[c])), int(np.argmax(h < FTH[c]))
        pf_tr = np.mean([int(np.argmax(HI[c][s] < FTH[c])) - int(np.argmax(HI[c][s] < PTH[c]))
                         for j, s in enumerate(T) if j != k])
        hp = pd.Series(pred[seg]).rolling(W, min_periods=1).median().values
        below = hp < PTH[c]
        det = next((t for t in range(W - 1, len(seg)) if below[t - W + 1:t + 1].all()), None)
        mae = (np.mean([abs((pf_tr - (t - det)) - (F - t)) for t in range(det, F + 1)])
               if det is not None and det <= F else None)
        rows.append(dict(traj=k, start=int(seg[0]), P_true=P, F_true=F, PF=F - P, P_det=det,
                         delay=None if det is None else det - P, false_alarm=bool(det is not None and det < P),
                         lead=None if det is None else F - det, rul_mae=None if mae is None else round(float(mae), 1),
                         cooler=sorted(set(p.cooler.values[seg[:P]].tolist()))))
        curves.append(dict(true=h.round(3).tolist(), pred=hp.round(3).tolist(), P=P, F=F, det=det, pf=pf_tr))
    return rows, curves


if __name__ == "__main__":
    res, figs = {}, {}
    for c, base in [("pump", False), ("valve", False), ("acc", False), ("acc", True)]:
        key = c + ("_base" if base else "")
        rows, curves = run(c, base)
        res[key] = rows
        if key == "acc_base":
            figs["acc_run2"] = curves[1]
        if key == "pump":
            figs["pump0"] = curves[0]
        df = pd.DataFrame(rows)
        print(f"\n[{key}] 궤적 {len(df)}개  P-F {df.PF.unique()}  오경보 {df.false_alarm.sum()}  "
              f"P 지연(오경보 제외) {df.loc[~df.false_alarm, 'delay'].tolist()[:6]}  RUL MAE {df.rul_mae.tolist()[:6]}")
        if c == "acc":
            print(df[["traj", "start", "cooler", "P_true", "F_true", "P_det", "delay", "lead", "rul_mae"]].to_string())
    json.dump(res, open(OUT / "04_rul_pf.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1, default=str)
    json.dump(figs, open(OUT / "04_rul_fig.json", "w"), default=float)
