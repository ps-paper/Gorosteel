"""Nested selection among predeclared LDA feature groups (no outer labels used)."""
import json,sys
from pathlib import Path
import numpy as np
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis as LDA
from sklearn.metrics import f1_score,recall_score
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
HERE=Path(__file__).resolve().parent;sys.path.insert(0,str(HERE.parents[1]/'soa'))
from features import load
_,X,p=load();y=p.acc.to_numpy()
sets={
 'D8_all':X,
 'without_TS_CE_CP':X[[s for s in X if not s.startswith(('TS','CE_','CP_'))]],
 'without_CE_CP':X[[s for s in X if not s.startswith(('CE_','CP_'))]],
}
def fit(X,tr,te):
    a=X.to_numpy(dtype=float)
    return make_pipeline(StandardScaler(),LDA()).fit(a[tr],y[tr]).predict(a[te])
outer_pred=np.empty_like(y);selected=[]
for fold,(tr,te) in enumerate(KFold(5,shuffle=False).split(X),1):
    ranked=[]
    for name,df in sets.items():
        inner_pred=np.empty(len(tr),dtype=y.dtype)
        for itr,ite in KFold(4,shuffle=False).split(tr):
            inner_pred[ite]=fit(df,tr[itr],tr[ite])
        f=f1_score(y[tr],inner_pred,average='macro');r=recall_score(y[tr],inner_pred,labels=[90],average='macro')
        if r>=.90: ranked.append((f,-int(((y[tr]==130)&(inner_pred==90)).sum()),name))
    choice=max(ranked)[2] if ranked else 'D8_all'
    outer_pred[te]=fit(sets[choice],tr,te)
    selected.append({'fold':fold,'features':choice,'inner_rule_feasible':bool(ranked)})
result={'method':'outer 5 blocks, feature group selected on inner 4 blocks by macro F1 subject to worst recall>=.90',
 'macro_F1':round(float(f1_score(y,outer_pred,average='macro')),5),
 'worst_recall':round(float(recall_score(y,outer_pred,labels=[90],average='macro')),5),
 'normal_to_worst':int(((y==130)&(outer_pred==90)).sum()),'normal_n':int((y==130).sum()),'folds':selected}
(HERE/'results'/'acc_nested_feature.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
print(json.dumps(result,ensure_ascii=False))
