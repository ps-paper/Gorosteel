"""Reproducible first-pass regression and exploratory accumulator tuning.

Every model is trained only on the training indices of each chronological fold.
These are offline UCI experiment scores, not measured plant remaining life.
"""
import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.dummy import DummyRegressor
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, r2_score
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / 'soa'))
from legacy_features import load, health_index

OUT = HERE / 'results'
OUT.mkdir(exist_ok=True)
X1, Xold, prof = load()
ys = health_index(prof)
folds = list(KFold(n_splits=5, shuffle=False).split(Xold))


def score(name, X, y, make_model, target='acc', variant='legacy_SE', save_predictions=False):
    a = np.asarray(X, dtype=np.float64)
    b = np.asarray(y, dtype=np.float64)
    pred = np.full(b.shape, np.nan)
    t0 = time.time()
    fold_rows = []
    for i, (tr, te) in enumerate(folds, 1):
        m = make_model()
        pred[te] = m.fit(a[tr], b[tr]).predict(a[te])
        fold_rows.append(dict(fold=i, MAE=round(float(mean_absolute_error(b[te], pred[te])), 5),
                              R2=round(float(r2_score(b[te], pred[te])), 5)))
    record = dict(target=target, variant=variant, model=name, n_features=a.shape[1],
                  R2=round(float(r2_score(b, pred)), 5),
                  MAE=round(float(mean_absolute_error(b, pred)), 5),
                  seconds=round(time.time()-t0, 1), folds=fold_rows)
    if save_predictions:
        pd.DataFrame({'cycle':np.arange(len(b)), 'actual':b, 'prediction':pred,
                      'fold':np.repeat(np.arange(1, 6), [len(t) for _,t in folds])}).to_csv(
            OUT / f'oof_{target}_{variant}_{name}.csv', index=False)
    print(json.dumps({k:v for k,v in record.items() if k!='folds'}, ensure_ascii=False), flush=True)
    return record


def ridge(alpha):
    return lambda: make_pipeline(StandardScaler(), Ridge(alpha=alpha))


rows = []
# Match SOA: v2, old SE rule, 5 consecutive folds, one pooled out-of-fold score.
for c, y in ys.items():
    rows.append(score('Dummy', Xold, y, lambda: DummyRegressor(), c))
    rows.append(score('Ridge_1', Xold, y, ridge(1), c, save_predictions=True))
    if c in ('pump', 'valve'):
        rows.append(score('RF_300', Xold, y,
                          lambda: RandomForestRegressor(n_estimators=300, n_jobs=4, random_state=0), c,
                          save_predictions=True))

# Correct the SE positions (1..8 are the observed shared zeros). Other features
# are copied unchanged, so this comparison isolates the SE correction.
Xcorrect = Xold.copy()
se = pd.read_csv(HERE.parents[3] / 'data' / 'raw' / 'SE.txt', sep='\t', header=None).to_numpy()
se = se[:,np.r_[0,9:se.shape[1]]]
se_features = dict(SE_mean=se.mean(1), SE_std=se.std(1), SE_min=se.min(1), SE_max=se.max(1))
for i, segment in enumerate(np.array_split(se, 12, axis=1)):
    se_features[f'SE_s{i}_mean'] = segment.mean(1)
for col, vals in se_features.items():
    if col in Xcorrect.columns:
        Xcorrect[col] = vals
assert len(Xcorrect.columns)==len(Xold.columns)
rows.append(score('Ridge_1', Xcorrect, ys['acc'], ridge(1), variant='SE_corrected', save_predictions=True))

# Exploratory proposals: shrinkage, groups of physical sensors, and FS1 saturation.
nofeatures = [x for x in Xcorrect.columns if x.startswith(('TS','CE','CP','SE'))]
variants = {
    'corrected_all': Xcorrect,
    'without_temp_cooler_se': Xcorrect.drop(columns=nofeatures),
    'pressure_flow_power_vibration': Xcorrect[[x for x in Xcorrect if x.startswith(('PS','FS','EPS','VS'))]],
}
fs1 = pd.read_csv(HERE.parents[3] / 'data' / 'raw' / 'FS1.txt', sep='\t', header=None).to_numpy()
sat = (fs1 == 20.479).sum(1)
with_sat = Xcorrect.copy()
with_sat['FS1_saturation_count'] = sat
variants['corrected_plus_FS1_saturation'] = with_sat
# Temperature-normalized pressure and flow cycle means, assessed only as
# hypothetical engineering features; no label is consulted in construction.
with_ratio = with_sat.copy()
temperature = np.maximum(Xcorrect['TS1_mean'].to_numpy(), 1.0)
for key in ['PS1','PS2','PS3','PS5','PS6','FS1','FS2']:
    col = key + '_mean'
    if col in Xcorrect:
        with_ratio[key+'_mean_per_TS1'] = Xcorrect[col].to_numpy() / temperature
variants['corrected_plus_FS1_and_temp_ratios'] = with_ratio

for variant, X in variants.items():
    for a in (0.1, 1, 10, 100, 1000):
        if variant == 'corrected_all' and a == 1:
            continue
        rows.append(score(f'Ridge_{a}', X, ys['acc'], ridge(a), variant=variant))

pd.DataFrame([{k:v for k,v in r.items() if k!='folds'} for r in rows]).to_csv(OUT/'regression_scores.csv',index=False)
(OUT/'regression_full.json').write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding='utf8')
best = max((x for x in rows if x['target']=='acc' and x['model']!='Dummy'), key=lambda x:x['R2'])
print('BEST_EXPLORATORY',json.dumps(best,ensure_ascii=False),flush=True)
