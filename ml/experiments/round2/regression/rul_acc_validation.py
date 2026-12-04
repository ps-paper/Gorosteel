"""Independent execution of the repository's accumulator trajectory checks.

Reuses exact definitions from 04_rul_pf.py without running pump/valve fits.
"""
import json
import sys
from pathlib import Path

import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]/'soa'))
import legacy_features; sys.modules['features'] = legacy_features  # 이 실험은 D8 이전 특징(413개) 기준
source = (HERE.parents[1]/'soa'/'04_rul_pf.py').read_text(encoding='utf8')
defs = source.split('res, figs = {}, {}')[0]
ns = {'__name__':'rul_acc_definitions'}
exec(compile(defs, '04_rul_pf.py', 'exec'), ns)
out = {}
for variant in ('legacy_SE', 'SE_corrected'):
    if variant == 'SE_corrected':
        import numpy as np
        se = pd.read_csv(HERE.parents[3]/'data'/'raw'/'SE.txt', sep='\t', header=None).to_numpy()
        se = se[:,np.r_[0,9:se.shape[1]]]
        X = ns['X2'].copy()
        for key, value in [('SE_mean',se.mean(1)),('SE_std',se.std(1)),
                           ('SE_min',se.min(1)),('SE_max',se.max(1))]:
            if key in X.columns:
                X[key]=value
        for k, block in enumerate(np.array_split(se,12,axis=1)):
            key=f'SE_s{k}_mean'
            if key in X.columns:
                X[key]=block.mean(1)
        ns['X']=X.values.astype(float)
    for base in (False,True):
        rows,_ = ns['run']('acc',base)
        out[f'{variant}_baseline50_{base}']=rows
        print(variant,'baseline50',base, 'false_alarms',sum(x['false_alarm'] for x in rows),
              'delays',[x['delay'] for x in rows],
              'RUL_MAE',[x['rul_mae'] for x in rows],flush=True)
(HERE/'results'/'rul_acc_results.json').write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf8')
