"""Retrospective classification comparison using the RUL calibration windows."""
import json
from pathlib import Path
import runpy

import numpy as np
from threadpoolctl import threadpool_limits

from accumulator_study import decisions, measures, predict_prob
from features import OUT

WINDOW = 50


def compare():
    rul = runpy.run_path(str(Path(__file__).with_name("04_rul_pf.py")))
    _, frame, profile = rul["load"]()
    trajectories = rul["trajectories"]("acc")
    y = profile.acc.to_numpy()
    if frame.shape[1] != 415 or len(trajectories) < 2:
        raise ValueError("Expected D8 features and at least two accumulator trajectories")
    if any(len(seg) <= WINDOW for seg in trajectories):
        raise ValueError("Each trajectory needs evaluated cycles after calibration")

    # The calibration cycles are observed before prediction and never scored.
    centered = frame.copy()
    for seg in trajectories:
        centered.loc[seg] = frame.loc[seg] - frame.loc[seg[:WINDOW]].mean()
    evaluation = [seg[WINDOW:] for seg in trajectories]
    all_rows = np.concatenate(evaluation)
    predictions = {name: np.empty(len(frame), dtype=int) for name in ("raw", "centered")}
    folds = []
    for i, (seg, test) in enumerate(zip(trajectories, evaluation, strict=True)):
        train = np.concatenate([rows for j, rows in enumerate(evaluation) if j != i])
        fold = {"start": int(seg[0]), "evaluated": len(test),
                "calibration_130_bar": int((y[seg[:WINDOW]] == 130).sum()),
                "calibration_stable": int((profile.stable.iloc[seg[:WINDOW]] == 0).sum())}
        for name, inputs in (("raw", frame), ("centered", centered)):
            pred = decisions(predict_prob(inputs, y, train, test), 0.)
            predictions[name][test] = pred
            fold[name] = measures(y[test], pred)
        folds.append(fold)
    historical = {name: sum(row["false_alarm"] for row in rul["run"]("acc", enabled)[0])
                  for name, enabled in (("raw", False), ("centered", True))}
    return {"calibration_cycles": WINDOW, "evaluated_cycles": len(all_rows),
            "historical_rul_early_alerts": historical, "folds": folds,
            "pooled": {name: measures(y[all_rows], pred[all_rows])
                       for name, pred in predictions.items()}}


if __name__ == "__main__":
    with threadpool_limits(limits=1):
        result = compare()
    body = json.dumps(result, indent=2)
    (OUT / "accumulator_trajectory_baseline.json").write_text(body + "\n", encoding="utf-8")
    print(body)
