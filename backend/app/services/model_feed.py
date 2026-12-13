"""화면용 모델 피드 (/api/rigs/HYD-01/model-feed).

결정 D11 (12/7): 화면의 정상·관찰·주의·위험 판정은 **모델 결과**로 한다.
- 모델 결과는 ml/models/uci-lda-health.json 이다. 각 사이클을 그 사이클이 속한 시간 블록을 학습에서 뺀
  모델로 예측한 값(블록 5-fold)이라, 같은 UCI 사이클을 재생해도 이미 본 문제를 푸는 착시가 없다.
- UCI 실험 라벨은 비교용으로 label·labelSeverity에 함께 싣는다.
- 결정 D12: 냉각기가 위험(3%)으로 예측된 사이클에서는 축압기 판정을 보류한다(held). 축압기는 목표 미달이라
  lowConfidence(신뢰도 낮음·참고)로 표시한다.
- FR-02 등급별 확률, FR-04 위험 점수·순위, FR-05 점검 권고를 사이클마다 계산해 싣는다.
  순위는 긴급도 먼저, 같은 긴급도 안에서 판정 보류(D12)는 맨 뒤, 나머지는 위험 점수 순이다.
결과 파일이 없거나 형식이 틀리면 예전처럼 UCI 라벨만으로 피드를 만든다(version uci-label-v0).
"""
import csv
import gzip
import json
import logging
import math
from functools import lru_cache

from app.config import (
    COMPONENT_IMPORTANCE,
    CYCLES_CSV,
    INSPECTION_RISK_PROBABILITY,
    MODEL_DIR,
    RISK_WEIGHTS,
)

RIG_ID = "HYD-01"
UCI_CYCLE_COUNT = 2205
REFERENCE_FILE = MODEL_DIR / "uci-lda-health.json"
logger = logging.getLogger(__name__)

# Keep these experiment grades in step with frontend/src/monitoring.ts and ml/experiments/soa/export_lda_health.py.
# 아래 등급 → 상태 표는 frontend/src/monitoring.ts, ml/experiments/soa/export_lda_health.py와 항상 같아야 한다.
# (부품: (CSV 열 이름, {실험 등급 값: 상태 단계}))
LABELS = {
    "cooler": ("cooler_pct", {100: "normal", 20: "caution", 3: "risk"}),
    "valve": ("valve_pct", {100: "normal", 90: "observe", 80: "caution", 73: "risk"}),
    "pump": ("pump_leak", {0: "normal", 1: "caution", 2: "risk"}),
    "accumulator": ("accumulator_bar", {130: "normal", 115: "observe", 100: "caution", 90: "risk"}),
}
LOW_CONFIDENCE = {"accumulator"}
# 긴급도: 숫자가 작을수록 먼저 점검. 점검 순위 정렬의 첫 번째 기준이다.
URGENCY = {"risk": 0, "caution": 1, "observe": 2, "normal": 3}
HOLD_REASON = "냉각기 위험(3%) 예측 사이클 · 축압기 판정 보류, 냉각기 먼저 점검 (D12)"

# 결과 파일에서 화면으로 그대로 옮기는 남은 수명(RUL) 필드와 허용 값. 형식이 틀리면 결과 파일 전체를 거절한다.
RUL_NUMBERS = ("rulCycles", "rulLowerCycles", "rulMinutes", "rulLowerMinutes", "rulPfCycles", "rulDetectDelayCycles")
RUL_FLAGS = ("rulValidated", "continuedOperationAllowed")
RUL_TEXT = {"rulUnit": ("virtual-minutes",), "rulLimit": ("risk-entry", "functional-failure")}


class ModelFeedUnavailable(Exception):
    pass


def _finite(value) -> bool:
    """NaN·무한대가 아닌 진짜 숫자인가 (bool은 제외: type 비교)."""
    return type(value) in (int, float) and math.isfinite(value)


