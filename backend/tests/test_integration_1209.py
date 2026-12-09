"""12/9 통합 시험(WBS 5.1): 테스트 케이스 명세 v1.1에서 '자동 시험 없음'으로 남았던 항목을 자동화한다.

B-02 없는 대상 저장: 없는 정비 실행에 진단을 저장하면 예외, 데이터는 남지 않는다. 잘못된 사이클은 저장하지 않는다.
B-04 진단 이력 조회: 기간(진단 시각)·사이클·부품·정비 실행 필터, 최신순.
D-07 학습·서빙 일치: 화면 피드(API 응답 바이트)의 사이클 10개를 결과 파일과 직접 대조한다.
"""
import gzip
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest import mock

from fastapi import HTTPException

import app.db as db
from app.db import SCHEMA
from app.routers import diagnoses, maintenance
from app.services import model_feed
from app.services.diagnosis_store import store_run_diagnoses
from app.services.model_feed import REFERENCE_FILE, model_feed_gzip, model_feed_json, risk_score


def models(health=0.9):
    reading = {"predicted": "normal", "health": health, "riskScore": 0.1, "rank": 1}
    return {part: dict(reading) for part in ("cooler", "valve", "pump", "accumulator")}


def run(run_id="r1", cycles=3, health=0.9):
    return {"id": run_id, "status": "RUNNING", "seed": 1, "startedAt": 1, "modelVersion": "model-test",
            "observations": [{"cycle": c, "source": 100 + c, "models": models(health)} for c in range(1, cycles + 1)]}


class MissingTargetTest(unittest.TestCase):
    """B-02: 저장 대상이 없거나 사이클이 잘못되면 진단 행이 하나도 남지 않는다."""

    def connection(self):
        connection = sqlite3.connect(":memory:")
        connection.execute("PRAGMA foreign_keys = ON")
        connection.executescript(SCHEMA)
        return connection

    def test_diagnoses_for_a_run_that_does_not_exist_raise_and_leave_nothing(self):
        with closing(self.connection()) as connection:
            with self.assertRaises(sqlite3.IntegrityError):
                with connection:  # 운영 코드와 같은 트랜잭션 단위
                    store_run_diagnoses(connection, "no-such-run", run(), 100)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM diagnoses").fetchone()[0], 0)

    def test_invalid_cycles_are_not_stored(self):
        payload = run()
        payload["observations"] = [
            {"cycle": 0, "source": 1, "models": models()},        # 사이클은 1부터
            {"cycle": -3, "source": 1, "models": models()},
            {"cycle": "2", "source": 1, "models": models()},      # 문자열
            {"cycle": 2, "source": None, "models": models()},     # 원본 사이클 없음
            {"cycle": 3, "source": 1, "models": "broken"},
        ]
        with closing(self.connection()) as connection:
            connection.execute(
                "INSERT INTO maintenance_runs (id, status, seed, started_at, payload, created_at, updated_at) "
                "VALUES ('r1', 'RUNNING', 1, 1, '{}', 1, 1)")
            self.assertEqual(store_run_diagnoses(connection, "r1", payload, 100), 0)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM diagnoses").fetchone()[0], 0)


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = mock.patch.object(db, "MAINTENANCE_DB", Path(self.tmp.name) / "test.db")
        self.db.start()
        db.initialize_maintenance_db()

    def tearDown(self):
        self.db.stop()
        self.tmp.cleanup()

    def count(self):
        with db.maintenance_connection() as connection:
            return connection.execute("SELECT COUNT(*) FROM diagnoses").fetchone()[0]

    def save(self, payload, at):
        with mock.patch.object(maintenance, "time_ns", return_value=at * 1_000_000):
            maintenance.create_run(payload)

    def test_updating_a_missing_run_is_404_and_saves_no_diagnosis(self):
        with self.assertRaises(HTTPException) as caught:
            maintenance.update_run("ghost", run("ghost"))
        self.assertEqual(caught.exception.status_code, 404)
        self.assertEqual(self.count(), 0)

    def test_invalid_run_is_422_and_saves_nothing(self):
        broken = run()
        del broken["seed"]
        with self.assertRaises(HTTPException) as caught:
            maintenance.create_run(broken)
        self.assertEqual(caught.exception.status_code, 422)
        self.assertEqual((self.count(), maintenance.list_runs()), (0, []))

    def test_history_filters_by_time_cycle_component_and_run_newest_first(self):
        """B-04 (FR-08)."""
        self.save(run("old", cycles=2), at=1_000)
        self.save(run("new", cycles=3), at=2_000)
        self.assertEqual(self.count(), 4 * 2 + 4 * 3)

        everything = diagnoses.list_diagnoses()
        self.assertEqual([row.recordedAt for row in everything], sorted((row.recordedAt for row in everything), reverse=True))
        self.assertEqual((everything[0].runId, everything[0].cycle), ("new", 3))  # 최신 실행의 마지막 사이클이 맨 위

        pump = diagnoses.list_diagnoses(component="pump")
        self.assertEqual([(row.runId, row.cycle) for row in pump], [("new", 3), ("new", 2), ("new", 1), ("old", 2), ("old", 1)])

        self.assertEqual({row.runId for row in diagnoses.list_diagnoses(since=1_500)}, {"new"})
        self.assertEqual({row.runId for row in diagnoses.list_diagnoses(until=1_500)}, {"old"})
        self.assertEqual(diagnoses.list_diagnoses(since=1_001, until=1_999), [])

        window = diagnoses.list_diagnoses(component="valve", from_cycle=2, to_cycle=2)
        self.assertEqual([(row.runId, row.cycle, row.sourceCycle) for row in window], [("new", 2, 103), ("old", 2, 103)])
        self.assertEqual(len(diagnoses.list_diagnoses(run_id="old")), 8)
        self.assertEqual(len(diagnoses.list_diagnoses(limit=5)), 5)

    def test_deleting_a_run_removes_its_history(self):
        self.save(run("gone"), at=1_000)
        maintenance.delete_run("gone")
        self.assertEqual((self.count(), diagnoses.list_diagnoses()), (0, []))


