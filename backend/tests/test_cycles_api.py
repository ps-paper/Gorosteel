"""12/12 최종 점검: 사이클 목록·한 사이클 진단(FR-01·02~06·11)과 모델 정보(FR-12) API.

예전 /api/cycles/{cycle}/diagnosis는 1500번만 돌려주는 예시(영어 오류)였다. 화면 피드와 같은 계산으로 바꿨다.
"""
import json
import unittest
from unittest import mock

from fastapi import HTTPException

import app.main as main
from app.routers import cycles
from app.services import model_feed


class CycleApiTest(unittest.TestCase):
    def test_list_has_every_cycle_and_filters_stable(self):
        everything = cycles.cycles(stable_only=False, offset=0, limit=2205)
        self.assertEqual(everything["total"], 2205)
        self.assertEqual(everything["items"][0], {"cycle": 0, "sourceCycle": 1, "stable": everything["items"][0]["stable"]})
        stable = cycles.cycles(stable_only=True, offset=0, limit=2205)
        self.assertTrue(0 < stable["total"] < 2205)
        self.assertTrue(all(item["stable"] for item in stable["items"]))
        self.assertEqual(len(cycles.cycles(stable_only=False, offset=2200, limit=100)["items"]), 5)

    def test_diagnosis_matches_the_screen_feed(self):
        feed = {row["sourceCycle"]: row["components"] for row in json.loads(model_feed.model_feed_json())["cycles"]}
        for cycle in (0, 213, 1700, 2204):
            result = cycles.diagnosis(cycle)
            self.assertEqual((result["cycle"], result["sourceCycle"]), (cycle, cycle + 1))
            screen = feed[cycle + 1]
            self.assertEqual(set(result["components"]), {"cooler", "valve", "pump", "accumulator"})
            for part, component in result["components"].items():
                for key in ("predicted", "health", "probabilities", "riskScore", "rank", "inspectionRecommended"):
                    self.assertEqual(component.get(key), screen[part].get(key), (cycle, part, key))
                self.assertLessEqual(len(component["evidenceTop"]), 5)
                self.assertNotIn("reference", component)
            self.assertEqual([result["components"][p]["rank"] for p in result["inspectionOrder"]], [1, 2, 3, 4])

    def test_missing_cycle_and_missing_model_are_korean_errors(self):
        for cycle in (-1, 2205):
            with self.assertRaises(HTTPException) as missing:
                cycles.diagnosis(cycle)
            self.assertEqual(missing.exception.status_code, 404)
            self.assertIn("없습니다", missing.exception.detail)
        with mock.patch.object(model_feed, "_cached_reference", return_value=(None, {})):
            with self.assertRaises(HTTPException) as unavailable:
                cycles.diagnosis(10)
        self.assertEqual(unavailable.exception.status_code, 503)
        self.assertIn("모델 결과 파일", unavailable.exception.detail)

    def test_models_endpoint_reports_version_and_block_cv_f1(self):
        info = main.models()
        self.assertEqual(info["version"], info["feedVersion"])
        self.assertTrue(info["matchesFeed"])
        self.assertEqual(set(info["evaluation"]["blockCvMacroF1"]), {"cooler", "valve", "pump", "accumulator"})
        self.assertEqual(set(info["components"]["pump"]), {"classifier", "health"})
        with mock.patch.object(main, "model_info", return_value=None):
            with self.assertRaises(HTTPException) as missing:
                main.models()
        self.assertEqual(missing.exception.status_code, 503)


if __name__ == "__main__":
    unittest.main()
