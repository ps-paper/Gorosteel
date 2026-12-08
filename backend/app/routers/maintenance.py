import json
import logging
from time import time_ns
from typing import Any

from fastapi import APIRouter, HTTPException, Response, status
from pydantic import ValidationError

from app.db import maintenance_connection
from app.services.diagnosis_store import store_run_diagnoses
from app.services.report import maybe_auto_send
from app.schemas.maintenance import MaintenanceNote, NoteInput, RunColumns, RunSummary

router = APIRouter(prefix="/maintenance-runs", tags=["maintenance"])
logger = logging.getLogger(__name__)


def _stored_run(payload: dict[str, Any]) -> tuple[RunColumns, str]:
    try:
        columns = RunColumns.model_validate({**payload, "updatedAt": time_ns() // 1_000_000})
    except ValidationError as error:
        raise HTTPException(
            status_code=422,
            detail=error.errors(include_context=False, include_input=False, include_url=False),
        ) from error
    try:
        return columns, json.dumps(payload, ensure_ascii=False, allow_nan=False)
    except ValueError as error:
        raise HTTPException(status_code=422, detail="Maintenance run must contain valid JSON") from error


def _auto_report(run_id: str, payload: dict[str, Any]) -> None:
    """FR-28 자동 발송(설정 시에만). 리포트 문제로 정비 기록 저장이 실패하면 안 되므로 오류는 로그만 남긴다."""
    try:
        maybe_auto_send(run_id, payload)
    except Exception:
        logger.warning("2주 리포트 자동 발송 준비 실패", exc_info=True)


@router.post("", response_model=RunSummary, status_code=status.HTTP_201_CREATED)
def create_run(payload: dict[str, Any]) -> RunColumns:
    columns, serialized = _stored_run(payload)
    with maintenance_connection() as connection:
        cursor = connection.execute(
            """
            INSERT INTO maintenance_runs (
                id, status, seed, started_at, finished_at, model_version, payload, created_at, updated_at
            ) VALUES (
                :id, :status, :seed, :startedAt, :finishedAt, :modelVersion, :payload, :updatedAt, :updatedAt
            ) ON CONFLICT(id) DO NOTHING
            """,
            {**columns.model_dump(), "payload": serialized},
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=409, detail="Maintenance run already exists")
        store_run_diagnoses(connection, columns.id, payload, columns.updatedAt)
    _auto_report(columns.id, payload)
    return columns


@router.get("", response_model=list[RunSummary])
def list_runs() -> list[RunSummary]:
    with maintenance_connection() as connection:
        rows = connection.execute(
            """
            SELECT id, status, started_at AS startedAt, finished_at AS finishedAt,
                   model_version AS modelVersion, updated_at AS updatedAt
            FROM maintenance_runs ORDER BY updated_at DESC, rowid DESC
            """
        ).fetchall()
    return [RunSummary.model_validate(dict(row)) for row in rows]


@router.get("/{run_id}")
def get_run(run_id: str) -> dict[str, Any]:
    with maintenance_connection() as connection:
        connection.execute("BEGIN")
        row = connection.execute(
            "SELECT payload FROM maintenance_runs WHERE id = ?", (run_id,)
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Maintenance run not found")
        notes = connection.execute(
            """
            SELECT id, run_id AS runId, alert_id AS alertId, result, created_at AS createdAt
            FROM maintenance_notes WHERE run_id = ? ORDER BY id
            """,
            (run_id,),
        ).fetchall()
    return {**json.loads(row["payload"]), "notes": [dict(note) for note in notes]}


@router.put("/{run_id}", response_model=RunSummary)
def update_run(run_id: str, payload: dict[str, Any]) -> RunColumns:
    columns, serialized = _stored_run(payload)
    if columns.id != run_id:
        raise HTTPException(status_code=422, detail="Payload id must match the path id")
    with maintenance_connection() as connection:
        cursor = connection.execute(
            """
            UPDATE maintenance_runs SET status = :status, seed = :seed, started_at = :startedAt,
                finished_at = :finishedAt, model_version = :modelVersion, payload = :payload,
                updated_at = :updatedAt
            WHERE id = :id
            """,
            {**columns.model_dump(), "payload": serialized},
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Maintenance run not found")
        store_run_diagnoses(connection, run_id, payload, columns.updatedAt)
    _auto_report(run_id, payload)
    return columns


@router.delete("/{run_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_run(run_id: str) -> Response:
    with maintenance_connection() as connection:
        connection.execute("DELETE FROM maintenance_runs WHERE id = ?", (run_id,))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{run_id}/notes", response_model=MaintenanceNote, status_code=status.HTTP_201_CREATED)
def add_note(run_id: str, note: NoteInput) -> MaintenanceNote:
    created_at = time_ns() // 1_000_000
    with maintenance_connection() as connection:
        cursor = connection.execute(
            """
            INSERT INTO maintenance_notes (run_id, alert_id, result, created_at)
            SELECT id, ?, ?, ? FROM maintenance_runs WHERE id = ?
            """,
            (note.alertId, note.result, created_at, run_id),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Maintenance run not found")
        note_id = cursor.lastrowid
    return MaintenanceNote(id=note_id, runId=run_id, createdAt=created_at, **note.model_dump())