def _rul(reading):
    """Optional RUL fields from the ML artifact, copied to the component as the frontend expects."""
    rul = {}
    for key in RUL_NUMBERS:
        value = reading.get(key)
        if value is not None:
            if not _finite(value) or value < 0:
                raise ValueError(f"Invalid {key}")
            rul[key] = value
    for key in RUL_FLAGS:
        value = reading.get(key)
        if value is not None:
            if type(value) is not bool:
                raise ValueError(f"Invalid {key}")
            rul[key] = value
    for key, allowed in RUL_TEXT.items():
        value = reading.get(key)
        if value is not None:
            if value not in allowed:
                raise ValueError(f"Invalid {key}")
            rul[key] = value
    return rul


def _contributions(value):
    """LDA·건강 지수 설명(센서별 기여도) 검사: 센서 1~17개, 모든 값이 유한한 숫자, 센서 이름이 비어 있지 않음."""
    scores = value["contributions"]
    numbers = [value["baseline"], value["total"], *(score["value"] for score in scores)]
    if (not 1 <= len(scores) <= 17 or
        any(not _finite(number) for number in numbers) or
        any(not isinstance(score["sensor"], str) or not score["sensor"].strip() for score in scores)):
        raise ValueError("Invalid model contribution data")
    return {key: value[key] for key in ("baseline", "total", "contributions")}


def _probabilities(part, value):
    """등급별 확률 검사: 그 부품의 등급을 빠짐없이 갖고, 0~1 사이이며 합이 1(오차 0.001)이어야 한다."""
    if value is None:
        return None
    grades = set(LABELS[part][1].values())
    if (not isinstance(value, dict) or set(value) != grades or
            any(not _finite(p) or not 0 <= p <= 1 for p in value.values()) or abs(sum(value.values()) - 1) > 1e-3):
        raise ValueError("Invalid grade probabilities")
    return {grade: float(p) for grade, p in value.items()}


def _reference_rows(file_signature):
    """모델 결과 파일을 읽어 {사이클: {부품: 판정}}으로 만든다.

    2,205 사이클 × 4 부품이 모두 있고 값이 유효할 때만 쓴다. 하나라도 틀리면 경고를 남기고
    (None, {})를 돌려줘 화면이 실험 라벨 판정으로 내려가게 한다(잘못된 판정을 보여 주는 것보다 안전).
    """
    if file_signature is None:
        return None, {}
    try:
        with REFERENCE_FILE.open(encoding="utf-8-sig") as file:
            artifact = json.load(file)
        version = artifact["version"]
        if artifact["rigId"] != RIG_ID or not isinstance(version, str) or not version.strip():
            raise ValueError("Invalid reference artifact identity")
        rows = {}
        for row in artifact["cycles"]:
            cycle = row["sourceCycle"]
            if type(cycle) is not int or not 1 <= cycle <= UCI_CYCLE_COUNT or cycle in rows:
                raise ValueError("Invalid reference source cycle")
            components = {}
            for part, reading in row["components"].items():
                predicted, health = reading["predicted"], reading["health"]
                evidence = reading.get("evidence")
                if (part not in LABELS or predicted not in LABELS[part][1].values()
                    or not _finite(health) or not 0 <= health <= 1
                    or (evidence is not None and not isinstance(evidence, str))):
                    raise ValueError("Invalid LDA or health result")
                components[part] = {"version": version, "predicted": predicted, "health": health}
                probabilities = _probabilities(part, reading.get("probabilities"))
                if probabilities:
                    components[part]["probabilities"] = probabilities
                rul = _rul(reading)
                if rul:
                    components[part]["rul"] = rul
                if evidence:
                    components[part]["evidence"] = evidence
                explanation = reading.get("explanation")
                if explanation is not None:
                    lda, hi = explanation["lda"], explanation["health"]
                    if (lda["alternative"] not in LABELS[part][1].values() or lda["alternative"] == predicted
                        or hi["method"] not in ("RF", "Ridge")):
                        raise ValueError("Invalid model explanation metadata")
                    components[part]["explanation"] = {
                        "lda": {**_contributions(lda), "alternative": lda["alternative"]},
                        "health": {**_contributions(hi), "method": hi["method"]},
                    }
            rows[cycle] = components
        if len(rows) != UCI_CYCLE_COUNT or any(set(parts) != set(LABELS) for parts in rows.values()):
            raise ValueError("Reference artifact must cover every cycle and component")
        return version, rows
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        logger.warning("Ignoring invalid LDA/health artifact at %s", REFERENCE_FILE, exc_info=True)
        return None, {}


