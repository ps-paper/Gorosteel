import csv
import json
import logging
import math
from functools import lru_cache

from app.config import CYCLES_CSV, MODEL_DIR

RIG_ID = "HYD-01"
UCI_CYCLE_COUNT = 2205
REFERENCE_FILE = MODEL_DIR / "uci-lda-health.json"
logger = logging.getLogger(__name__)

# Keep these experiment grades in step with frontend/src/monitoring.ts.
LABELS = {
    "cooler": ("cooler_pct", {100: "normal", 20: "caution", 3: "risk"}),
    "valve": ("valve_pct", {100: "normal", 90: "observe", 80: "caution", 73: "risk"}),
    "pump": ("pump_leak", {0: "normal", 1: "caution", 2: "risk"}),
    "accumulator": ("accumulator_bar", {130: "normal", 115: "observe", 100: "caution", 90: "risk"}),
}


RUL_NUMBERS = ("rulCycles", "rulLowerCycles", "rulMinutes", "rulLowerMinutes")
RUL_FLAGS = ("rulValidated", "continuedOperationAllowed")
RUL_TEXT = {"rulUnit": ("virtual-minutes",), "rulLimit": ("risk-entry", "functional-failure")}


class ModelFeedUnavailable(Exception):
    pass


def _rul(reading):
    """Optional RUL fields from the ML artifact, copied to the component as the frontend expects."""
    rul = {}
    for key in RUL_NUMBERS:
        value = reading.get(key)
        if value is not None:
            if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
                raise ValueError(f"Invalid {key}")
            rul[key] = value
    for key in RUL_FLAGS:
        value = reading.get(key)
        if value is not None:
            if type(value) is not bool:
                raise ValueError(f"Invalid {key}")
            rul[key] = value
    for key, allowed in RUL_TEXT.items():
        value = reading.get(key)
        if value is not None:
            if value not in allowed:
                raise ValueError(f"Invalid {key}")
            rul[key] = value
    return rul


def _contributions(value):
    scores = value["contributions"]
    numbers = [value["baseline"], value["total"], *(score["value"] for score in scores)]
    if (not 1 <= len(scores) <= 17 or
        any(type(number) not in (int, float) or not math.isfinite(number) for number in numbers) or
        any(not isinstance(score["sensor"], str) or not score["sensor"].strip() for score in scores)):
        raise ValueError("Invalid model contribution data")
    return {key: value[key] for key in ("baseline", "total", "contributions")}


def _reference_rows(file_signature):
    if file_signature is None:
        return None, {}
    try:
        with REFERENCE_FILE.open(encoding="utf-8-sig") as file:
            artifact = json.load(file)
        version = artifact["version"]
        if artifact["rigId"] != RIG_ID or not isinstance(version, str) or not version.strip():
            raise ValueError("Invalid reference artifact identity")
        rows = {}
        for row in artifact["cycles"]:
            cycle = row["sourceCycle"]
            if type(cycle) is not int or not 1 <= cycle <= UCI_CYCLE_COUNT or cycle in rows:
                raise ValueError("Invalid reference source cycle")
            components = {}
            for part, reading in row["components"].items():
                predicted, health = reading["predicted"], reading["health"]
                evidence = reading.get("evidence")
                if (part not in LABELS or predicted not in LABELS[part][1].values()
                    or type(health) not in (int, float) or not 0 <= health <= 1
                    or (evidence is not None and not isinstance(evidence, str))):
                    raise ValueError("Invalid LDA or health result")
                components[part] = {"version": version, "predicted": predicted, "health": health}
                rul = _rul(reading)
                if rul:
                    components[part]["rul"] = rul
                if evidence:
                    components[part]["evidence"] = evidence
                explanation = reading.get("explanation")
                if explanation is not None:
                    lda, hi = explanation["lda"], explanation["health"]
                    if (lda["alternative"] not in LABELS[part][1].values() or lda["alternative"] == predicted
                        or hi["method"] not in ("RF", "Ridge")):
                        raise ValueError("Invalid model explanation metadata")
                    components[part]["explanation"] = {
                        "lda": {**_contributions(lda), "alternative": lda["alternative"]},
                        "health": {**_contributions(hi), "method": hi["method"]},
                    }
            rows[cycle] = components
        if not any(rows.values()):
            raise ValueError("Reference artifact is empty")
        return version, rows
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        logger.warning("Ignoring invalid LDA/health artifact at %s", REFERENCE_FILE, exc_info=True)
        return None, {}


def model_feed_json() -> bytes:
    try:
        stat = REFERENCE_FILE.stat()
    except FileNotFoundError:
        signature = None
    except OSError:
        logger.warning("Could not read LDA/health artifact at %s", REFERENCE_FILE, exc_info=True)
        signature = None
    else:
        signature = (stat.st_mtime_ns, stat.st_size)
    return _model_feed_json(signature)


@lru_cache(maxsize=1)
def _model_feed_json(file_signature) -> bytes:
    reference_version, reference = _reference_rows(file_signature)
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
                    extra = reference.get(source_cycle, {}).get(key)
                    if extra is not None:
                        extra = dict(extra)
                        components[key].update(extra.pop("rul", {}))
                        components[key]["reference"] = extra
                cycles.append({"sourceCycle": source_cycle, "components": components})
        if len(cycles) != UCI_CYCLE_COUNT:
            raise ValueError(f"Expected {UCI_CYCLE_COUNT} UCI cycles, got {len(cycles)}")
    except (OSError, csv.Error, KeyError, TypeError, ValueError) as error:
        raise ModelFeedUnavailable("UCI model feed unavailable") from error

    return json.dumps(
        {
            "rigId": RIG_ID,
            "version": "uci-label-v0",
            **({"referenceVersion": reference_version} if reference_version else {}),
            "scoreDirection": "higher-is-more-anomalous",
            "cycles": cycles,
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
