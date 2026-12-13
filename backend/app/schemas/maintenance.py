"""정비 실행·메모 API의 요청·응답 형식(pydantic).

strict=True: "1" 같은 문자열 숫자를 자동 변환하지 않고 거절한다. 정수 범위는 SQLite INTEGER(64비트)에 맞춘다.
"""
from typing import Annotated

from pydantic import BaseModel, Field

RequiredText = Annotated[str, Field(strict=True, min_length=1)]
SQLiteInt = Annotated[int, Field(strict=True, ge=-(2**63), le=2**63 - 1)]
Timestamp = Annotated[int, Field(strict=True, ge=0, le=2**63 - 1)]


# 정비 실행 목록에 쓰는 요약. 전체 화면 상태(payload)는 상세 조회 때만 보낸다.
class RunSummary(BaseModel):
    id: RequiredText
    status: RequiredText
    startedAt: Timestamp
    finishedAt: Timestamp | None = None
    modelVersion: Annotated[str, Field(strict=True)] | None = None
    updatedAt: Timestamp


class RunColumns(RunSummary):
    seed: SQLiteInt


class NoteInput(BaseModel):
    alertId: RequiredText
    result: RequiredText


class MaintenanceNote(NoteInput):
    id: int
    runId: str
    createdAt: Timestamp
