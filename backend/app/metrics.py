"""Prometheus 지표 (/metrics, 12/14 교수님 피드백 "모니터링", 결정 D18).

Prometheus가 15초마다 GET /metrics를 읽어 간다(pull 방식). 세 종류를 내보낸다.

1. 서비스 지표 — 요청이 올 때마다 갱신 (MetricsMiddleware)
   gorosteel_http_requests_total{method, route, status}      요청 수
   gorosteel_http_request_duration_seconds{method, route}     응답 시간 분포 (NFR-01: 2초)
   route는 /api/cycles/{cycle}/diagnosis처럼 주소 틀로 묶는다(사이클 번호마다 따로 세지 않게).

2. 모델 지표 — 읽어 갈 때 계산 (GorosteelCollector)
   gorosteel_model_info{model_version, handoff_version}   값 1. 지금 화면이 쓰는 모델 버전
   gorosteel_model_feed_available                          결과 파일을 읽을 수 있으면 1
   gorosteel_handoff_matches_feed                          인계 모델 버전 = 결과 파일 버전이면 1 (/api/health와 같은 판단)

3. 운영·데이터 지표 — 가장 최근에 저장된 가상 운전(정비 실행) 기준, 읽어 갈 때 계산
   gorosteel_component_state{component}             마지막 날 상태: 0 정상 · 1 관찰 · 2 주의 · 3 위험
   gorosteel_component_health{component}            마지막 날 건강 지수 (0 고장 직전 ~ 1 정상)
   gorosteel_component_held{component}              축압기 판정 보류(D12)면 1
   gorosteel_run_diagnoses{component, grade}        그 운전의 날짜별 판정 수 (등급 분포)
   gorosteel_feature_drift_zscore{feature}          최근 14일 센서 평균이 학습 데이터 평균에서 몇 표준편차 벗어났나
   gorosteel_drift_window_days                      드리프트 계산에 쓴 날 수 (최대 14)
   gorosteel_report_mails{trigger, result}          2주 리포트 발송 이력 수 (성공·실패·발송 중)

드리프트 기준: 학습에 쓴 UCI 2,205사이클의 사이클 평균값 분포(hyd_cycles.csv). |z| > 3이면 경보 규칙이 "재학습 검토"를 띄운다.
"""
import csv
import logging
import math
import sqlite3
import time

from prometheus_client import CollectorRegistry, Counter, Histogram, PlatformCollector, ProcessCollector
from prometheus_client.core import GaugeMetricFamily

from app import db
from app.config import CYCLES_CSV
from app.services.handoff_info import handoff_summary
from app.services.model_feed import ModelFeedUnavailable, model_version

logger = logging.getLogger(__name__)

REGISTRY = CollectorRegistry()
ProcessCollector(registry=REGISTRY)   # 메모리·CPU (리눅스 컨테이너에서만 값이 나온다)
PlatformCollector(registry=REGISTRY)  # 파이썬 버전

REQUESTS = Counter("gorosteel_http_requests", "API 요청 수", ["method", "route", "status"], registry=REGISTRY)
LATENCY = Histogram("gorosteel_http_request_duration_seconds", "API 응답 시간 (초)", ["method", "route"],
                    buckets=(0.05, 0.1, 0.25, 0.5, 1.0, 2.0, 5.0, 10.0), registry=REGISTRY)

COMPONENTS = ("cooler", "valve", "pump", "accumulator")
GRADES = ("normal", "observe", "caution", "risk")
STATE_VALUE = {grade: index for index, grade in enumerate(GRADES)}
# 사람이 이해하기 쉬운 대표 센서 6개 (사이클 평균). SE는 예전 CSV의 0값 위치 문제가 있어 뺐다.
DRIFT_FEATURES = ("TS1_mean", "PS1_mean", "EPS1_mean", "FS1_mean", "VS1_mean", "CE_mean")
DRIFT_WINDOW_DAYS = 14  # 정기점검 주기 (D13: 1 Cycle = 1일)


