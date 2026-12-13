"""FR-21·23·24·25: 열화 시나리오 목록과 시나리오별 RUL (/api/scenarios).

시나리오 = P-F 곡선 파일(ml/models/pf-curves.json)의 궤적 하나. 파일은 ml/experiments/round2/rul/export_rul.py가
만든다(DR-08). 펌프·밸브는 시간 역순으로 자른 의사 궤적, 축압기는 실제 시간 순서다. 냉각기는 궤적이 1개뿐이라
검증할 수 없어 파일에 없다(FR-24 "검증 불가").

RUL 계산은 파일을 만든 SOA 스크립트(soa/04_rul_pf.py)와 같다.
- 건강 지수 = 궤적 단위로 빼고 학습한 회귀 예측의 5사이클 이동 중앙값(파일의 healthPred, 이미 이동 중앙값임)
- P 탐지 = 이동 중앙값이 P 경계 아래로 5사이클 연속인 첫 시점 (그 시점까지의 값만 쓰므로 step마다 다시 계산해도 같다)
- RUL(t) = 다른 궤적의 평균 P-F 간격 − (t − P 탐지 시점), 0 미만은 0
step t는 시나리오 시작부터 지난 사이클 수(0부터, 파일의 P·F·detected와 같은 기준)다. 1 Cycle = 가상 1일(D13).
"""
import json
from functools import lru_cache

from app.config import INSPECTION_INTERVAL_CYCLES, PF_CURVES_FILE

WINDOW = 5
NAMES = {"pump": "펌프", "valve": "밸브", "accumulator": "축압기"}
ACCUMULATOR_NOT_VALIDATED = "축압기 RUL은 검증 기준 미달(궤적 3개, 오경보 있음) · 곡선은 참고용, 잔여 수명 숫자는 제공하지 않음 (FR-24)"


# 아래 예외 3개는 라우터에서 각각 503(파일 없음·형식 오류), 404(시나리오 없음), 422(step 범위 밖)로 바뀐다.
class ScenariosUnavailable(Exception):
    pass


class ScenarioNotFound(Exception):
    pass


class StepOutOfRange(Exception):
    pass


def _signature():
    """P-F 곡선 파일의 (수정 시각, 크기). 파일이 바뀌면 _load 캐시가 새로 읽는다."""
    try:
        stat = PF_CURVES_FILE.stat()
    except OSError:
        return None
    return (stat.st_mtime_ns, stat.st_size)


@lru_cache(maxsize=1)
def _load(signature):
    """파일을 읽어 {시나리오 id: (부품, 곡선 정보, 궤적)}을 만든다. id는 'pump-3'처럼 부품-궤적 번호."""
    if signature is None:
        raise ScenariosUnavailable("P-F 곡선 파일이 없어 시나리오를 제공할 수 없습니다")
    try:
        with PF_CURVES_FILE.open(encoding="utf-8") as file:
            components = json.load(file)["components"]
        scenarios = {}
        for part, curve in components.items():
            if part not in NAMES:
                continue
            for trajectory in curve["trajectories"]:
                cycles = trajectory["sourceCycles"]
                if not cycles or len(trajectory["healthPred"]) != len(cycles) or len(trajectory["healthTrue"]) != len(cycles):
                    raise ValueError("trajectory lengths differ")
                scenarios[f"{part}-{trajectory['trajectory']}"] = (part, curve, trajectory)
        if not scenarios:
            raise ValueError("no trajectories")
        return scenarios
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise ScenariosUnavailable("P-F 곡선 파일 형식이 올바르지 않습니다") from error


def _scenarios():
    return _load(_signature())


def _summary(scenario_id, part, curve, trajectory):
    """시나리오 목록 한 줄. 펌프·밸브는 실험 등급을 시간 역순으로 이어 붙인 의사 궤적임을 표시한다."""
    cycles = trajectory["sourceCycles"]
    reverse = bool(curve.get("pseudoTrajectory"))
    return {
        "id": scenario_id, "component": part, "name": NAMES[part], "trajectory": trajectory["trajectory"],
        "length": len(cycles), "sourceCycleStart": cycles[0], "sourceCycleEnd": cycles[-1],
        "timeDirection": "reverse" if reverse else "forward",
        "pseudoTrajectory": reverse,
        "label": "의사 궤적 (시간 역순)" if reverse else "실제 시간 순서",
        "validated": bool(curve.get("validated")),
    }


def list_scenarios(component: str | None = None) -> list[dict]:
    return [_summary(key, *value) for key, value in _scenarios().items() if component in (None, value[0])]


def detection_step(health: list[float], threshold: float, until: int) -> int | None:
    """P 탐지: 이동 중앙값이 P 경계 아래로 WINDOW사이클 연속인 첫 시점 (until까지만 본다)."""
    for t in range(WINDOW - 1, until + 1):
        if all(value < threshold for value in health[t - WINDOW + 1:t + 1]):
            return t
    return None


def scenario_rul(scenario_id: str, step: int) -> dict:
    """step일째의 남은 수명과 그때까지의 건강 지수 곡선. 계산식은 모듈 설명 참고.

    점검 간격 제안 = P-F ÷ 2. 이 값이 정기점검 주기(14일)보다 짧으면 '주기 단축 권장'.
    """
    scenarios = _scenarios()
    if scenario_id not in scenarios:
        raise ScenarioNotFound(f"시나리오 {scenario_id}을(를) 찾을 수 없습니다")
    part, curve, trajectory = scenarios[scenario_id]
    length = len(trajectory["sourceCycles"])
    if not 0 <= step < length:
        raise StepOutOfRange(f"step은 0 이상 {length - 1} 이하여야 합니다 (시나리오 길이 {length}사이클)")
    health = trajectory["healthPred"]
    threshold, failure = curve["pThreshold"], curve["fThreshold"]
    pf = float(trajectory.get("pfMeanOthers", curve["pfMean"]))
    detected = detection_step(health, threshold, step)
    validated = bool(curve.get("validated"))
    hold = None if validated else ACCUMULATOR_NOT_VALIDATED
    if detected is None:
        rul, text = None, f"P-F 간격({pf:g}일) 이상 남음 · P 탐지 전"
    else:
        rul = round(max(0.0, pf - (step - detected)), 1)
        text = f"{rul:g}일 (P 탐지 {detected}일째 + 평균 P-F {pf:g}일 기준)"
    if hold:
        rul, text = None, hold
    interval = pf / 2
    return {
        **_summary(scenario_id, part, curve, trajectory),
        "step": step, "sourceCycle": trajectory["sourceCycles"][step],
        "health": [round(value, 3) for value in health[:step + 1]],
        "healthTrue": [round(value, 3) for value in trajectory["healthTrue"][:step + 1]],
        "pThreshold": threshold, "fThreshold": failure, "pfMeanCycles": pf,
        "detected": detected is not None, "detectedStep": detected,
        "rulCycles": rul, "rulText": text, "rulUnit": "virtual-days",
        "inspectionIntervalCycles": round(interval, 1),
        "inspectionIntervalText": f"점검 간격 제안: P-F 간격 ÷ 2 = {interval:g}일",
        "shortenInspection": interval < INSPECTION_INTERVAL_CYCLES,
        "holdReason": hold,
        "note": "UCI 실험 장치 데이터 기반, 실제 설비 검증 전 · 1 Cycle = 하루 1회 측정을 가정한 가상 일수 (D13)",
    }
