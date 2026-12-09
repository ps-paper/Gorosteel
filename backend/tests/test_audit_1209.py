"""12/9 데이터·백엔드 점검에서 고친 5가지 회귀 시험.

1. 판정 보류(D12) 축압기가 정상 부품 중 위험 점수 높은 쪽보다 앞서지 않는다.
2. 모델 피드 gzip 캐시: 압축을 풀면 원본과 같고, gzip을 받는 요청에는 미리 압축한 바이트를 보낸다.
3. /api/health에 DB 연결 상태(FR-13)가 있고, DB를 못 쓰면 degraded.
4. /api/components 등급마다 상태 단계(FR-14)가 모델 피드 표와 같다.
5. manifest 해시는 체크아웃 줄바꿈(CRLF/LF)과 무관하다.
6. 피드와 리포트 판단 근거가 결과 파일을 한 번만 읽는다 (첫 리포트 미리보기 지연).
"""
import gzip
import json
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest import mock

from starlette.requests import Request

import app.db as db
import app.main as main
from app.routers import components, rigs
from app.services.handoff_info import handoff_summary
from app.services import model_feed
from app.services.model_feed import LABELS, judge_cycle, model_feed_gzip, model_feed_json


def reading(predicted, health, probabilities):
    return {"version": "test", "predicted": predicted, "health": health, "probabilities": probabilities}


def request(accept_encoding):
    headers = [(b"accept-encoding", accept_encoding.encode())] if accept_encoding else []
    return Request({"type": "http", "method": "GET", "path": "/", "headers": headers})


class HeldAccumulatorRankTest(unittest.TestCase):
    def test_held_accumulator_does_not_outrank_normal_parts_with_higher_score(self):
        models = {
            "cooler": reading("risk", 0.0, {"normal": 0.0, "caution": 0.0, "risk": 1.0}),
            "valve": reading("normal", 0.9, {"normal": 0.9, "observe": 0.1, "caution": 0.0, "risk": 0.0}),
            "pump": reading("normal", 0.95, {"normal": 0.95, "caution": 0.05, "risk": 0.0}),
            "accumulator": reading("risk", 0.2, {"normal": 0.0, "observe": 0.0, "caution": 0.2, "risk": 0.8}),
        }
        judged = judge_cycle({"cooler": 3, "valve": 100, "pump": 0, "accumulator": 130}, models)
        self.assertTrue(judged["accumulator"]["held"])
        self.assertEqual(judged["accumulator"]["riskScore"], 0.0)
        self.assertGreater(judged["valve"]["riskScore"], 0)
        self.assertGreater(judged["pump"]["riskScore"], 0)
        order = [part for part, _ in sorted(judged.items(), key=lambda item: item[1]["rank"])]
        self.assertEqual(order[0], "cooler")
        self.assertEqual(order[-1], "accumulator")


class ModelFeedGzipTest(unittest.TestCase):
    def test_gzip_cache_matches_plain_feed(self):
        self.assertEqual(gzip.decompress(model_feed_gzip()), model_feed_json())
        self.assertIs(model_feed_gzip(), model_feed_gzip())  # 결과 파일이 그대로면 다시 압축하지 않는다

    def test_endpoint_sends_precompressed_bytes_only_to_gzip_clients(self):
        zipped = rigs.get_model_feed("HYD-01", request("gzip, deflate, br"))
        self.assertEqual(zipped.headers["content-encoding"], "gzip")
        self.assertEqual(zipped.headers["vary"], "Accept-Encoding")
        self.assertEqual(gzip.decompress(zipped.body), model_feed_json())
        plain = rigs.get_model_feed("HYD-01", request(""))
        self.assertNotIn("content-encoding", plain.headers)
        self.assertEqual(plain.body, model_feed_json())


class ReferenceCacheTest(unittest.TestCase):
    def test_feed_and_report_evidence_share_one_parse_of_the_result_file(self):
        model_feed._cached_reference.cache_clear()
        model_feed._model_feed_json.cache_clear()
        model_feed._model_feed_gzip.cache_clear()
        model_feed_json()
        before = model_feed._cached_reference.cache_info()
        model_feed.top_evidence(1500, "valve")
        after = model_feed._cached_reference.cache_info()
        self.assertEqual(after.misses, before.misses)  # 리포트가 결과 파일을 다시 읽지 않는다
        self.assertGreater(after.hits, before.hits)


class HealthTest(unittest.TestCase):
    def test_health_reports_database_and_model_feed(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(db, "MAINTENANCE_DB", Path(folder) / "t.db"):
            body = main.health()
        self.assertEqual((body["status"], body["database"]), ("ok", "ok"))
        self.assertIn(body["modelFeed"], ("ok", "unavailable"))
        self.assertIn("handoff", body)

    def test_health_is_degraded_when_database_fails(self):
        @contextmanager
        def broken():
            raise OSError("disk gone")
            yield  # pragma: no cover

        with mock.patch.object(main, "maintenance_connection", broken), self.assertLogs("app.main", "WARNING"):
            body = main.health()
        self.assertEqual((body["status"], body["database"]), ("degraded", "error"))


class ComponentStatesTest(unittest.TestCase):
    def test_every_grade_has_the_same_state_as_the_model_feed(self):
        listed = components.list_components()
        self.assertEqual([item.key for item in listed], list(LABELS))
        for item in listed:
            states = LABELS[item.key][1]
            self.assertEqual({grade.value for grade in item.grades}, set(states))
            for grade in item.grades:
                self.assertEqual(grade.state, states[int(grade.value)])
                self.assertEqual(grade.stateText, components.STATE_TEXT[grade.state])
            self.assertEqual((item.grades[0].state, item.grades[-1].state), ("normal", "risk"))


class ManifestHashTest(unittest.TestCase):
    def test_hash_ignores_checkout_line_endings(self):
        manifest = {"createdAt": "2026-12-08T02:00:34", "evaluation": {"modelVersion": "v"},
                    "files": {"a.joblib": {}}, "inputColumns": ["x"]}
        text = json.dumps(manifest, indent=2)
        with tempfile.TemporaryDirectory() as folder:
            lf, crlf = Path(folder) / "lf" / "manifest.json", Path(folder) / "crlf" / "manifest.json"
            for path, data in ((lf, text.encode()), (crlf, text.replace("\n", "\r\n").encode())):
                path.parent.mkdir()
                path.write_bytes(data)
            self.assertEqual(handoff_summary("v", lf)["manifestSha256"], handoff_summary("v", crlf)["manifestSha256"])


if __name__ == "__main__":
    unittest.main()