def risk_score(part: str, health: float, risk_probability: float) -> float:
    """FR-04: 부품 중요도 × (0.6 × (1 − 건강 지수) + 0.4 × P(위험 등급))."""
    return COMPONENT_IMPORTANCE[part] * (
        RISK_WEIGHTS["health"] * (1 - health) + RISK_WEIGHTS["risk_probability"] * risk_probability
    )


def judge_cycle(labels: dict[str, int], models: dict[str, dict]) -> dict[str, dict]:
    """한 사이클의 네 부품 판정. models가 비어 있으면 라벨만으로 판정한다."""
    components = {}
    for part, (column, severities) in LABELS.items():
        label = labels[part]
        component = {"label": label, "labelSeverity": severities[label]}
        model = models.get(part)
        if model is None:
            component.update(predicted=severities[label], evidence=f"UCI 실험 라벨 {column}={label}")
            components[part] = component
            continue
        model = dict(model)
        rul = model.pop("rul", {})
        component.update(predicted=model["predicted"], health=model["health"], **rul)
        component["evidence"] = model.get("evidence") or f"모델 판정 {model['predicted']}"
        probabilities = model.get("probabilities")
        if probabilities:
            component["probabilities"] = probabilities
        if part in LOW_CONFIDENCE:
            component["lowConfidence"] = True
        component["reference"] = model
        components[part] = component

    # D12: 냉각기가 위험이면 유온이 바뀌어 축압기 신호를 믿기 어렵다. 축압기 판정을 '관찰·보류'로 바꾸고 남은 수명은 지운다.
    if models and components["cooler"]["predicted"] == "risk":
        accumulator = components["accumulator"]
        accumulator.update(predicted="observe", held=True, evidence=HOLD_REASON)
        for key in ("rulCycles", "rulLowerCycles", "rulMinutes", "rulLowerMinutes"):
            accumulator.pop(key, None)

    if models:
        for part, component in components.items():
            probabilities = component.get("probabilities")
            risk_probability = probabilities["risk"] if probabilities else float(component["predicted"] == "risk")
            component["riskProbability"] = round(risk_probability, 4)
            component["riskScore"] = 0.0 if component.get("held") else round(
                risk_score(part, component["health"], risk_probability), 4)
        # PM 결정(12/7): 정비 순위는 긴급도(위험 > 주의 > 관찰 > 정상) 먼저, 같은 긴급도 안에서 위험 점수 순.
        # 판정 보류(D12)는 판정이 없는 상태라 긴급도를 정상과 같게 두고(위험 점수 0), 같은 긴급도 안에서도 항상 맨 뒤에 둔다.
        ranked = sorted(components, key=lambda part: (
            URGENCY["normal" if components[part].get("held") else components[part]["predicted"]],
            bool(components[part].get("held")), -components[part]["riskScore"], part))
        for rank, part in enumerate(ranked, start=1):
            component = components[part]
            component["rank"] = rank
            component["inspectionRecommended"] = not component.get("held") and (
                component["predicted"] == "risk" or component["riskProbability"] >= INSPECTION_RISK_PROBABILITY)
    return components


# 파일 서명(수정 시각, 크기) → 결과 버전. /api/health가 현재 버전을 보여 줄 때 쓴다.
_versions: dict = {}


def _signature():
    """결과 파일의 (수정 시각, 크기). 아래 lru_cache들의 키로 써서, 파일이 바뀌면 자동으로 다시 읽는다."""
    try:
        stat = REFERENCE_FILE.stat()
    except FileNotFoundError:
        return None
    except OSError:
        logger.warning("Could not read LDA/health artifact at %s", REFERENCE_FILE, exc_info=True)
        return None
    return (stat.st_mtime_ns, stat.st_size)


@lru_cache(maxsize=1)
def _cached_reference(file_signature):
    return _reference_rows(file_signature)


