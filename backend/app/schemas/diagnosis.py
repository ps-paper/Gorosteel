"""초기 설계(12/2 이전)의 사이클 진단 응답 형식. 지금은 어느 API에서도 쓰지 않는다.

현재 진단 응답은 services/model_feed.py의 diagnose_cycle()이 dict로 만든다(4단계 등급, D15).
"""
from typing import Literal

from pydantic import BaseModel

ComponentKey = Literal["cooler", "valve", "pump", "accumulator"]


class ComponentDiagnosis(BaseModel):
    key: ComponentKey
    value: int
    severity: Literal["normal", "caution", "risk"]


class CycleDiagnosis(BaseModel):
    rig_id: str
    cycle: int
    source: Literal["uci_label"]
    components: list[ComponentDiagnosis]
    inspection_priority: list[ComponentKey]
