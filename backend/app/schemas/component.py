"""부품 정보 API(/api/components)의 응답 형식."""
from pydantic import BaseModel


class Grade(BaseModel):
    value: float
    meaning: str
    state: str  # 상태 단계 (D15): normal · observe · caution · risk
    stateText: str


class Component(BaseModel):
    key: str
    name: str
    label_column: str
    unit: str
    grades: list[Grade]  # 정상 → 고장 직전 순서
