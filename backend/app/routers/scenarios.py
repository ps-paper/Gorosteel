"""FR-23 열화 시나리오 목록, FR-21·24·25 시나리오별 RUL."""
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query

from app.services.scenarios import (
    ScenarioNotFound, ScenariosUnavailable, StepOutOfRange, list_scenarios, scenario_rul,
)

router = APIRouter(prefix="/scenarios", tags=["scenarios"])


@router.get("")
def get_scenarios(component: Literal["valve", "pump", "accumulator"] | None = None) -> list[dict]:
    # 열화 시나리오(정상에서 고장 직전까지 이어지는 사이클 구간) 목록. 냉각기는 궤적이 1개뿐이라 제외.
    try:
        return list_scenarios(component)
    except ScenariosUnavailable as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


@router.get("/{scenario_id}/rul")
def get_scenario_rul(scenario_id: str, step: Annotated[int, Query(description="시나리오 시작부터 지난 사이클 수 (0부터)")]) -> dict:
    # 시나리오의 step번째 사이클에서 본 남은 수명(RUL). 범위를 벗어나면 422, 시나리오가 없으면 404.
    try:
        return scenario_rul(scenario_id, step)
    except ScenarioNotFound as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except StepOutOfRange as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except ScenariosUnavailable as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
