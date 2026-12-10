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
