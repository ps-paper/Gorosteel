"""2026-12-07 D8 health-index regression audit; no final model export.

All tuning decisions are made using training portions of five contiguous
outer folds. The first fold and cooler-condition breakdown are reported.
"""
import json
import os
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, r2_score
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import MinMaxScaler, StandardScaler

ROOT = Path(__file__).resolve().parents[5]
CSV = ROOT / "data" / "processed" / "hyd_cycles_v2.csv"
OUT = Path(__file__).resolve().parent
OUT.mkdir(parents=True, exist_ok=True)
os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "2")

frame = pd.read_csv(CSV)
labels = ["cooler_pct", "valve_pct", "pump_leak", "accumulator_bar", "stable_flag"]
features = frame.drop(columns=["cycle", *labels])
assert frame.shape == (2205, 421) and features.shape[1] == 415
assert not features.columns.str.startswith("PS4").any()
assert features.notna().all().all() and np.isfinite(features.to_numpy()).all()
assert frame.cycle.tolist() == list(range(2205))

targets = {
    "cooler": (frame.cooler_pct.to_numpy() - 3) / 97,
    "valve": (frame.valve_pct.to_numpy() - 73) / 27,
    "pump": 1 - frame.pump_leak.to_numpy() / 2,
    "acc": (frame.accumulator_bar.to_numpy() - 90) / 40,
}
folds = list(KFold(5, shuffle=False).split(features))
assert all(np.all(np.diff(te) == 1) for _, te in folds)

def ridge(alpha=1.0, scaler="standard"):
    transform = StandardScaler() if scaler == "standard" else MinMaxScaler()
    return make_pipeline(transform, Ridge(alpha=alpha, solver="svd"))

def base_model(part):
    return (RandomForestRegressor(n_estimators=300, random_state=0, n_jobs=4)
            if part in ("valve", "pump") else ridge())

def metrics(y, pred):
    return {"R2": round(float(r2_score(y, pred)), 5),
            "MAE": round(float(mean_absolute_error(y, pred)), 5)}

def evaluate(part, data, name, maker, save=True):
    y = targets[part]
    pred = np.zeros(len(y))
    foldrows = []
    for fold, (tr, te) in enumerate(folds, 1):
        pred[te] = maker().fit(data.iloc[tr], y[tr]).predict(data.iloc[te])
        foldrows.append({"fold": fold, "cooler_conditions": sorted(map(int, frame.cooler_pct.iloc[te].unique())),
                         "n": len(te), **metrics(y[te], pred[te])})
        print(f"{name} {part}: fold {fold}/5 MAE {foldrows[-1]['MAE']:.5f}", flush=True)
    row = {"run": name, "part": part, "feature_count": len(data.columns),
           **metrics(y, pred), "first_block": foldrows[0], "folds": foldrows}
    if save:
        pd.DataFrame({"cycle":frame.cycle, "fold":np.arange(len(y))//441+1,
                      "cooler_pct":frame.cooler_pct, "actual_hi":y, "pred_hi":pred,
                      "residual":y-pred}).to_csv(OUT / f"oof_{part}_{name}.csv", index=False)
    return row

baseline_path = OUT / "baseline.json"
if baseline_path.exists() and os.environ.get("GOROSTEEL_RECOMPUTE") != "1":
    baseline = json.loads(baseline_path.read_text(encoding="utf-8"))
    assert all((OUT / f"oof_{p}_D8_baseline.csv").exists() for p in targets)
else:
    baseline = [evaluate(part, features, "D8_baseline", lambda p=part: base_model(p))
                for part in targets]
    baseline_path.write_text(json.dumps(baseline, ensure_ascii=False, indent=2), encoding="utf-8")

