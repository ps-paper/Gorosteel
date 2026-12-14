"""12/12 최종 점검: 모델 순위(피드 rank)와 화면 순서가 없을 때의 2주 리포트 순서를 전체 2,205 사이클로 확인한다.

화면이 점검 순서(screenOrder)를 보내면 리포트는 그 순서를 그대로 쓴다(방법 A, test_reports). 여기서는 화면 순서가 없는
옛 기록의 대체 규칙과, 화면 순서의 뒤쪽(경보 없는 부품)이 쓰는 모델 순위를 시험한다.

발표 자료(순위 규칙 D14)의 두 문장을 그대로 시험한다.
1. 보류 중 축압기는 맨 뒤 — 판정 보류(D12)된 축압기는 대시보드 4순위다.
2. 리포트 1순위 = 화면 1순위 — 점검 전 고장 예상 부품이 없으면 리포트 순서가 대시보드 순위와 같다.
   점검 전 고장 예상 부품(FR-27)이 있으면 그 부품들이 먼저 오고, 나머지는 대시보드 순위를 따른다.
"""
import json
import unittest

from app.services.model_feed import model_feed_json
from app.services.report import build_report


def feed_cycles():
    return json.loads(model_feed_json())["cycles"]


def report_for(components, next_inspection=14):
    payload = {"id": "r1", "nextInspection": next_inspection,
               "observations": [{"cycle": 1, "source": 0, "models": components}]}
    return build_report("r1", payload)


class RankConsistencyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cycles = feed_cycles()

    def test_feed_covers_every_uci_cycle(self):
        self.assertEqual(len(self.cycles), 2205)

    def test_held_accumulator_is_always_last_on_the_dashboard(self):
        held = [cycle for cycle in self.cycles if cycle["components"]["accumulator"].get("held")]
        self.assertGreater(len(held), 0)
        for cycle in held:
            with self.subTest(sourceCycle=cycle["sourceCycle"]):
                self.assertEqual(cycle["components"]["accumulator"]["rank"], 4)

    def test_report_order_follows_dashboard_rank(self):
        compared = 0
        for cycle in self.cycles:
            components = cycle["components"]
            parts = report_for(components)["components"]
            urgent = [item["component"] for item in parts if item["failsBeforeInspection"]]
            rest = [item["component"] for item in parts if not item["failsBeforeInspection"]]
            dashboard = sorted(components, key=lambda part: components[part]["rank"])
            with self.subTest(sourceCycle=cycle["sourceCycle"]):
                # 점검 전 고장 예상 부품이 맨 위, 그 안에서도 나머지에서도 대시보드 순위 순서.
                self.assertEqual([item["component"] for item in parts], urgent + rest)
                self.assertEqual(urgent, [part for part in dashboard if part in urgent])
                self.assertEqual(rest, [part for part in dashboard if part in rest])
                if not urgent:
                    compared += 1
                    self.assertEqual(parts[0]["component"], dashboard[0])
                    self.assertEqual([item["reportRank"] for item in parts], [components[p]["rank"] for p in dashboard])
        self.assertGreater(compared, 0)


if __name__ == "__main__":
    unittest.main()