# 메일·화면에 센서 코드(TS4 등)만 쓰면 정비원이 알아보기 어려워 한글 이름을 앞에 붙인다 (12/13).
# 대시보드 센서 이름(frontend/src/monitoring.ts)과 같게 두고, 나머지는 측정량 + 번호. 프론트 component-detail.ts와 같은 표.
SENSOR_NAMES = {
    "PS1": "시스템 압력", "PS2": "라인 압력", "PS3": "압력 3", "PS4": "압력 4", "PS5": "압력 5", "PS6": "압력 6",
    "EPS1": "모터 전력", "FS1": "유량", "FS2": "유량 2",
    "TS1": "오일 온도", "TS2": "온도 2", "TS3": "온도 3", "TS4": "온도 4",
    "VS1": "진동", "CE": "냉각 효율", "CP": "냉각 동력", "SE": "효율 계수",
}


def sensor_label(sensor: str) -> str:
    """'TS4' → '온도 4 (TS4)'. 'PS1_std'처럼 통계 접미사가 붙어도 앞 센서 이름을 쓴다."""
    if sensor == "other":
        return "기타 센서"
    name = SENSOR_NAMES.get(sensor.split("_")[0])
    return f"{name} ({sensor})" if name else sensor


def top_evidence(source_cycle: int, part: str, count: int = 3) -> list[dict]:
    """FR-26 판단 근거 상위 3개: 그 사이클 LDA 판정에 가장 크게 기여한 센서 (화면 근거와 같은 결과 파일 값).

    'other'(개별 센서로 나누지 않은 나머지 몫)는 순위에서 뺀다. 비중의 분모에는 포함한다. 화면 ldaTop과 같은 규칙.
    """
    _, rows = _cached_reference(_signature())
    explanation = rows.get(source_cycle, {}).get(part, {}).get("explanation")
    if not explanation:
        return []
    contributions = explanation["lda"]["contributions"]
    # value는 LDA 판정 단계와 차순위 단계의 점수 차이를 센서별로 나눈 값이라 크기 자체로는 읽기 어렵다.
    # 메일·화면에는 전체 차이 중 그 센서가 차지하는 비율(share, %)을 함께 보여 준다.
    total = sum(abs(item["value"]) for item in contributions) or 1.0
    items = [item for item in contributions if item["sensor"] != "other"]
    items.sort(key=lambda item: -abs(item["value"]))
    return [{"sensor": item["sensor"], "label": sensor_label(item["sensor"]), "value": round(item["value"], 2),
             "share": round(abs(item["value"]) / total * 100)}
            for item in items[:count]]


def model_feed_json() -> bytes:
    """화면용 피드(JSON 바이트). 파일이 그대로면 캐시된 결과를 돌려준다."""
    return _model_feed_json(_signature())


def model_feed_gzip() -> bytes:
    """압축한 피드(약 0.8 MB). 결과 파일이 바뀔 때만 다시 압축한다.

    GZipMiddleware는 요청마다 11.5 MB를 압축 수준 9로 다시 압축해 Render 무료 서버에서 1초 넘게 걸렸다 (12/9 측정).
    """
    return _model_feed_gzip(_signature())


@lru_cache(maxsize=1)
def _model_feed_gzip(file_signature) -> bytes:
    return gzip.compress(_model_feed_json(file_signature), compresslevel=6, mtime=0)


def model_version() -> str | None:
    """현재 화면 피드가 쓰는 모델 결과 버전. 결과 파일이 바뀌면 다음 요청부터 새 버전을 읽는다."""
    signature = _signature()
    _model_feed_json(signature)
    return _versions.get(signature)


