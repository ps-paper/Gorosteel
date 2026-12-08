"""Compare PR #40 shared accumulator features in the D8 health-index regression.

Run from repository root:
  python ml/experiments/round2/regression/2026-12-07/shared_feature_compare.py
Requires UCI data/raw, D8 data/processed/hyd_cycles_v2.csv and project requirements.
No model is exported and no existing screen feed is modified.
"""
import argparse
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

ROOT = Path(__file__).resolve().parents[5]
SOA = ROOT / "ml" / "experiments" / "soa"
sys.path.insert(0, str(SOA))
from accumulator_features import candidate_frames  # noqa: E402

LABELS = ["cooler_pct", "valve_pct", "pump_leak", "accumulator_bar", "stable_flag"]
NAMES = ("v2", "rates", "relative", "rates_relative")


def score(y, prediction):
    return {"R2": round(float(r2_score(y, prediction)), 5),
            "MAE": round(float(mean_absolute_error(y, prediction)), 5)}


def fit_predict(data, target, train, test):
    # Identical model and scaling to the D8 accumulator baseline.
    model = make_pipeline(StandardScaler(), Ridge(alpha=1, solver="svd"))
    return model.fit(data.iloc[train], target[train]).predict(data.iloc[test])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parent)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    csv_path = ROOT / "data" / "processed" / "hyd_cycles_v2.csv"
    data = pd.read_csv(csv_path)
    expected_columns = ["cycle", *[c for c in data if c not in ["cycle", *LABELS]], *LABELS]
    base = data.drop(columns=["cycle", *LABELS])
    if data.shape != (2205, 421) or list(data.columns) != expected_columns:
        raise ValueError("Expected 2,205 D8 rows, 415 features and 5 trailing targets")
    if not np.array_equal(data.cycle.to_numpy(), np.arange(2205)):
        raise ValueError("Cycle IDs must be original ordered 0..2204")
    if any(c.startswith("PS4_") for c in base):
        raise ValueError("D8 excludes PS4")
    base.index = pd.Index(data.cycle, name="cycle")
    candidates = candidate_frames(base)
    if tuple(candidates) != NAMES or not candidates["v2"].equals(base):
        raise ValueError("PR #40 candidate contract changed")
    for name, matrix in candidates.items():
        if not matrix.index.equals(base.index) or not np.isfinite(matrix.to_numpy()).all():
            raise ValueError(f"{name}: misaligned/non-finite features")
        if set(LABELS) & set(matrix.columns):
            raise ValueError(f"{name}: target leakage")
    y = (data.accumulator_bar.to_numpy() - 90) / 40
    cooler = data.cooler_pct.to_numpy()
    folds = list(KFold(5, shuffle=False).split(base))
    # Evaluate every fixed candidate on exactly the same held-out blocks.
    predictions = {name: np.empty(len(y)) for name in NAMES}
    for fold, (train, test) in enumerate(folds, start=1):
        for name in NAMES:
            predictions[name][test] = fit_predict(candidates[name], y, train, test)
        print(f"fixed fold {fold}/5", flush=True)
    previous = Path(__file__).with_name("oof_acc_D8_baseline.csv")
    if previous.exists():
        committed = pd.read_csv(previous)
        if not np.array_equal(committed.cycle.to_numpy(), data.cycle.to_numpy()):
            raise ValueError("Previous baseline cycle order differs")
        difference = float(np.max(np.abs(committed.pred_hi.to_numpy() - predictions["v2"])))
        if difference > 1e-5:
            raise ValueError(f"Existing D8 baseline differs: max prediction gap {difference}")
    else:
        difference = None
    # Choose only using the training partition of each outer fold.
    nested = np.empty(len(y))
    choices = []
    for fold, (train, test) in enumerate(folds, start=1):
        inner = KFold(4, shuffle=False)
        ranks = []
        for name in NAMES:
            estimates = np.empty(len(train))
            for inner_train, inner_test in inner.split(train):
                fit = train[inner_train]
                valid = train[inner_test]
                estimates[inner_test] = fit_predict(candidates[name], y, fit, valid)
            ranks.append({"features": name, **score(y[train], estimates)})
        selected = min(ranks, key=lambda row: (row["MAE"], row["features"]))["features"]
        nested[test] = fit_predict(candidates[selected], y, train, test)
        choices.append({"fold": fold, "chosen": selected, "inner_scores": ranks,
                        "outer": score(y[test], nested[test])})
        print(f"nested fold {fold}/5 chose {selected}", flush=True)

    summary = {"method": "D8 415 features, shared PR #40 candidate_frames, StandardScaler + Ridge(alpha=1, solver=svd)",
               "evaluation": "5 ordered contiguous held-out blocks; inner 4 blocks choose minimum MAE; not forward-only",
               "candidate_widths": {name: candidates[name].shape[1] for name in NAMES},
               "previous_baseline_max_prediction_difference": difference, "fixed": {}, "nested": {},
               "target": {"R2_at_least": .80, "MAE_at_most": .10}}
    for name, prediction in [*predictions.items(), ("nested", nested)]:
        result = {"overall": score(y, prediction),
                  "blocks": [{"fold": i, **score(y[test], prediction[test]),
                              "cooler_conditions": sorted(map(int, np.unique(cooler[test])))}
                             for i, (_, test) in enumerate(folds, start=1)],
                  "by_cooler": [{"cooler_pct": int(value), "n": int((cooler == value).sum()),
                                 **score(y[cooler == value], prediction[cooler == value])}
                                for value in sorted(np.unique(cooler))]}
        result["target_met"] = (result["overall"]["R2"] >= .80 and result["overall"]["MAE"] <= .10)
        if name == "nested":
            result["choices"] = choices
            summary["nested"] = result
        else:
            summary["fixed"][name] = result
    output = pd.DataFrame({"cycle": data.cycle, "fold": np.repeat(np.arange(1, 6), 441),
                           "cooler_pct": cooler, "actual_hi": y,
                           **{f"pred_{name}": predictions[name] for name in NAMES},
                           "pred_nested": nested})
    output.to_csv(args.output / "shared_feature_oof.csv", index=False)
    (args.output / "shared_feature_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2),
                                                encoding="utf-8")
    print(json.dumps({"fixed": {n: summary["fixed"][n]["overall"] for n in NAMES},
                      "nested": summary["nested"]["overall"]}, indent=2), flush=True)


if __name__ == "__main__":
    main()
