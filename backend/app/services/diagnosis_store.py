"""FR-07: 정비 실행 payload의 사이클별 진단 결과를 diagnoses 테이블에 저장한다.

프론트는 가상 운전을 진행하며 실행 전체(JSON)를 /api/maintenance-runs로 저장한다. 그 안의 observations
(사이클 번호, 원본 사이클, 부품별 모델 결과)를 한 행 = 한 사이클 × 한 부품으로 펼쳐 저장한다.
이미 저장한 사이클은 원본 사이클이 같으면 그대로 두고(진단 시각 유지), 되감기 등으로 바뀌었으면 갱신한다.
"""
import json
import math
import sqlite3
from typing import Any

COMPONENTS = ("cooler", "valve", "pump", "accumulator")
SEVERITIES = {"normal", "observe", "caution", "risk"}


def _number(value):
    """유한한 숫자만 통과, NaN·문자열·None은 None(DB에 NULL)."""
    return float(value) if type(value) in (int, float) and math.isfinite(value) else None


def _rows(run_id: str, payload: dict[str, Any], recorded_at: int):
    """payload의 observations를 (사이클 × 부품) 행으로 펼친다. 형식이 틀린 관측은 건너뛴다.

    source는 0부터 세는 UCI 사이클 번호라 DB에는 +1 해서 1~2205로 저장한다(화면·모델 피드와 같은 번호).
    """
    model_version = payload.get("modelVersion") if isinstance(payload.get("modelVersion"), str) else None
    observations = payload.get("observations")
    if not isinstance(observations, list):
        return
    for observation in observations:
        if not isinstance(observation, dict):
            continue
        cycle, source = observation.get("cycle"), observation.get("source")
        models = observation.get("models")
        if type(cycle) is not int or cycle < 1 or type(source) is not int or not isinstance(models, dict):
            continue
        for component in COMPONENTS:
            reading = models.get(component)
            if not isinstance(reading, dict):
                continue
            predicted = reading.get("predicted") if reading.get("predicted") in SEVERITIES else None
            probabilities = reading.get("probabilities")
            rank = reading.get("rank")
            yield {
                "run_id": run_id, "cycle": cycle, "component": component, "source_cycle": source + 1,
                "model_version": model_version, "predicted": predicted,
                "label": reading.get("label") if type(reading.get("label")) is int else None,
                "probabilities_json": json.dumps(probabilities, separators=(",", ":"))
                if isinstance(probabilities, dict) else None,
                "health": _number(reading.get("health")), "risk_score": _number(reading.get("riskScore")),
                "rank": rank if type(rank) is int else None,
                "rul_cycles": _number(reading.get("rulCycles")),
                "rul_lower_cycles": _number(reading.get("rulLowerCycles")),
                "held": int(reading.get("held") is True), "recorded_at": recorded_at,
            }


def store_run_diagnoses(connection: sqlite3.Connection, run_id: str, payload: dict[str, Any], recorded_at: int) -> int:
    """진단 이력 저장. 되감기로 마지막 날이 줄었으면 그 뒤 기록은 지운다. 저장한 행 수를 돌려준다."""
    rows = list(_rows(run_id, payload, recorded_at))
    last_cycle = max((row["cycle"] for row in rows), default=0)
    connection.execute("DELETE FROM diagnoses WHERE run_id = ? AND cycle > ?", (run_id, last_cycle))
    connection.executemany(
        """
        INSERT INTO diagnoses (
            run_id, cycle, component, source_cycle, model_version, predicted, label, probabilities_json,
            health, risk_score, rank, rul_cycles, rul_lower_cycles, held, recorded_at
        ) VALUES (
            :run_id, :cycle, :component, :source_cycle, :model_version, :predicted, :label, :probabilities_json,
            :health, :risk_score, :rank, :rul_cycles, :rul_lower_cycles, :held, :recorded_at
        ) ON CONFLICT(run_id, cycle, component) DO UPDATE SET
            source_cycle = excluded.source_cycle, model_version = excluded.model_version,
            predicted = excluded.predicted, label = excluded.label,
            probabilities_json = excluded.probabilities_json, health = excluded.health,
            risk_score = excluded.risk_score, rank = excluded.rank, rul_cycles = excluded.rul_cycles,
            rul_lower_cycles = excluded.rul_lower_cycles, held = excluded.held,
            recorded_at = excluded.recorded_at
        WHERE diagnoses.source_cycle != excluded.source_cycle
           OR diagnoses.model_version IS NOT excluded.model_version
           OR diagnoses.predicted IS NOT excluded.predicted
           OR diagnoses.label IS NOT excluded.label
           OR diagnoses.probabilities_json IS NOT excluded.probabilities_json
           OR diagnoses.health IS NOT excluded.health
           OR diagnoses.risk_score IS NOT excluded.risk_score
           OR diagnoses.rank IS NOT excluded.rank
           OR diagnoses.rul_cycles IS NOT excluded.rul_cycles
           OR diagnoses.rul_lower_cycles IS NOT excluded.rul_lower_cycles
           OR diagnoses.held IS NOT excluded.held
        """,
        rows,
    )
    return len(rows)