@lru_cache(maxsize=1)
def _model_feed_json(file_signature) -> bytes:
    # 리포트 판단 근거(top_evidence)와 같은 캐시를 써서 결과 파일(수십 MB JSON)을 한 번만 읽는다.
    # 따로 읽으면 서버 시작 후 첫 리포트 미리보기가 Render에서 2.5초 걸렸다 (12/9 측정).
    reference_version, reference = _cached_reference(file_signature)
    cycles = []
    try:
        with CYCLES_CSV.open(encoding="utf-8-sig", newline="") as file:
            for source_cycle, row in enumerate(csv.DictReader(file), start=1):
                if int(row["cycle"]) != source_cycle - 1:
                    raise ValueError("UCI cycles must be ordered from zero")
                labels = {}
                for part, (column, severities) in LABELS.items():
                    labels[part] = int(row[column])
                    if labels[part] not in severities:
                        raise ValueError(f"Unknown {column} grade")
                components = judge_cycle(labels, reference.get(source_cycle, {}))
                cycles.append({"sourceCycle": source_cycle, "components": components})
        if len(cycles) != UCI_CYCLE_COUNT:
            raise ValueError(f"Expected {UCI_CYCLE_COUNT} UCI cycles, got {len(cycles)}")
    except (OSError, csv.Error, KeyError, TypeError, ValueError) as error:
        raise ModelFeedUnavailable("UCI model feed unavailable") from error

    _versions[file_signature] = reference_version
    return json.dumps(
        {
            "rigId": RIG_ID,
            "version": f"model-{reference_version}" if reference_version else "uci-label-v0",
            "judgment": "model" if reference_version else "uci-label",
            **({"referenceVersion": reference_version} if reference_version else {}),
            "scoreDirection": "higher-is-more-anomalous",
            "cycles": cycles,
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")


# ---------------------------------------------------------------- 사이클 목록·한 사이클 진단 (FR-01·02~06·11)
@lru_cache(maxsize=1)
def _cycle_rows(file_signature) -> list[tuple[dict[str, int], bool]]:
    """UCI 사이클별 실험 라벨과 안정 여부(stable_flag 0 = 안정). 화면 피드와 같은 CSV를 한 번만 읽는다."""
    rows = []
    try:
        with CYCLES_CSV.open(encoding="utf-8-sig", newline="") as file:
            for row in csv.DictReader(file):
                rows.append(({part: int(row[column]) for part, (column, _) in LABELS.items()}, int(row["stable_flag"]) == 0))
    except (OSError, csv.Error, KeyError, ValueError) as error:
        raise ModelFeedUnavailable("UCI cycle file unavailable") from error
    if len(rows) != UCI_CYCLE_COUNT:
        raise ModelFeedUnavailable(f"Expected {UCI_CYCLE_COUNT} UCI cycles, got {len(rows)}")
    return rows


def _csv_signature():
    """사이클 CSV의 (수정 시각, 크기). 결과 파일과 같은 방식으로 캐시 키에 쓴다."""
    try:
        stat = CYCLES_CSV.stat()
        return (stat.st_mtime_ns, stat.st_size)
    except OSError:
        return None


def list_cycles(stable_only: bool = False) -> list[dict]:
    """FR-01: 진단할 수 있는 사이클 0~2204. sourceCycle(1~2205)은 화면·모델 피드가 쓰는 번호."""
    return [{"cycle": index, "sourceCycle": index + 1, "stable": stable}
            for index, (_, stable) in enumerate(_cycle_rows(_csv_signature())) if stable or not stable_only]


def diagnose_cycle(cycle: int) -> dict:
    """FR-02~06: 한 사이클의 네 부품 판정(등급·확률·건강 지수·위험 점수·순위·점검 권고)과 판단 근거 상위 5.
    화면 피드(judge_cycle)와 같은 계산이다. 모델 결과 파일이 없으면 ModelFeedUnavailable(→ 503)."""
    rows = _cycle_rows(_csv_signature())
    labels, stable = rows[cycle]
    reference_version, reference = _cached_reference(_signature())
    if not reference_version:
        raise ModelFeedUnavailable("model result file unavailable")
    source_cycle = cycle + 1
    components = judge_cycle(labels, reference.get(source_cycle, {}))
    for part, component in components.items():
        component.pop("reference", None)
        component["evidenceTop"] = top_evidence(source_cycle, part, count=5)
    order = sorted(components, key=lambda part: components[part]["rank"])
    return {"rigId": RIG_ID, "cycle": cycle, "sourceCycle": source_cycle, "stable": stable,
            "modelVersion": reference_version, "components": components, "inspectionOrder": order}
