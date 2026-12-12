"""FR-26~30: 2주 점검 리포트 미리보기·발송·발송 이력."""
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from app.services.report import (MailError, ReportUnavailable, attach_spares, build_report, find_run, list_reports, mail_settings,
                                 render_mail, send_report)

router = APIRouter(prefix="/reports", tags=["reports"])


class SpareDecisionInput(BaseModel):
    """화면(spare-summary.ts)이 계산한 예비품 한 건의 판단과 문장."""
    name: str = Field(max_length=80)
    partNo: str = Field("", max_length=40)
    decision: Literal["order", "review", "reserve"]
    action: str = Field(max_length=80)
    detail: str = Field(max_length=300)


class ReportInput(BaseModel):
    """run을 보내면 그 기록(화면이 보고 있는 운전)으로, 없으면 runId 또는 가장 최근 저장 기록으로 만든다.
    spares를 보내면 메일에 예비품 발주 판단 단락을 넣는다."""
    runId: str | None = None
    run: dict[str, Any] | None = None
    spares: list[SpareDecisionInput] | None = Field(None, max_length=20)

    def spare_dicts(self) -> list[dict] | None:
        return None if self.spares is None else [item.model_dump() for item in self.spares]


def _preview(run_id: str | None, run: dict[str, Any] | None, spares: list[dict] | None = None) -> dict:
    try:
        found, payload = find_run(run_id, run)
        report = attach_spares(build_report(found, payload, mail_settings()["public_url"]), spares)
        # 화면 미리보기가 실제 메일과 같은 제목을 보여 주도록 함께 보낸다 (FR-30).
        return {**report, "mailSubject": render_mail(report)[0]}
    except ReportUnavailable as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@router.get("/preview")
def preview(run_id: str | None = None) -> dict:
    """저장된 기록 기준 리포트. run_id가 없으면 가장 최근에 저장된 가상 운전을 쓴다."""
    return _preview(run_id, None)


@router.post("/preview")
def preview_run(body: ReportInput) -> dict:
    """화면이 보낸 운전 기록 기준 리포트 (서버 저장이 늦거나 멈춰도 화면과 같은 내용)."""
    return _preview(body.runId, body.run, body.spare_dicts())


@router.post("/send")
def send(body: ReportInput | None = None) -> dict:
    try:
        return send_report(body.runId if body else None, run=body.run if body else None,
                           spares=body.spare_dicts() if body else None)
    except ReportUnavailable as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except MailError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@router.get("")
def history(limit: Annotated[int, Query(ge=1, le=500)] = 50) -> list[dict]:
    return list_reports(limit)
