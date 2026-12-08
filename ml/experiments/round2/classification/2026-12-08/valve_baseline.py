"""Compare valve sensor reference intervals on stable UCI cycles.

Run from the repository root: python ml/experiments/round2/classification/2026-12-08/valve_baseline.py
The figures are exploratory, in-sample reference-range diagnostics, not classifier scores.
"""
import json
from pathlib import Path

import pandas as pd


HERE = Path(__file__).resolve().parent
ROOT = next(p for p in HERE.parents if (p / "data/processed/hyd_cycles_v2.csv").exists())
METRICS = ("PS2_mean", "PS2_std", "FS1_mean")
WINDOWS = {"min_max": (0, 1), "p01_p99": (.01, .99),
           "p05_p95_current": (.05, .95), "p10_p90": (.10, .90)}


def main():
    df = pd.read_csv(ROOT / "data/processed/hyd_cycles_v2.csv")
    stable = df.loc[df.stable_flag.eq(0)]
    normal = stable.loc[stable.valve_pct.eq(100)]
    result = {"stableRows": len(stable), "normalReferenceRows": len(normal),
              "metrics": METRICS, "windows": {}}
    for name, (lo_q, hi_q) in WINDOWS.items():
        bounds = {metric: (normal[metric].quantile(lo_q), normal[metric].quantile(hi_q))
                  for metric in METRICS}
        levels = {}
        for level in (100, 90, 80, 73):
            rows = stable.loc[stable.valve_pct.eq(level)]
            outside = pd.DataFrame({metric: rows[metric].lt(lo) | rows[metric].gt(hi)
                                    for metric, (lo, hi) in bounds.items()})
            levels[str(level)] = {"n": len(rows), "anyOutside": int(outside.any(axis=1).sum()),
                                  "anyOutsidePct": round(float(outside.any(axis=1).mean() * 100), 2),
                                  "byMetric": {metric: int(outside[metric].sum()) for metric in METRICS}}
        result["windows"][name] = {
            "bounds": {key: [round(float(value), 6) for value in pair] for key, pair in bounds.items()},
            "levels": levels,
        }
    out = HERE / "results/valve_baseline.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
