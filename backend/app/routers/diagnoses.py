"""FR-08: 저장된 진단 이력 조회. 기간(진단 시각)·사이클 범위·부품·정비 실행으로 거르고 최신순으로 준다."""
import json
from typing import Annotated, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel

from app.db import maintenance_connection

router = APIRouter(prefix="/diagnoses", tags=["diagnoses"])
Component = Literal["cooler", "valve", "pump", "accumulator"]


class DiagnosisRecord(BaseModel):
    runId: str
    cycle: int
    component: Component
    sourceCycle: int
    modelVersion: str | None = None
    predicted: str | None = None
    label: int | None = None
    probabilities: dict[str, float] | None = None
    health: float | None = None
    riskScore: float | None = None
    rank: int | None = None
    rulCycles: float | None = None
    rulLowerCycles: float | None = None
    held: bool
    recordedAt: int


@router.get("", response_model=list[DiagnosisRecord])
def list_diagnoses(
    component: Component | None = None,
    run_id: str | None = None,
    since: Annotated[int | None, Query(ge=0, description="진단 시각 하한 (epoch ms)")] = None,
    until: Annotated[int | None, Query(ge=0, description="진단 시각 상한 (epoch ms)")] = None,
    from_cycle: Annotated[int | None, Query(ge=1)] = None,
    to_cycle: Annotated[int | None, Query(ge=1)] = None,
    limit: Annotated[int, Query(ge=1, le=5000)] = 500,
) -> list[DiagnosisRecord]:
    clauses, values = [], []
    for column, operator, value in (
        ("component", "=", component), ("run_id", "=", run_id), ("recorded_at", ">=", since),
        ("recorded_at", "<=", until), ("cycle", ">=", from_cycle), ("cycle", "<=", to_cycle),
    ):
        if value is not None:
            clauses.append(f"{column} {operator} ?")
            values.append(value)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with maintenance_connection() as connection:
        rows = connection.execute(
            f"""
            SELECT run_id, cycle, component, source_cycle, model_version, predicted, label, probabilities_json,
                   health, risk_score, rank, rul_cycles, rul_lower_cycles, held, recorded_at
            FROM diagnoses {where}
            ORDER BY recorded_at DESC, cycle DESC, component LIMIT ?
            """,
            (*values, limit),
        ).fetchall()
    return [DiagnosisRecord(
        runId=row["run_id"], cycle=row["cycle"], component=row["component"], sourceCycle=row["source_cycle"],
        modelVersion=row["model_version"], predicted=row["predicted"], label=row["label"],
        probabilities=json.loads(row["probabilities_json"]) if row["probabilities_json"] else None,
        health=row["health"], riskScore=row["risk_score"], rank=row["rank"], rulCycles=row["rul_cycles"],
        rulLowerCycles=row["rul_lower_cycles"], held=bool(row["held"]), recordedAt=row["recorded_at"],
    ) for row in rows]
