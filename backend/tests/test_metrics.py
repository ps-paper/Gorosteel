"""D18 Prometheus 지표(/metrics) 시험. httpx 없이 ASGI 호출과 수집기 직접 호출로 확인한다."""
import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from prometheus_client import generate_latest
from prometheus_client.parser import text_string_to_metric_families

from app import db, metrics
from app.main import metrics as metrics_endpoint
from app.routers import maintenance


def samples(text: str) -> dict:
    """{(이름, 라벨 묶음): 값}"""
    found = {}
    for family in text_string_to_metric_families(text):
        for sample in family.samples:
            found[(sample.name, tuple(sorted(sample.labels.items())))] = sample.value
    return found


def scrape() -> dict:
    return samples(generate_latest(metrics.REGISTRY).decode())


class FakeRoute:
    path = "/cycles/{cycle}/diagnosis"  # FastAPI 0.16x: include_router 접두어(/api)가 빠진 원래 경로


async def routed_app(scope, receive, send):
    scope["route"] = FakeRoute()  # FastAPI 라우터가 찾은 주소 틀을 scope에 넣는 동작을 흉내
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": b"{}"})


def call(app, path):
    async def receive():
        return {"type": "http.request", "body": b""}

    async def send(message):
        pass

    asyncio.run(app({"type": "http", "method": "GET", "path": path, "query_string": b"", "headers": []}, receive, send))


def observation(cycle: int, source: int, predicted: str = "normal") -> dict:
    reading = {"predicted": predicted, "health": 0.9, "probabilities": {"normal": 1.0}, "rank": 1}
    return {"cycle": cycle, "source": source, "models": {part: dict(reading) for part in metrics.COMPONENTS}}


def run_payload(observations: list[dict]) -> dict:
    return {"id": "run-metrics", "status": "RUNNING", "seed": 2, "startedAt": 1, "finishedAt": None,
            "modelVersion": "test", "observations": observations}


class MetricsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = mock.patch.object(db, "MAINTENANCE_DB", Path(self.tmp.name) / "test.db")
        self.db.start()
        db.initialize_maintenance_db()

    def tearDown(self):
        self.db.stop()
        self.tmp.cleanup()

    def test_endpoint_returns_prometheus_text_with_model_metrics(self):
        response = metrics_endpoint()
        self.assertTrue(response.media_type.startswith("text/plain"))
        found = samples(response.body.decode())
        self.assertEqual(found[("gorosteel_model_feed_available", ())], 1)
        self.assertEqual(found[("gorosteel_handoff_matches_feed", ())], 1)  # 저장소의 결과 파일과 인계물은 같은 버전
        info = [labels for (name, labels) in found if name == "gorosteel_model_info"]
        self.assertEqual(len(info), 1)
        self.assertNotEqual(dict(info[0])["model_version"], "none")

    def test_requests_are_counted_by_route_template_not_by_cycle_number(self):
        app = metrics.MetricsMiddleware(routed_app)
        key = ("gorosteel_http_requests_total",
               (("method", "GET"), ("route", "/api/cycles/{cycle}/diagnosis"), ("status", "200")))
        before = scrape().get(key, 0)
        call(app, "/api/cycles/5/diagnosis")
        call(app, "/api/cycles/6/diagnosis")
        call(app, "/metrics")  # /api 밖은 세지 않는다
        after = scrape()
        self.assertEqual(after[key], before + 2)
        self.assertFalse(any(dict(labels).get("route") == "/metrics" for (_, labels) in after))
        self.assertGreaterEqual(after[("gorosteel_http_request_duration_seconds_count",
                                       (("method", "GET"), ("route", "/api/cycles/{cycle}/diagnosis")))], 2)

    def test_route_template_adds_the_router_prefix_back(self):
        route = lambda path: type("R", (), {"path": path})()
        cases = [
            ({"path": "/api/cycles/5/diagnosis", "route": route("/cycles/{cycle}/diagnosis")}, "/api/cycles/{cycle}/diagnosis"),
            ({"path": "/api/health", "route": route("/api/health")}, "/api/health"),
            ({"path": "/api/maintenance-runs", "route": route("/maintenance-runs")}, "/api/maintenance-runs"),
            ({"path": "/api/maintenance-runs/a1/notes", "route": route("/maintenance-runs/{run_id}/notes")},
             "/api/maintenance-runs/{run_id}/notes"),
            ({"path": "/api/nothing"}, "unmatched"),
        ]
        for scope, expected in cases:
            self.assertEqual(metrics.route_template(scope), expected)

    def test_latest_run_state_grades_and_drift_window(self):
        observations = [observation(day, day - 1) for day in range(1, 21)]
        observations[-1] = observation(20, 19, "caution")
        maintenance.create_run(run_payload(observations))
        found = scrape()
        self.assertEqual(found[("gorosteel_component_state", (("component", "pump"),))], 2)
        self.assertEqual(found[("gorosteel_component_health", (("component", "pump"),))], 0.9)
        self.assertEqual(found[("gorosteel_run_diagnoses", (("component", "pump"), ("grade", "normal")))], 19)
        self.assertEqual(found[("gorosteel_run_diagnoses", (("component", "pump"), ("grade", "caution")))], 1)
        self.assertEqual(found[("gorosteel_drift_window_days", ())], 14)  # 최근 14일만
        drift = {dict(labels)["feature"]: value for (name, labels), value in found.items()
                 if name == "gorosteel_feature_drift_zscore"}
        self.assertEqual(set(drift), set(metrics.DRIFT_FEATURES))
        # 최근 14일 = 진단 이력 원본 사이클 7~20 (source + 1)
        self.assertEqual(drift, {k: round(v, 4) for k, v in metrics.drift_zscores(list(range(7, 21))).items()})

    def test_drift_is_zero_for_whole_training_set_and_large_for_a_shifted_period(self):
        everything = metrics.drift_zscores(list(range(1, 2206)))
        for value in everything.values():
            self.assertAlmostEqual(value, 0.0, places=6)
        # 실험 첫 구간(유온이 높음)은 오일 온도가 학습 평균보다 뚜렷이 높다
        early = metrics.drift_zscores(list(range(1, 15)))
        self.assertGreater(abs(early["TS1_mean"]), 0.5)
        self.assertEqual(metrics.drift_zscores([]), {})

    def test_empty_db_still_exports_model_metrics_without_run_metrics(self):
        found = scrape()
        self.assertEqual(found[("gorosteel_drift_window_days", ())], 0)
        self.assertFalse(any(name == "gorosteel_component_state" for (name, _) in found))
        self.assertIn(("gorosteel_model_feed_available", ()), found)

    def test_report_mail_history_is_counted(self):
        with db.maintenance_connection() as connection:
            for trigger, success in (("manual", 1), ("manual", 0), ("auto", None)):
                connection.execute(
                    "INSERT INTO reports (created_at, run_id, cycle, next_inspection, trigger, recipients, success, detail, report_json)"
                    " VALUES (1, 'r', 1, 14, ?, 'a***@x.com', ?, '', '{}')", (trigger, success))
        found = scrape()
        self.assertEqual(found[("gorosteel_report_mails", (("result", "success"), ("trigger", "manual")))], 1)
        self.assertEqual(found[("gorosteel_report_mails", (("result", "failed"), ("trigger", "manual")))], 1)
        self.assertEqual(found[("gorosteel_report_mails", (("result", "pending"), ("trigger", "auto")))], 1)


if __name__ == "__main__":
    unittest.main()
