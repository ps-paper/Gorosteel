import csv
import json
from functools import lru_cache

from app.config import CYCLES_CSV

RIG_ID = "HYD-01"
UCI_CYCLE_COUNT = 2205

# Keep these experiment grades in step with frontend/src/monitoring.ts.
LABELS = {
    "cooler": ("cooler_pct", {100: "normal", 20: "caution", 3: "risk"}),
    "valve": ("valve_pct", {100: "normal", 90: "observe", 80: "caution", 73: "risk"}),
    "pump": ("pump_leak", {0: "normal", 1: "caution", 2: "risk"}),
    "accumulator": ("accumulator_bar", {130: "normal", 115: "observe", 100: "caution", 90: "risk"}),
}


class ModelFeedUnavailable(Exception):
    pass


@lru_cache(maxsize=1)
def model_feed_json() -> bytes:
    cycles = []
    try:
        with CYCLES_CSV.open(encoding="utf-8-sig", newline="") as file:
            for source_cycle, row in enumerate(csv.DictReader(file), start=1):
                if int(row["cycle"]) != source_cycle - 1:
                    raise ValueError("UCI cycles must be ordered from zero")
                components = {}
                for key, (column, severities) in LABELS.items():
                    label = int(row[column])
                    components[key] = {
                        "predicted": severities[label],
                        "evidence": f"UCI 실험 라벨 {column}={label}",
                    }
                cycles.append({"sourceCycle": source_cycle, "components": components})
        if len(cycles) != UCI_CYCLE_COUNT:
            raise ValueError(f"Expected {UCI_CYCLE_COUNT} UCI cycles, got {len(cycles)}")
    except (OSError, csv.Error, KeyError, TypeError, ValueError) as error:
        raise ModelFeedUnavailable("UCI model feed unavailable") from error

    return json.dumps(
        {
            "rigId": RIG_ID,
            "version": "uci-label-v0",
            "scoreDirection": "higher-is-more-anomalous",
            "cycles": cycles,
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
