"""Exploratory accumulator LDA feature choices; selection stays inside each fold."""
import json,sys
from pathlib import Path
import numpy as np,pandas as pd
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
from sklearn.feature_selection import SelectKBest,f_classif
from sklearn.metrics import f1_score,recall_score
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
HERE=Path(__file__).resolve().parent;sys.path.insert(0,str(HERE.parents[1]/'soa'))
from features import load
_,X,p=load();y=p.acc.to_numpy();splits=list(KFold(5,shuffle=False).split(X))
sets={
 'all':X,
 'no_TS_CE_CP':X[[s for s in X if not s.startswith(('TS','CE_','CP_'))]],
 'no_TS':X[[s for s in X if not s.startswith('TS')]],
 'no_CE_CP':X[[s for s in X if not s.startswith(('CE_','CP_'))]],
 'only_pressure_flow_energy':X[[s for s in X if s.startswith(('PS','FS','EPS'))]],
 'only_stds_fft':X[[s for s in X if s.endswith('_std') or '_fft' in s]],
}
rows=[]
for name,df in sets.items():
    a=df.to_numpy(dtype=float)
    ks=([None,40,100,200] if name=='all' else [None,100])
    for k in ks:
        if k is not None and k>=a.shape[1]:continue
        pred=np.empty_like(y)
        for tr,te in splits:
            steps=[]
            if k:steps.append(SelectKBest(f_classif,k=k))
            steps.extend([StandardScaler(),LinearDiscriminantAnalysis()])
            pred[te]=make_pipeline(*steps).fit(a[tr],y[tr]).predict(a[te])
        row={'features':name,'kbest':k or 'all','n_features':a.shape[1],
             'macro_F1':round(float(f1_score(y,pred,average='macro')),5),
             'worst_recall':round(float(recall_score(y,pred,labels=[90],average='macro')),5),
             'normal_to_worst':int(((y==130)&(pred==90)).sum())}
        rows.append(row);print(json.dumps(row,ensure_ascii=False),flush=True)
pd.DataFrame(rows).to_csv(HERE/'results'/'acc_feature_selection_exploratory.csv',index=False)
