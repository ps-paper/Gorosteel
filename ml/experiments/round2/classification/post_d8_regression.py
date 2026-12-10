"""Regression scores after the single-source D8 feature change (415 columns)."""
import json,sys
from pathlib import Path
import numpy as np
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import r2_score,mean_absolute_error
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
HERE=Path(__file__).resolve().parent;sys.path.insert(0,str(HERE.parents[1]/'soa'))
from features import load,health_index
_,X,p=load();a=X.to_numpy(dtype=float); ys=health_index(p);rows=[]
for c,y0 in ys.items():
    y=y0.to_numpy();pred=np.empty_like(y)
    for tr,te in KFold(5,shuffle=False).split(a):
        model=(RandomForestRegressor(n_estimators=300,n_jobs=4,random_state=0) if c in ('valve','pump')
               else make_pipeline(StandardScaler(),Ridge(alpha=1)))
        pred[te]=model.fit(a[tr],y[tr]).predict(a[te])
    row={'component':c,'model':'RF_300' if c in ('valve','pump') else 'Ridge_1',
         'n_features':a.shape[1],'R2':round(float(r2_score(y,pred)),5),
         'MAE':round(float(mean_absolute_error(y,pred)),5)}
    rows.append(row);print(json.dumps(row,ensure_ascii=False),flush=True)
(HERE/'results'/'post_d8_regression.json').write_text(json.dumps(rows,ensure_ascii=False,indent=2),encoding='utf8')
