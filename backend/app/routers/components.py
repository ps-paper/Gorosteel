"""4대 부품 정보 API (FR-14): 이름, 단위, 등급 정의, 등급별 상태 단계.

상태 예측·점검 순위는 배치 예측 결과를 담은 모델 피드(/api/rigs/HYD-01/model-feed)가 제공한다 (WBS 4.2.4, 12/8 확정).
"""
from fastapi import APIRouter

from app.schemas.component import Component, Grade
from app.services.model_feed import LABELS

STATE_TEXT = {"normal": "정상", "observe": "관찰", "caution": "주의", "risk": "위험"}


def _grade(part: str, value: int, meaning: str) -> Grade:
    state = LABELS[part][1][value]  # 화면·모델 피드와 같은 등급 → 상태 단계 표
    return Grade(value=value, meaning=meaning, state=state, stateText=STATE_TEXT[state])

router = APIRouter(tags=["components"])

# UCI 데이터셋 profile.txt 기준 (data/raw/description.txt)
COMPONENTS = [
    Component(key="cooler", name="냉각기", label_column="cooler_pct", unit="%", grades=[
        _grade("cooler", 100, "정상 효율"), _grade("cooler", 20, "효율 저하"),
        _grade("cooler", 3, "고장 직전")]),
    Component(key="valve", name="밸브", label_column="valve_pct", unit="%", grades=[
        _grade("valve", 100, "정상 응답"), _grade("valve", 90, "약간 지연"),
        _grade("valve", 80, "심한 지연"), _grade("valve", 73, "고장 직전")]),
    Component(key="pump", name="펌프", label_column="pump_leak", unit="등급", grades=[
        _grade("pump", 0, "누유 없음"), _grade("pump", 1, "약한 누유"),
        _grade("pump", 2, "심한 누유")]),
    Component(key="accumulator", name="축압기", label_column="accumulator_bar", unit="bar", grades=[
        _grade("accumulator", 130, "정상 압력"), _grade("accumulator", 115, "약간 저하"),
        _grade("accumulator", 100, "심한 저하"), _grade("accumulator", 90, "고장 직전")]),
]


@router.get("/components", response_model=list[Component])
def list_components():
    return COMPONENTS
