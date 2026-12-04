"""D3 chronological block classification; D8 candidate pipeline, exploratory tuning.

Model preprocessing is fit inside each fold. OOF probabilities are used for
the exploratory threshold comparison. A nested threshold check is separate.
"""
import json
import sys
from pathlib import Path
import numpy as np
import pandas as pd
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
from sklearn.metrics import f1_score, recall_score, confusion_matrix
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parents[1]/'soa'))
from features import load
OUT=HERE/'results'; OUT.mkdir(exist_ok=True)
X1,Xnew,prof=load()
legacy_cache=HERE.parents[1]/'soa'/'cache'/'features.pkl'
if not legacy_cache.exists():
    from legacy_features import load as load_legacy
    load_legacy(refresh=True)
_,Xold,_=pd.read_pickle(legacy_cache)
worst={'cooler':3,'valve':73,'pump':2,'acc':90}
normal={'cooler':100,'valve':100,'pump':0,'acc':130}
outer=list(KFold(5,shuffle=False).split(Xnew))
records=[]; oof={}

def lda(shrink=None):
    return make_pipeline(StandardScaler(),LinearDiscriminantAnalysis(
        solver='svd' if shrink is None else 'lsqr',shrinkage=shrink))

def evaluate(name,X,target,shrink=None,keep_probs=False):
    a=np.asarray(X,dtype=float); y=prof[target].to_numpy()
    pred=np.empty_like(y); proba=np.zeros((len(y),len(np.unique(y))))
    classes=np.sort(np.unique(y))
    for tr,te in outer:
        m=lda(shrink).fit(a[tr],y[tr]);pred[te]=m.predict(a[te])
        proba[te]=m.predict_proba(a[te])
        assert np.array_equal(m[-1].classes_,classes)
    metrics=dict(run=name,target=target,n_features=a.shape[1],macro_F1=round(float(f1_score(y,pred,average='macro')),5),
                 worst_recall=round(float(recall_score(y,pred,labels=[worst[target]],average='macro')),5),
                 normal_to_worst=int(((y==normal[target])&(pred==worst[target])).sum()),
                 normal_n=int((y==normal[target]).sum()),worst_n=int((y==worst[target]).sum()))
    records.append(metrics)
    pd.DataFrame(confusion_matrix(y,pred,labels=classes),index=classes,columns=classes).to_csv(OUT/f'confusion_{name}_{target}.csv')
    if keep_probs:
        pd.DataFrame({'cycle':np.arange(len(y)),'actual':y,'pred':pred,**{'p_'+str(c):proba[:,i] for i,c in enumerate(classes)}}).to_csv(
            OUT/f'oof_{name}_{target}.csv',index=False)
        oof[(name,target)]=(y,proba,classes)
    print(json.dumps(metrics,ensure_ascii=False),flush=True)

for c in ('cooler','valve','pump','acc'):
    evaluate('SOA_legacy',Xold,c,keep_probs=(c=='acc'))
    evaluate('D8_fixed',Xnew,c,keep_probs=(c=='acc'))

for sh in (0.05,0.2,'auto'):
    evaluate('D8_shrink_'+str(sh),Xnew,'acc',shrink=sh,keep_probs=True)

# Assessed separately from original feature set; feature definitions use only sensor values.
Xtemp=Xnew.copy(); t=np.maximum(Xtemp['TS1_mean'].to_numpy(),1)
for sensor in ('PS1','PS2','PS3','PS5','PS6','FS1','FS2'):
    key=sensor+'_mean'
    Xtemp[sensor+'_mean_per_TS1']=Xtemp[key].to_numpy()/t
evaluate('D8_temp_ratios',Xtemp,'acc',keep_probs=True)

def apply_threshold(prob,classes,tau):
    cls=np.array(classes); idx=int(np.where(cls==90)[0][0]); out=cls[np.argmax(prob,axis=1)]
    refuse=(out==90)&(prob[:,idx]<tau)
    alt=prob.copy();alt[:,idx]=-1
    out[refuse]=cls[np.argmax(alt[refuse],axis=1)]
    return out

threshold_rows=[]
for (name,c),(y,pr,classes) in oof.items():
    if c!='acc':continue
    for tau in (0.5,0.6,0.7,0.8,0.9,0.95,0.99):
        p=apply_threshold(pr,classes,tau)
        threshold_rows.append({'run':name,'threshold':tau,'macro_F1':round(float(f1_score(y,p,average='macro')),5),
                               'worst_recall':round(float(recall_score(y,p,labels=[90],average='macro')),5),
                               'normal_to_worst':int(((y==130)&(p==90)).sum())})
pd.DataFrame(threshold_rows).to_csv(OUT/'classification_threshold_exploratory.csv',index=False)

# Honest 2nd pass: choose threshold only from inner OOF predictions on each
# outer training subset. No outer labels are used in the threshold decision.
def nested_threshold(X):
    a=np.asarray(X,dtype=float);y=prof.acc.to_numpy(); pred=np.empty_like(y); choices=[]
    grid=(0.5,0.6,0.7,0.8,0.9,0.95,0.99)
    for k,(tr,te) in enumerate(outer,1):
        inner_prob=np.zeros((len(tr),len(np.unique(y))))
        for itr,ite in KFold(4,shuffle=False).split(tr):
            m=lda().fit(a[tr[itr]],y[tr[itr]])
            inner_prob[ite]=m.predict_proba(a[tr[ite]])
        classes=np.sort(np.unique(y)); yr=y[tr]
        ranked=[]
        for tau in grid:
            p=apply_threshold(inner_prob,classes,tau)
            recall=recall_score(yr,p,labels=[90],average='macro')
            if recall>=0.90:
                ranked.append((f1_score(yr,p,average='macro'),-int(((yr==130)&(p==90)).sum()),tau))
        best=max(ranked)[2] if ranked else 0.5
        outer_prob=lda().fit(a[tr],y[tr]).predict_proba(a[te])
        pred[te]=apply_threshold(outer_prob,classes,best)
        choices.append({'fold':k,'threshold':best})
    return {'run':'D8_nested_threshold','macro_F1':round(float(f1_score(y,pred,average='macro')),5),
            'worst_recall':round(float(recall_score(y,pred,labels=[90],average='macro')),5),
            'normal_to_worst':int(((y==130)&(pred==90)).sum()),'normal_n':int((y==130).sum()),'choices':choices}

nt=nested_threshold(Xnew)
(OUT/'classification_nested_threshold.json').write_text(json.dumps(nt,ensure_ascii=False,indent=2),encoding='utf8')
print(json.dumps(nt,ensure_ascii=False),flush=True)
pd.DataFrame(records).to_csv(OUT/'classification_scores.csv',index=False)
