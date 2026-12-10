import json
import sqlite3
import unittest
from contextlib import closing

from app.db import SCHEMA
from app.services.diagnosis_store import store_run_diagnoses
from app.services.model_feed import judge_cycle, risk_score

NORMAL_LABELS = {"cooler": 100, "valve": 100, "pump": 0, "accumulator": 130}


def reading(predicted, health, probabilities, **extra):
    return {"version": "test", "predicted": predicted, "health": health, "probabilities": probabilities, **extra}


class JudgeCycleTest(unittest.TestCase):
    def models(self, cooler="normal", accumulator="normal"):
        cooler_risk = 1.0 if cooler == "risk" else 0.0
        return {
            "cooler": reading(cooler, 1 - cooler_risk, {"normal": 1 - cooler_risk, "caution": 0.0, "risk": cooler_risk}),
            "valve": reading("normal", 1.0, {"normal": 1.0, "observe": 0.0, "caution": 0.0, "risk": 0.0}),
            "pump": reading("caution", 0.6, {"normal": 0.0, "caution": 0.8, "risk": 0.2},
                            rul={"rulCycles": 20.0, "rulLowerCycles": 1.0, "rulPfCycles": 41.0}),
            "accumulator": reading(accumulator, 0.5, {"normal": 0.0, "observe": 0.0, "caution": 0.4, "risk": 0.6},
                                   rul={"rulLowerCycles": 3.0}),
        }

    def test_screen_judgment_is_the_model_and_label_is_kept_for_comparison(self):
        judged = judge_cycle(NORMAL_LABELS, self.models(accumulator="risk"))
        pump = judged["pump"]
        self.assertEqual((pump["predicted"], pump["label"], pump["labelSeverity"]), ("caution", 0, "normal"))
        self.assertEqual((pump["rulCycles"], pump["rulPfCycles"]), (20.0, 41.0))
        self.assertTrue(judged["accumulator"]["lowConfidence"])
        self.assertNotIn("lowConfidence", pump)

    def test_risk_score_rank_and_inspection_recommendation(self):
        judged = judge_cycle(NORMAL_LABELS, self.models(accumulator="risk"))
        self.assertAlmostEqual(judged["pump"]["riskScore"], round(risk_score("pump", 0.6, 0.2), 4))
        self.assertAlmostEqual(judged["pump"]["riskScore"], 4 * (0.6 * 0.4 + 0.4 * 0.2))
        self.assertEqual([part for part, value in sorted(judged.items(), key=lambda item: item[1]["rank"])][:2],
                         ["accumulator", "pump"])  # accumulator risk outranks pump caution
        self.assertTrue(judged["accumulator"]["inspectionRecommended"])
        self.assertFalse(judged["pump"]["inspectionRecommended"])

    def test_accumulator_is_held_while_cooler_is_predicted_at_risk(self):
        judged = judge_cycle({**NORMAL_LABELS, "cooler": 3}, self.models(cooler="risk", accumulator="risk"))
        accumulator = judged["accumulator"]
        self.assertTrue(accumulator["held"])
        self.assertEqual(accumulator["predicted"], "observe")
        self.assertEqual(accumulator["riskScore"], 0.0)
        self.assertFalse(accumulator["inspectionRecommended"])
        self.assertNotIn("rulLowerCycles", accumulator)
        # Cooler risk (score 1.0) outranks pump caution (score 1.28): urgency first, then risk score.
        self.assertLess(judged["cooler"]["riskScore"], judged["pump"]["riskScore"])
        self.assertEqual((judged["cooler"]["rank"], judged["pump"]["rank"]), (1, 2))

    def test_missing_model_results_fall_back_to_labels(self):
        judged = judge_cycle({**NORMAL_LABELS, "valve": 90}, {})
        self.assertEqual(judged["valve"]["predicted"], "observe")
        self.assertNotIn("riskScore", judged["valve"])


class DiagnosisStoreTest(unittest.TestCase):
    def test_observations_are_saved_per_cycle_and_component_and_trimmed_on_rewind(self):
        judged = judge_cycle(NORMAL_LABELS, JudgeCycleTest().models())
        payload = {"modelVersion": "model-test", "observations": [
            {"cycle": cycle, "source": cycle * 10, "models": judged} for cycle in (1, 2, 3)]}
        with closing(sqlite3.connect(":memory:")) as connection:
            connection.executescript(SCHEMA)
            connection.execute(
                "INSERT INTO maintenance_runs (id, status, seed, started_at, payload, created_at, updated_at) "
                "VALUES ('run', 'RUNNING', 1, 1, '{}', 1, 1)")
            self.assertEqual(store_run_diagnoses(connection, "run", payload, 100), 12)
            row = connection.execute(
                "SELECT source_cycle, predicted, label, probabilities_json, risk_score, rank "
                "FROM diagnoses WHERE cycle = 2 AND component = 'pump'").fetchone()
            self.assertEqual(row[:3], (21, "caution", 0))
            self.assertEqual(json.loads(row[3])["caution"], 0.8)
            self.assertEqual(row[5], judged["pump"]["rank"])

            store_run_diagnoses(connection, "run", {**payload, "observations": payload["observations"][:2]}, 200)
            self.assertEqual(connection.execute("SELECT COUNT(*), MAX(recorded_at) FROM diagnoses").fetchone(), (8, 100))

            changed = json.loads(json.dumps(payload))
            changed["observations"] = changed["observations"][:2]
            changed["observations"][1]["models"]["pump"]["health"] = 0.8
            changed["observations"][1]["models"]["pump"]["riskScore"] = 0.7
            store_run_diagnoses(connection, "run", changed, 300)
            updated = connection.execute(
                "SELECT health, risk_score, recorded_at FROM diagnoses WHERE cycle = 2 AND component = 'pump'"
            ).fetchone()
            self.assertEqual(updated, (0.8, 0.7, 300))
            unchanged = connection.execute(
                "SELECT recorded_at FROM diagnoses WHERE cycle = 1 AND component = 'pump'"
            ).fetchone()
            self.assertEqual(unchanged[0], 100)


if __name__ == "__main__":
    unittest.main()
