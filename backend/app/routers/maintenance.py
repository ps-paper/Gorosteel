"""정비 실행(가상 운전 1회) 저장·조회·수정·삭제와 정비 메모 API (/api/maintenance-runs).

화면이 보낸 실행 전체(JSON)를 payload로 저장하고, 같은 트랜잭션에서 사이클별 진단 이력(diagnoses)도 펼쳐 저장한다.
저장이 끝나면 2주 리포트 자동 발송 조건을 확인한다(설정한 경우에만).
"""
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
    """검색용 열(id·상태·시각 등)을 검사해 꺼내고, payload는 JSON 문자열로 바꾼다. NaN 같은 비표준 값은 422."""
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
    # 같은 id가 이미 있으면 덮어쓰지 않고 409. 진단 이력 저장까지 한 트랜잭션이라 중간에 실패하면 둘 다 취소된다.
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
    # 최근에 고친 실행부터. payload는 크기가 커서 목록에는 싣지 않는다.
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
    # 실행 본문과 메모를 같은 읽기 트랜잭션(BEGIN)에서 읽어, 그 사이 저장이 끼어도 서로 맞는 값을 돌려준다.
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
    # 가상 운전이 진행될 때마다 화면이 전체 상태를 다시 보낸다. 주소의 id와 본문의 id가 달라야 할 이유가 없으므로 다르면 422.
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
    # 메모·진단 이력은 외래 키(ON DELETE CASCADE)로 함께 지워진다. 리포트 발송 이력은 남긴다. 없는 id여도 204.
    with maintenance_connection() as connection:
        connection.execute("DELETE FROM maintenance_runs WHERE id = ?", (run_id,))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{run_id}/notes", response_model=MaintenanceNote, status_code=status.HTTP_201_CREATED)
def add_note(run_id: str, note: NoteInput) -> MaintenanceNote:
    # 실행이 있을 때만 넣도록 INSERT ... SELECT를 쓴다(없으면 0행 → 404).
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
