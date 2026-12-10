import json
import unittest

from fastapi import HTTPException

from app.config import PF_CURVES_FILE
from app.routers.scenarios import get_scenario_rul, get_scenarios
from app.services.scenarios import detection_step


class ScenarioTest(unittest.TestCase):
    def test_list_follows_dr08_counts_and_time_direction(self):
        scenarios = get_scenarios()
        counts = {part: sum(item["component"] == part for item in scenarios) for part in ("valve", "pump", "accumulator")}
        self.assertEqual(counts, {"valve": 36, "pump": 12, "accumulator": 3})
        pump = next(item for item in scenarios if item["id"] == "pump-0")
        self.assertEqual((pump["timeDirection"], pump["pseudoTrajectory"], pump["sourceCycleStart"]), ("reverse", True, 2205))
        self.assertEqual(get_scenarios("accumulator")[0]["timeDirection"], "forward")

    def test_rul_matches_the_pf_curve_file_at_every_step(self):
        curves = json.loads(PF_CURVES_FILE.read_text(encoding="utf-8"))["components"]
        for part in ("pump", "valve"):
            for trajectory in curves[part]["trajectories"]:
                for step in range(len(trajectory["sourceCycles"])):
                    result = get_scenario_rul(f"{part}-{trajectory['trajectory']}", step)
                    self.assertEqual(result["rulCycles"], trajectory["rulPred"][step])
                    detected = trajectory["detected"]
                    self.assertEqual(result["detectedStep"], detected if detected is not None and detected <= step else None)

    def test_hand_calculation_and_inspection_interval(self):
        result = get_scenario_rul("valve-0", 30)
        self.assertEqual((result["detectedStep"], result["pfMeanCycles"], result["rulCycles"]), (25, 20.0, 15.0))  # 20 - (30 - 25)
        self.assertEqual(len(result["health"]), 31)
        self.assertTrue(result["shortenInspection"])          # 20 / 2 = 10 < 14
        self.assertFalse(get_scenario_rul("pump-0", 0)["shortenInspection"])  # 41 / 2 = 20.5
        before = get_scenario_rul("valve-0", 3)
        self.assertIsNone(before["rulCycles"])
        self.assertIn("이상 남음", before["rulText"])

    def test_accumulator_curve_is_reference_only(self):
        result = get_scenario_rul("accumulator-0", 400)
        self.assertIsNone(result["rulCycles"])
        self.assertIn("검증 기준 미달", result["holdReason"])

    def test_errors(self):
        with self.assertRaises(HTTPException) as missing:
            get_scenario_rul("cooler-0", 0)
        self.assertEqual(missing.exception.status_code, 404)
        with self.assertRaises(HTTPException) as outside:
            get_scenario_rul("valve-0", 49)
        self.assertEqual(outside.exception.status_code, 422)

    def test_detection_needs_five_consecutive_cycles_below_p(self):
        health = [1, 0.7, 0.7, 0.7, 0.7, 0.9, 0.7, 0.7, 0.7, 0.7, 0.7]
        self.assertIsNone(detection_step(health, 0.8, 9))
        self.assertEqual(detection_step(health, 0.8, 10), 10)


if __name__ == "__main__":
    unittest.main()