# Feature proposals use only observed sensors, never the true cooler label.
# Mean, std and twelve segment means were already in D8; these are new within-
# cycle changes and relative values that can be computed at prediction time.
sensor_names = ["PS1", "PS2", "PS3", "PS5", "PS6", "FS1", "FS2"]
augmented = features.copy()
for s in sensor_names:
    augmented[s + "_late_minus_early"] = features[s + "_s11_mean"] - features[s + "_s0_mean"]
    augmented[s + "_relative_change"] = augmented[s + "_late_minus_early"] / (features[s + "_std"] + 1e-4)

# This is a limited, declared comparison. Inner CV chooses a candidate by
# pooled inner MAE; no outer labels choose the candidate or hyperparameter.
configs = {
    "D8_Ridge_1_standard": (features, lambda: ridge(1, "standard")),
    "D8_Ridge_10_standard": (features, lambda: ridge(10, "standard")),
    "D8_Ridge_1_minmax": (features, lambda: ridge(1, "minmax")),
    "D8_delta_Ridge_1_standard": (augmented, lambda: ridge(1, "standard")),
    "D8_delta_Ridge_10_standard": (augmented, lambda: ridge(10, "standard")),
}
y = targets["acc"]
selected_pred = np.empty(len(y))
choices = []
for fold, (tr, te) in enumerate(folds, 1):
    records = []
    for name, (x, factory) in configs.items():
        inner_pred = np.empty(len(tr))
        for inner_tr, inner_te in KFold(4, shuffle=False).split(tr):
            train, valid = tr[inner_tr], tr[inner_te]
            inner_pred[inner_te] = factory().fit(x.iloc[train], y[train]).predict(x.iloc[valid])
        records.append({"candidate": name, **metrics(y[tr], inner_pred)})
    chosen = min(records, key=lambda row: (row["MAE"], row["candidate"]))
    data, maker = configs[chosen["candidate"]]
    selected_pred[te] = maker().fit(data.iloc[tr], y[tr]).predict(data.iloc[te])
    choices.append({"fold": fold, "chosen": chosen, "inner_candidates": records,
                    "outer": metrics(y[te], selected_pred[te]),
                    "cooler_conditions": sorted(map(int, frame.cooler_pct.iloc[te].unique()))})
    print(f"nested fold {fold}/5: {chosen['candidate']} outer MAE {choices[-1]['outer']['MAE']:.5f}", flush=True)

pd.DataFrame({"cycle":frame.cycle, "fold":np.arange(len(y))//441+1,
              "cooler_pct":frame.cooler_pct,"actual_hi":y,"pred_hi":selected_pred,
              "residual":y-selected_pred}).to_csv(OUT / "oof_acc_nested.csv", index=False)
by_cooler = []
for cooler in sorted(frame.cooler_pct.unique()):
    idx = frame.cooler_pct.to_numpy() == cooler
    prior = pd.read_csv(OUT / "oof_acc_D8_baseline.csv").pred_hi.to_numpy()
    by_cooler.append({"cooler_pct":int(cooler), "n":int(idx.sum()),
                      "baseline":metrics(y[idx], prior[idx]),
                      "nested":metrics(y[idx],selected_pred[idx])})
report = {"source_commit":"b282fa88cabe2ae966bf0bf27a5fe3b60520281c",
          "n_cycles":len(frame),"n_features":len(features.columns),
          "baseline":baseline,
          "acc_nested":{"overall":metrics(y,selected_pred),"choices":choices,
                        "first_block":metrics(y[folds[0][1]],selected_pred[folds[0][1]]),
                        "by_cooler":by_cooler},
          "caveat":"Contiguous held-out folds, not forward-only. Tested candidate set was designed here and must not be called final or independent test."}
(OUT / "results.json").write_text(json.dumps(report, ensure_ascii=False, indent=2),encoding="utf-8")
print(json.dumps({"baseline": [{k:r[k] for k in ('part','R2','MAE')} for r in baseline],
                  "acc_nested":report['acc_nested']['overall'], "first_block":report['acc_nested']['first_block']},ensure_ascii=True),flush=True)
