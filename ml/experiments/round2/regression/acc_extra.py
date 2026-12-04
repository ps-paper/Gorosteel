"""Small supplementary accumulator regressors, same 5 chronological folds."""
import json
import sys
from pathlib import Path
import numpy as np
import pandas as pd
from sklearn.cross_decomposition import PLSRegression
from sklearn.decomposition import PCA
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
for key, val in [('SE_mean',se.mean(1)),('SE_std',se.std(1)),('SE_min',se.min(1)),('SE_max',se.max(1))]:
    if key in X: X[key]=val
for i,g in enumerate(np.array_split(se,12,axis=1)):
    key=f'SE_s{i}_mean'
    if key in X:X[key]=g.mean(1)
CV=list(KFold(5,shuffle=False).split(X))
physical=('PS1','PS2','PS5','PS6','EPS1','FS1','FS2','VS1')
sets={
  'all':X,
  'hydraulic_electrical':X[[x for x in X if x.startswith(physical)]],
  'pressure_only':X[[x for x in X if x.startswith(('PS1','PS2','PS5','PS6'))]],
  'pressure_flow':X[[x for x in X if x.startswith(('PS1','PS2','PS5','PS6','FS1','FS2'))]],
  'dynamic_all':X[[x for x in X if x.endswith('_std') or '_fft' in x]],
}
rows=[]
for key,df in sets.items():
    a=df.to_numpy(dtype=float)
    configs=[('Ridge_1',lambda:make_pipeline(StandardScaler(),Ridge(alpha=1))),
             ('Ridge_10',lambda:make_pipeline(StandardScaler(),Ridge(alpha=10)))]
    if key=='all':
        configs += [('PLS_4',lambda:make_pipeline(StandardScaler(),PLSRegression(n_components=4))),
                    ('PLS_12',lambda:make_pipeline(StandardScaler(),PLSRegression(n_components=12))),
                    ('PCR_20',lambda:make_pipeline(StandardScaler(),PCA(n_components=20),Ridge(alpha=10)))]
    for name,mk in configs:
        pred=np.zeros_like(y)
        for tr,te in CV:
            pred[te]=np.asarray(mk().fit(a[tr],y[tr]).predict(a[te])).ravel()
        row={'features':key,'model':name,'R2':round(float(r2_score(y,pred)),5),
             'MAE':round(float(mean_absolute_error(y,pred)),5),'n_features':len(df.columns)}
        rows.append(row)
        print(json.dumps(row,ensure_ascii=False),flush=True)
pd.DataFrame(rows).to_csv(HERE/'results'/'acc_extra_scores.csv',index=False)
