"""Fixed, out-of-fold scaler comparison for the D8 accumulator Ridge model."""
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, r2_score
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import MinMaxScaler, StandardScaler

root = Path(__file__).resolve().parents[5]
out = Path(__file__).resolve().parent
frame = pd.read_csv(root / "data" / "processed" / "hyd_cycles_v2.csv")
X = frame.drop(columns=["cycle", "cooler_pct", "valve_pct", "pump_leak", "accumulator_bar", "stable_flag"])
y = (frame.accumulator_bar.to_numpy() - 90) / 40
assert len(frame) == 2205 and X.shape[1] == 415

def score(actual, predicted):
    return {"R2": round(float(r2_score(actual, predicted)), 5),
            "MAE": round(float(mean_absolute_error(actual, predicted)), 5)}

rows = []
for label, scaler, alpha in [("standard_a1", StandardScaler, 1),
                             ("minmax_a1", MinMaxScaler, 1),
                             ("standard_a10", StandardScaler, 10)]:
    prediction = np.zeros(len(y))
    fold_rows = []
    for fold, (train, test) in enumerate(KFold(5, shuffle=False).split(X), 1):
        model = make_pipeline(scaler(), Ridge(alpha=alpha, solver="svd"))
        prediction[test] = model.fit(X.iloc[train], y[train]).predict(X.iloc[test])
        fold_rows.append({"fold": fold, **score(y[test], prediction[test])})
        print(label, fold, fold_rows[-1], flush=True)
    by_cooler = []
    for state in sorted(frame.cooler_pct.unique()):
        mask = frame.cooler_pct.to_numpy() == state
        by_cooler.append({"cooler_pct": int(state), "n": int(mask.sum()), **score(y[mask], prediction[mask])})
    rows.append({"model": label, "overall": score(y, prediction),
                 "first_block": fold_rows[0], "folds": fold_rows,
                 "by_cooler": by_cooler})
    pd.DataFrame({"cycle": frame.cycle, "fold": np.arange(len(y)) // 441 + 1,
                  "cooler_pct": frame.cooler_pct, "actual_hi": y,
                  "pred_hi": prediction, "residual": y - prediction}).to_csv(out / f"oof_acc_{label}.csv", index=False)
(out / "scaling_compare.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