class TrainingServingMatchTest(unittest.TestCase):
    """D-07 (MR-07): 결과 파일의 값이 화면 피드에 그대로 나간다."""

    # 처음·끝·등급 경계·D12 보류 구간을 섞은 10개 (원본 사이클 번호, 1부터)
    CYCLES = (1, 2, 120, 600, 733, 1000, 1465, 1500, 1700, 2205)

    @classmethod
    def setUpClass(cls):
        if not REFERENCE_FILE.exists():
            raise unittest.SkipTest("결과 파일 없음")
        artifact = json.loads(REFERENCE_FILE.read_text(encoding="utf-8-sig"))
        cls.version = artifact["version"]
        cls.reference = {row["sourceCycle"]: row["components"] for row in artifact["cycles"]}
        cls.feed = json.loads(model_feed_json())

    def test_api_bytes_are_the_same_feed(self):
        self.assertEqual(gzip.decompress(model_feed_gzip()), model_feed_json())
        self.assertEqual((self.feed["version"], self.feed["judgment"]), (f"model-{self.version}", "model"))

    def test_ten_cycles_match_the_result_file(self):
        served = {row["sourceCycle"]: row["components"] for row in self.feed["cycles"]}
        held_seen = 0
        for cycle in self.CYCLES:
            for part, expected in self.reference[cycle].items():
                with self.subTest(cycle=cycle, part=part):
                    actual = served[cycle][part]
                    self.assertEqual(actual["health"], expected["health"])
                    self.assertEqual(actual.get("probabilities"), expected.get("probabilities"))
                    if actual.get("held"):  # D12: 냉각기 위험이면 축압기 판정 보류 → 관찰, 위험 점수 0
                        held_seen += 1
                        self.assertEqual(self.reference[cycle]["cooler"]["predicted"], "risk")
                        self.assertEqual((part, actual["predicted"], actual["riskScore"]), ("accumulator", "observe", 0.0))
                        continue
                    self.assertEqual(actual["predicted"], expected["predicted"])
                    risk = (expected.get("probabilities") or {}).get("risk", float(expected["predicted"] == "risk"))
                    self.assertAlmostEqual(actual["riskScore"], round(risk_score(part, expected["health"], risk), 4))
                    for key in ("rulCycles", "rulLowerCycles", "rulPfCycles"):
                        if expected.get(key) is not None:
                            self.assertEqual(actual.get(key), expected[key])
        self.assertGreater(held_seen, 0, "보류 구간 사이클이 표본에 포함되어야 한다")

    def test_feed_falls_back_to_labels_without_the_result_file(self):
        with mock.patch.object(model_feed, "REFERENCE_FILE", Path(tempfile.gettempdir()) / "gorosteel-missing.json"):
            fallback = json.loads(model_feed_json())
        self.assertEqual((fallback["version"], fallback["judgment"]), ("uci-label-v0", "uci-label"))


if __name__ == "__main__":
    unittest.main()