def route_template(scope) -> str:
    """요청을 처리한 주소 틀(/api/cycles/{cycle}/diagnosis). 사이클 번호마다 따로 세면 지표가 끝없이 늘어난다.

    FastAPI 0.16x는 include_router(prefix="/api")한 라우터의 원래 경로(/cycles/{cycle}/diagnosis)를 scope["route"]에
    넣으므로, 실제 주소와 단계 수를 비교해 빠진 앞부분(/api)을 붙인다. 못 찾은 주소(404)는 unmatched.
    """
    template = getattr(scope.get("route"), "path", None)
    if not template:
        return "unmatched"
    path = scope.get("path", "")
    missing = path.rstrip("/").count("/") - template.rstrip("/").count("/")
    if missing > 0:
        template = "/".join(path.split("/")[:missing + 1]) + template
    return template


class MetricsMiddleware:
    """ASGI 미들웨어: /api 요청마다 요청 수와 응답 시간을 센다."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope.get("path", "").startswith("/api"):
            await self.app(scope, receive, send)
            return
        start = time.perf_counter()
        status = {"code": 500}

        async def send_with_status(message):
            if message["type"] == "http.response.start":
                status["code"] = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_with_status)
        finally:
            route = route_template(scope)
            method = scope.get("method", "-")
            REQUESTS.labels(method, route, str(status["code"])).inc()
            LATENCY.labels(method, route).observe(time.perf_counter() - start)


_reference: dict = {"signature": None, "rows": [], "stats": {}}


def _training_reference():
    """UCI 사이클 평균값 표(학습 데이터)와 특징별 평균·표준편차. 파일이 바뀔 때만 다시 읽는다."""
    try:
        stat = CYCLES_CSV.stat()
    except OSError:
        return [], {}
    signature = (stat.st_mtime_ns, stat.st_size)
    if _reference["signature"] != signature:
        with CYCLES_CSV.open(encoding="utf-8-sig", newline="") as file:
            rows = [{name: float(row[name]) for name in DRIFT_FEATURES} for row in csv.DictReader(file)]
        stats = {}
        for name in DRIFT_FEATURES:
            values = [row[name] for row in rows]
            mean = sum(values) / len(values)
            std = math.sqrt(sum((value - mean) ** 2 for value in values) / len(values))
            stats[name] = (mean, std)
        _reference.update(signature=signature, rows=rows, stats=stats)
    return _reference["rows"], _reference["stats"]


def drift_zscores(source_cycles: list[int]) -> dict[str, float]:
    """source_cycles(1~2205, 화면·진단 이력 번호)의 센서 평균이 학습 평균에서 몇 표준편차 떨어졌는지."""
    rows, stats = _training_reference()
    picked = [rows[cycle - 1] for cycle in source_cycles if 1 <= cycle <= len(rows)]
    if not picked:
        return {}
    result = {}
    for name, (mean, std) in stats.items():
        recent = sum(row[name] for row in picked) / len(picked)
        result[name] = (recent - mean) / std if std > 0 else 0.0
    return result


def _latest_run(connection: sqlite3.Connection) -> str | None:
    """가장 최근에 저장된 가상 운전 id. 부품 상태·드리프트 지표는 이 실행 기준으로 계산한다."""
    row = connection.execute("SELECT id FROM maintenance_runs ORDER BY updated_at DESC LIMIT 1").fetchone()
    return row["id"] if row else None


class GorosteelCollector:
    """Prometheus가 /metrics를 읽을 때마다 모델 상태와 최근 운전 상태를 계산한다."""

    def collect(self):
        """Prometheus가 15초마다 부른다. DB를 못 읽어도 모델 지표는 내보내도록 DB 부분만 따로 감싼다."""
        yield from self._model_metrics()
        try:
            with db.maintenance_connection() as connection:
                yield from self._run_metrics(connection)
                yield from self._mail_metrics(connection)
        except sqlite3.Error:
            logger.warning("Prometheus 지표: 정비 기록 DB를 읽지 못했습니다", exc_info=True)

    def _model_metrics(self):
        """모델 결과 파일 버전, 읽기 가능 여부, 인계 모델과 버전 일치 여부 (경보 '결과 파일 없음'·'버전 불일치'의 근거)."""
        try:
            version = model_version()
        except ModelFeedUnavailable:
            version = None
        handoff = handoff_summary(version) or {}
        info = GaugeMetricFamily("gorosteel_model_info", "화면이 쓰는 모델 결과 파일 버전 (값은 항상 1)",
                                 labels=["model_version", "handoff_version"])
        info.add_metric([version or "none", handoff.get("version") or "none"], 1)
        yield info
        yield GaugeMetricFamily("gorosteel_model_feed_available", "모델 결과 파일을 읽을 수 있으면 1", value=int(bool(version)))
        yield GaugeMetricFamily("gorosteel_handoff_matches_feed", "인계 모델 버전과 결과 파일 버전이 같으면 1",
                                value=int(bool(handoff.get("matchesFeed"))))

    def _run_metrics(self, connection: sqlite3.Connection):
        """최근 운전 마지막 날의 부품 상태·건강 지수·보류 여부, 등급 분포, 최근 14일 입력 드리프트 z-점수."""
        state = GaugeMetricFamily("gorosteel_component_state", "최근 운전 마지막 날 상태 (0 정상, 1 관찰, 2 주의, 3 위험)",
                                  labels=["component"])
        health = GaugeMetricFamily("gorosteel_component_health", "최근 운전 마지막 날 건강 지수 (0~1)", labels=["component"])
        held = GaugeMetricFamily("gorosteel_component_held", "판정 보류(D12)면 1", labels=["component"])
        grades = GaugeMetricFamily("gorosteel_run_diagnoses", "최근 운전의 날짜별 판정 수 (등급 분포)",
                                   labels=["component", "grade"])
        drift = GaugeMetricFamily("gorosteel_feature_drift_zscore",
                                  "최근 14일 센서 평균의 학습 데이터 대비 z-점수", labels=["feature"])
        run_id = _latest_run(connection)
        days = 0
        if run_id:
            last = connection.execute(
                "SELECT component, predicted, health, held FROM diagnoses WHERE run_id = ? "
                "AND cycle = (SELECT MAX(cycle) FROM diagnoses WHERE run_id = ?)", (run_id, run_id)).fetchall()
            for row in last:
                if row["predicted"] in STATE_VALUE:
                    state.add_metric([row["component"]], STATE_VALUE[row["predicted"]])
                if row["health"] is not None:
                    health.add_metric([row["component"]], row["health"])
                held.add_metric([row["component"]], row["held"])
            counts = {(row["component"], row["predicted"]): row["n"] for row in connection.execute(
                "SELECT component, predicted, COUNT(*) AS n FROM diagnoses WHERE run_id = ? GROUP BY component, predicted",
                (run_id,))}
            for component in COMPONENTS:
                for grade in GRADES:
                    grades.add_metric([component, grade], counts.get((component, grade), 0))
            recent = [row["source_cycle"] for row in connection.execute(
                "SELECT cycle, MAX(source_cycle) AS source_cycle FROM diagnoses WHERE run_id = ? "
                "GROUP BY cycle ORDER BY cycle DESC LIMIT ?", (run_id, DRIFT_WINDOW_DAYS))]
            days = len(recent)
            for name, value in drift_zscores(recent).items():
                drift.add_metric([name], round(value, 4))
        yield from (state, health, held, grades, drift)
        yield GaugeMetricFamily("gorosteel_drift_window_days", "드리프트 계산에 쓴 날 수", value=days)

    def _mail_metrics(self, connection: sqlite3.Connection):
        """2주 리포트 발송 결과 수 (수동·자동 × 성공·실패·발송 중)."""
        mails = GaugeMetricFamily("gorosteel_report_mails", "2주 리포트 발송 이력 수", labels=["trigger", "result"])
        names = {1: "success", 0: "failed", None: "pending"}
        for row in connection.execute("SELECT trigger, success, COUNT(*) AS n FROM reports GROUP BY trigger, success"):
            mails.add_metric([row["trigger"], names.get(row["success"], "pending")], row["n"])
        yield mails


REGISTRY.register(GorosteelCollector())
