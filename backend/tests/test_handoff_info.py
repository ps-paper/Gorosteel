import json
import tempfile
import unittest
from pathlib import Path

from app.services.handoff_info import HANDOFF_MANIFEST, handoff_summary


class HandoffSummaryTest(unittest.TestCase):
    def write(self, folder, manifest):
        path = Path(folder) / "manifest.json"
        path.write_text(json.dumps(manifest), encoding="utf-8")
        return path

    def test_summary_reports_version_counts_and_feed_match(self):
        with tempfile.TemporaryDirectory() as folder:
            path = self.write(folder, {
                "createdAt": "2026-12-08T02:00:34",
                "evaluation": {"modelVersion": "v-test"},
                "files": {"a.joblib": {}, "b.joblib": {}},
                "inputColumns": ["x", "y", "z"],
            })
            summary = handoff_summary("v-test", path)
            self.assertEqual(summary["version"], "v-test")
            self.assertEqual(summary["models"], 2)
            self.assertEqual(summary["inputColumns"], 3)
            self.assertEqual(len(summary["manifestSha256"]), 12)
            self.assertTrue(summary["matchesFeed"])
            self.assertFalse(handoff_summary("other", path)["matchesFeed"])

    def test_missing_or_broken_manifest_gives_none(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertIsNone(handoff_summary("v", Path(folder) / "none.json"))
            broken = Path(folder) / "manifest.json"
            broken.write_text("{not json", encoding="utf-8")
            self.assertIsNone(handoff_summary("v", broken))

    def test_committed_handoff_matches_screen_feed(self):
        feed = json.loads((HANDOFF_MANIFEST.parent.parent / "uci-lda-health.json").read_text(encoding="utf-8"))
        summary = handoff_summary(feed["version"])
        self.assertEqual(summary["models"], 8)
        self.assertEqual(summary["inputColumns"], 415)
        self.assertTrue(summary["matchesFeed"])


if __name__ == "__main__":
    unittest.main()
