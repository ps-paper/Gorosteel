"""FR-26~30: 2주 점검 리포트 미리보기·발송·발송 이력."""
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from app.services.report import (MailError, ReportUnavailable, build_report, latest_run, list_reports, mail_settings, render_mail,
                                 send_report)

router = APIRouter(prefix="/reports", tags=["reports"])


class SendInput(BaseModel):
    runId: str | None = None


@router.get("/preview")
def preview(run_id: str | None = None) -> dict:
    """지금 기준 리포트. run_id가 없으면 가장 최근에 저장된 가상 운전을 쓴다."""
    try:
        found, payload = latest_run(run_id)
        report = build_report(found, payload, mail_settings()["public_url"])
        # 화면 미리보기가 실제 메일과 같은 제목을 보여 주도록 함께 보낸다 (FR-30).
        return {**report, "mailSubject": render_mail(report)[0]}
    except ReportUnavailable as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@router.post("/send")
def send(body: SendInput | None = None) -> dict:
    try:
        return send_report(body.runId if body else None)
    except ReportUnavailable as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except MailError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@router.get("")
def history(limit: Annotated[int, Query(ge=1, le=500)] = 50) -> list[dict]:
    return list_reports(limit)
