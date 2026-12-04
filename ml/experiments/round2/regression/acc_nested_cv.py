"""Nested chronological blocked CV for Ridge alpha, corrected SE only."""
import json
import sys
from pathlib import Path
import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, r2_score
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parents[1]/'soa'))
from legacy_features import load,health_index
_,X,p=load()
y=health_index(p)['acc'].to_numpy()
se=pd.read_csv(HERE.parents[3]/'data'/'raw'/'SE.txt',sep='\t',header=None).to_numpy()
se=se[:,np.r_[0,9:se.shape[1]]]
for k,v in [('SE_mean',se.mean(1)),('SE_std',se.std(1)),('SE_min',se.min(1)),('SE_max',se.max(1))]:
    if k in X: X[k]=v
for i,g in enumerate(np.array_split(se,12,axis=1)):
    k=f'SE_s{i}_mean'
    if k in X:X[k]=g.mean(1)
a=X.to_numpy(dtype=float)
outer=list(KFold(5,shuffle=False).split(a))
pred=np.zeros_like(y)
chosen=[]
for fold,(tr,te) in enumerate(outer,1):
    ranked=[]
    for alpha in [0.1,1,10,100]:
        ip=np.zeros(len(tr))
        for itr,ite in KFold(4,shuffle=False).split(tr):
            ip[ite]=make_pipeline(StandardScaler(),Ridge(alpha=alpha)).fit(a[tr[itr]],y[tr[itr]]).predict(a[tr[ite]])
        ranked.append((mean_absolute_error(y[tr],ip),alpha))
    best=min(ranked)[1]
    pred[te]=make_pipeline(StandardScaler(),Ridge(alpha=best)).fit(a[tr],y[tr]).predict(a[te])
    chosen.append({'fold':fold,'alpha':best,'inner_MAE':round(min(ranked)[0],5),
                   'outer_MAE':round(float(mean_absolute_error(y[te],pred[te])),5)})
out={'method':'outer 5 chronological blocks; alpha selected by inner 4 chronological blocks training only',
     'R2':round(float(r2_score(y,pred)),5),'MAE':round(float(mean_absolute_error(y,pred)),5),'folds':chosen}
(HERE/'results'/'acc_nested_cv.json').write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf8')
print(json.dumps(out,ensure_ascii=False))
