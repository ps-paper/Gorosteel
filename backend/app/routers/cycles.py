"""사이클별 진단 조회 API. 프런트 연동에 사용할 예시를 제공한다."""
from typing import Annotated

from fastapi import APIRouter, HTTPException, Path

from app.schemas.diagnosis import ComponentDiagnosis, CycleDiagnosis

router = APIRouter(prefix="/cycles", tags=["cycles"])

# 화면의 1500번은 전처리된 UCI CSV의 cycle=1499에 해당한다.
SAMPLE_DIAGNOSIS = CycleDiagnosis(
    rig_id="HYD-01",
    cycle=1500,
    source="uci_label",
    components=[
        ComponentDiagnosis(key="cooler", value=100, severity="normal"),
        ComponentDiagnosis(key="valve", value=100, severity="normal"),
        ComponentDiagnosis(key="pump", value=0, severity="normal"),
        ComponentDiagnosis(key="accumulator", value=90, severity="risk"),
    ],
    inspection_priority=["accumulator"],
)


@router.get(
    "/{cycle}/diagnosis",
    response_model=CycleDiagnosis,
    summary="1500번 사이클 진단 예시 조회",
    responses={404: {"description": "해당 사이클의 진단 기록 없음"}},
)
def get_diagnosis(cycle: Annotated[int, Path(ge=1)]) -> CycleDiagnosis:
    if cycle != SAMPLE_DIAGNOSIS.cycle:
        raise HTTPException(status_code=404, detail="Cycle not found")

    return SAMPLE_DIAGNOSIS
