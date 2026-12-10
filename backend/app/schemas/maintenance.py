from typing import Annotated

from pydantic import BaseModel, Field

RequiredText = Annotated[str, Field(strict=True, min_length=1)]
SQLiteInt = Annotated[int, Field(strict=True, ge=-(2**63), le=2**63 - 1)]
Timestamp = Annotated[int, Field(strict=True, ge=0, le=2**63 - 1)]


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
