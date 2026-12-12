"""FR-01·02~06: 사이클 목록과 한 사이클 진단. 화면 피드(/api/rigs/HYD-01/model-feed)와 같은 계산을 사이클 하나만 돌려준다."""
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query

from app.services.model_feed import UCI_CYCLE_COUNT, ModelFeedUnavailable, diagnose_cycle, list_cycles

router = APIRouter(prefix="/cycles", tags=["cycles"])


@router.get("", summary="진단할 수 있는 사이클 목록 (안정 구간 필터)")
def cycles(stable_only: bool = False, offset: Annotated[int, Query(ge=0)] = 0,
           limit: Annotated[int, Query(ge=1, le=UCI_CYCLE_COUNT)] = 100) -> dict:
    try:
        items = list_cycles(stable_only)
    except ModelFeedUnavailable as error:
        raise HTTPException(status_code=503, detail="UCI 사이클 파일을 읽지 못했습니다") from error
    return {"total": len(items), "offset": offset, "items": items[offset:offset + limit]}


@router.get("/{cycle}/diagnosis", summary="한 사이클의 네 부품 진단 (등급·확률·건강 지수·위험 점수·순위·판단 근거 상위 5)")
def diagnosis(cycle: int) -> dict:
    if not 0 <= cycle < UCI_CYCLE_COUNT:
        raise HTTPException(status_code=404, detail=f"사이클 {cycle}은(는) 없습니다 (0~{UCI_CYCLE_COUNT - 1})")
    try:
        return diagnose_cycle(cycle)
    except ModelFeedUnavailable as error:
        raise HTTPException(status_code=503, detail="모델 결과 파일이 없어 진단할 수 없습니다 (ml/models 확인)") from error
