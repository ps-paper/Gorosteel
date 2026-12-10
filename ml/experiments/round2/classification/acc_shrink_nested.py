"""Nested threshold check for shrinkage LDA; outer labels never select tau."""
import json, sys
from pathlib import Path
import numpy as np
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
from sklearn.metrics import f1_score,recall_score
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parents[1]/'soa'))
from features import load
_,X,p=load();a=X.to_numpy(dtype=float);y=p.acc.to_numpy();classes=np.sort(np.unique(y));i90=int(np.where(classes==90)[0][0]);
def model():return make_pipeline(StandardScaler(),LinearDiscriminantAnalysis(solver='lsqr',shrinkage='auto'))
def dec(pr,tau):
    ans=classes[np.argmax(pr,axis=1)]; reject=(ans==90)&(pr[:,i90]<tau)
    q=pr.copy();q[:,i90]=-1;ans[reject]=classes[np.argmax(q[reject],axis=1)];return ans
out=np.empty_like(y);rows=[]
for fold,(tr,te) in enumerate(KFold(5,shuffle=False).split(a),1):
    inner=np.zeros((len(tr),len(classes)))
    for itr,ite in KFold(4,shuffle=False).split(tr):
        m=model().fit(a[tr[itr]],y[tr[itr]])
        inner[ite]=m.predict_proba(a[tr[ite]])
    proposals=[]
    for tau in (0.5,0.6,0.7,0.8,0.9,0.95,0.99):
        pp=dec(inner,tau);r=recall_score(y[tr],pp,labels=[90],average='macro');f=f1_score(y[tr],pp,average='macro')
        if r>=.94 and f>=.68:
            proposals.append((int(((y[tr]==130)&(pp==90)).sum()),-f,-tau,tau))
    chosen=min(proposals)[3] if proposals else .5
    out[te]=dec(model().fit(a[tr],y[tr]).predict_proba(a[te]),chosen)
    rows.append({'fold':fold,'threshold':chosen,'inner_rule_feasible':bool(proposals)})
result={'method':'auto shrinkage LDA, threshold chosen by inner 4 blocks; require inner recall>=.94 and F1>=.68; minimize inner normal-to-worst',
        'macro_F1':round(float(f1_score(y,out,average='macro')),5),
        'worst_recall':round(float(recall_score(y,out,labels=[90],average='macro')),5),
        'normal_to_worst':int(((y==130)&(out==90)).sum()),'normal_n':int((y==130).sum()),'folds':rows}
(HERE/'results'/'acc_shrink_nested.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
print(json.dumps(result,ensure_ascii=False))
