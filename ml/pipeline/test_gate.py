"""게이트 규칙 시험: python -m unittest ml.pipeline.test_gate (학습 없이 단계 파일만 꾸며서 확인)."""
import json
import tempfile
import unittest
import warnings
from pathlib import Path

from ml.pipeline.steps import _check_cycles, _summarize_warnings, deploy, gate


# 시험용 가짜 평가 결과: 부품마다 새 블록 F1과 처음 보는 등급 목록.
def metrics(f1=1.0, unseen=()):
    return {"macroF1": f1, "healthMae": 0.02, "unseenGrades": list(unseen)}


class GateTest(unittest.TestCase):
    def run_gate(self, blocks, quality_passed=True, components=None, evaluated=True):
        directory = Path(tempfile.mkdtemp())
        files = {
            "run.json": {"runId": "test", "blocks": blocks, "corrupt": None},
            "quality.json": {"passed": quality_passed, "problems": [] if quality_passed else ["결측"]},
            "evaluation.json": {"evaluated": evaluated, "components": components or {
                "cooler": metrics(), "valve": metrics(), "pump": metrics(), "accumulator": metrics(0.58)},
                **({} if evaluated else {"reason": "학습할 이전 블록이 없음 (블록 1)"})},
        }
        for name, value in files.items():
            (directory / name).write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        return directory, gate(directory)

    def test_full_data_passing_gate_deploys_and_accumulator_is_only_noted(self):
        _, result = self.run_gate(5)
        self.assertEqual((result["passed"], result["deploy"]), (True, True))
        self.assertTrue(any("accumulator" in note for note in result["notes"]))

    def test_partial_data_is_evaluated_but_not_deployed(self):
        directory, result = self.run_gate(3)
        self.assertEqual((result["passed"], result["deploy"]), (True, False))
        self.assertEqual(deploy(directory)["deployed"], False)

    def test_unseen_grade_or_low_f1_blocks_deploy(self):
        _, unseen = self.run_gate(5, components={"cooler": metrics(0.9, [20]), "valve": metrics(), "pump": metrics(),
                                                 "accumulator": metrics(0.1, [90])})
        self.assertFalse(unseen["deploy"])
        self.assertEqual(len(unseen["reasons"]), 1)
        _, low = self.run_gate(5, components={"cooler": metrics(), "valve": metrics(0.5), "pump": metrics(),
                                              "accumulator": metrics()})
        self.assertIn("valve", low["reasons"][0])

    def test_quality_failure_and_first_block_never_deploy(self):
        _, bad = self.run_gate(5, quality_passed=False, evaluated=False)
        self.assertEqual(bad["reasons"], ["품질: 결측"])
        _, first = self.run_gate(1, evaluated=False)
        self.assertFalse(first["passed"])


class FeedCheckTest(unittest.TestCase):
    """배포 전 결과 파일 사이클 검사와 학습 경고 기록 (PR #44 리뷰 후속)."""

    def rows(self, cycles):
        return [{"sourceCycle": cycle, "components": {}} for cycle in cycles]

    def test_complete_ordered_cycles_pass(self):
        _check_cycles(self.rows(range(1, 6)), 5)

    def test_duplicated_missing_outside_or_shuffled_cycles_fail(self):
        for cycles, words in (([1, 2, 2, 4, 5], "중복"), ([1, 2, 3, 4, 6], "범위"), ([0, 1, 2, 3, 4], "범위"),
                              ([2, 1, 3, 4, 5], "순서"), ([1, 2, "3", 4, 5], "정수")):
            with self.subTest(cycles=cycles), self.assertRaisesRegex(ValueError, words):
                _check_cycles(self.rows(cycles), 5)

    def test_warnings_are_counted_not_hidden(self):
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            for _ in range(3):
                warnings.warn("Variables are collinear", UserWarning)
            warnings.warn("other", RuntimeWarning)
        summary = _summarize_warnings(caught)
        self.assertIn({"category": "UserWarning", "message": "Variables are collinear", "count": 3}, summary)
        self.assertEqual(len(summary), 2)


if __name__ == "__main__":
    unittest.main()
