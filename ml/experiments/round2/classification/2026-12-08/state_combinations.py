"""Count stable UCI condition combinations and cross-check displayed judgments.

Run from the repository root: python ml/experiments/round2/classification/2026-12-08/state_combinations.py
"""
import json
import sys
from pathlib import Path

import pandas as pd


HERE = Path(__file__).resolve().parent
ROOT = next(p for p in HERE.parents if (p / "data/processed/hyd_cycles_v2.csv").exists())
LABELS = ["cooler_pct", "valve_pct", "pump_leak", "accumulator_bar", "stable_flag"]
NORMAL = {"cooler_pct": 100, "valve_pct": 100, "pump_leak": 0, "accumulator_bar": 130}
PART_COLUMNS = {"cooler": "cooler_pct", "valve": "valve_pct", "pump": "pump_leak",
                "accumulator": "accumulator_bar"}


def main():
    df = pd.read_csv(ROOT / "data/processed/hyd_cycles_v2.csv")
    raw = pd.read_csv(ROOT / "data/raw/profile.txt", sep="\t", header=None, names=LABELS)
    if not df[LABELS].reset_index(drop=True).equals(raw) or df.cycle.tolist() != list(range(2205)):
        raise ValueError("Processed cycles and raw UCI labels/order differ")
    stable = df.loc[df.stable_flag.eq(0)]

    # The backend feed is what the screen displays; labels alone do not determine scenes.
    sys.path.insert(0, str(ROOT / "backend"))
    from app.services.model_feed import model_feed_json  # noqa: PLC0415

    feed = json.loads(model_feed_json())
    feed_rows = feed["cycles"]
    if len(feed_rows) != len(df) or any(
        row["sourceCycle"] != i + 1 or any(
            row["components"][part]["label"] != df.iloc[i][column]
            for part, column in PART_COLUMNS.items())
        for i, row in enumerate(feed_rows)
    ):
        raise ValueError("Model feed and processed UCI labels/order differ")

    def select(**values):
        return stable.loc[pd.concat([stable[k].eq(v) for k, v in values.items()], axis=1).all(axis=1)]

    def cycles(rows):
        return (rows.cycle + 1).astype(int).tolist()

    valve = select(**{**NORMAL, "valve_pct": 90})
    accumulator = select(**{**NORMAL, "accumulator_bar": 115})
    pump = select(**{**NORMAL, "pump_leak": 2})
    pump_all = stable.loc[stable.pump_leak.eq(2)]
    other_abnormal = sum(pump_all[k].ne(v).astype(int) for k, v in NORMAL.items() if k != "pump_leak")

    screen = {}
    for part, grade in (("valve", "observe"), ("accumulator", "observe"), ("pump", "risk")):
        expected = {p: "normal" for p in PART_COLUMNS}
        expected[part] = grade
        rows = stable.loc[stable.cycle.map(lambda c: all(
            feed_rows[int(c)]["components"][p]["predicted"] == severity
            for p, severity in expected.items()))]
        screen[f"{part}_{grade}_only"] = {"count": len(rows), "sourceCycles": cycles(rows)}

    result = {
        "feedVersion": feed["version"], "totalCycles": len(df), "stableCycles": len(stable),
        "labelCases": {
            "valve_observe_only": {"count": len(valve), "sourceCycles": cycles(valve)},
            "acc_observe_only": {"count": len(accumulator), "sourceCycles": cycles(accumulator)},
            "pump_risk_only": {"count": len(pump), "sourceCycles": cycles(pump)},
            "pump_risk_with_other_abnormal": {
                "count": int((other_abnormal > 0).sum()),
                "otherAbnormalCountDistribution": {str(n): int((other_abnormal == n).sum()) for n in range(4)},
            },
        },
        "screenCases": screen,
    }
    out = HERE / "results/state_combinations.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
