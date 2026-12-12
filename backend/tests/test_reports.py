import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi import HTTPException

import app.db as db
from app.routers import maintenance, reports
from app.services import report as report_service

MAIL_ENV = {"GOROSTEEL_SMTP_HOST": "smtp.example.test", "GOROSTEEL_SMTP_PORT": "587", "GOROSTEEL_SMTP_USER": "bot@example.test",
            "GOROSTEEL_SMTP_PASSWORD": "secret-password", "GOROSTEEL_REPORT_TO": "leader@example.test,member@example.test",
            "GOROSTEEL_PUBLIC_URL": "https://gorosteel.example.test/"}


def models(valve_rul=8.0):
    return {
        "cooler": {"predicted": "normal", "health": 0.98, "riskScore": 0.1, "rank": 3, "label": 100, "labelSeverity": "normal"},
        "valve": {"predicted": "caution", "health": 0.55, "riskScore": 1.2, "rank": 2, "rulValidated": True, "rulPfCycles": 20.0,
                  "rulCycles": valve_rul, "rulLowerCycles": max(0.0, valve_rul - 6), "label": 80, "labelSeverity": "caution"},
        "pump": {"predicted": "caution", "health": 0.6, "riskScore": 2.0, "rank": 1, "rulValidated": True, "rulPfCycles": 41.0,
                 "rulCycles": 30.0, "rulLowerCycles": 24.0, "label": 1, "labelSeverity": "caution"},
        "accumulator": {"predicted": "observe", "health": 0.2, "riskScore": 0.0, "rank": 4, "held": True, "lowConfidence": True},
    }


def run(cycle=4, next_inspection=14, **kwargs):
    return {"id": "r1", "status": "RUNNING", "seed": 2, "startedAt": 1, "modelVersion": "model-test", "policyVersion": "v9.0",
            "nextInspection": next_inspection,
            "observations": [{"cycle": c, "source": 1700, "models": models(**kwargs)} for c in range(1, cycle + 1)]}


class FakeSMTP:
    sent = []

    def __init__(self, host, port, timeout):
        self.host = host

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def starttls(self, context):
        pass

    def login(self, user, password):
        pass

    def send_message(self, message):
        FakeSMTP.sent.append(message)


class ReportTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = mock.patch.object(db, "MAINTENANCE_DB", Path(self.tmp.name) / "test.db")
        self.db.start()
        db.initialize_maintenance_db()
        FakeSMTP.sent = []

    def tearDown(self):
        self.db.stop()
        self.tmp.cleanup()

    def test_order_badges_and_rul_text_follow_fr26_to_29(self):
        report = report_service.build_report("r1", run(cycle=4))   # 10 days to the next inspection
        self.assertEqual(report["daysLeft"], 10)
        order = [item["component"] for item in report["components"]]
        # Valve RUL 8 <= 10 days comes first although pump has the higher risk score; held accumulator is last.
        self.assertEqual(order, ["valve", "pump", "cooler", "accumulator"])
        valve, pump, cooler, accumulator = report["components"]
        self.assertTrue(valve["failsBeforeInspection"] and valve["shortenInspection"])
        self.assertFalse(pump["failsBeforeInspection"] or pump["shortenInspection"])
        self.assertEqual((pump["rulText"], pump["dashboardRank"], pump["reportRank"]), ("30일", 1, 2))
        self.assertIn("검증 불가", cooler["rulText"])
        self.assertTrue(accumulator["rulText"].startswith("보류"))
        self.assertEqual(len(valve["evidence"]), 3)               # top 3 sensors from the result file, source cycle 1701
        shares = [entry["share"] for entry in valve["evidence"]]   # % of the LDA score gap, largest first
        self.assertTrue(shares == sorted(shares, reverse=True) and 0 < sum(shares) <= 100)
        self.assertEqual(valve["link"], "/equipment/valve")

    def test_evidence_shows_korean_sensor_names_in_mail(self):
        # 12/13: 메일 판단 근거에 'TS4'만 쓰면 정비원이 모른다 → '온도 4 (TS4) 32%'처럼 한글 이름 + 코드.
        from app.services.model_feed import sensor_label
        self.assertEqual(sensor_label("TS4"), "온도 4 (TS4)")
        self.assertEqual(sensor_label("PS1_std"), "시스템 압력 (PS1_std)")
        self.assertEqual(sensor_label("other"), "기타 센서")
        report = report_service.build_report("r1", run(cycle=4))
        evidence = report["components"][0]["evidence"]
        self.assertTrue(all(entry["label"] == sensor_label(entry["sensor"]) for entry in evidence))
        self.assertTrue(all(entry["sensor"] != "other" for entry in evidence))
        _, text, body_html = report_service.render_mail(report)
        first = evidence[0]
        self.assertIn(f"{first['label']} {first['share']}%", text)
        self.assertIn(f"{first['label']} {first['share']}%", body_html)

    def test_screen_order_is_used_as_is_method_a(self):
        # 12/12 방법 A: 화면이 보낸 점검 순서를 그대로 쓴다 (리포트 1순위 = 화면 1순위).
        payload = {**run(cycle=4), "screenOrder": ["pump", "accumulator", "valve", "cooler"]}
        report = report_service.build_report("r1", payload)
        self.assertEqual([item["component"] for item in report["components"]], ["pump", "accumulator", "valve", "cooler"])
        self.assertEqual([item["reportRank"] for item in report["components"]], [1, 2, 3, 4])
        self.assertIn("화면 점검 순위", report["orderRule"])
        self.assertTrue(report["components"][2]["failsBeforeInspection"])   # 배지는 그대로 남는다

    def test_invalid_screen_order_falls_back_to_fr27(self):
        for bad in (["pump", "valve"], ["pump", "pump", "valve", "cooler"], ["pump", "valve", "cooler", "x"], "pump"):
            report = report_service.build_report("r1", {**run(cycle=4), "screenOrder": bad})
            self.assertEqual([item["component"] for item in report["components"]], ["valve", "pump", "cooler", "accumulator"])

    def test_normal_part_before_p_detection(self):
        payload = run()
        reading = payload["observations"][-1]["models"]["pump"]
        reading.update(predicted="normal")
        reading.pop("rulCycles")
        self.assertEqual(next(item for item in report_service.build_report("r1", payload)["components"]
                              if item["component"] == "pump")["rulText"], "P-F 간격(41일) 이상 남음")

    def test_spare_line_lists_orders_not_yet_arrived_fr36(self):
        payload = run(cycle=30)
        payload["regularOrders"] = [
            {"partId": "accumulator-charging-kit", "name": "축압기 질소 충전·측정 키트", "unit": "세트", "qty": 1, "arrivalCycle": 35},
            {"partId": "accumulator-charging-kit", "name": "축압기 질소 충전·측정 키트", "unit": "세트", "qty": 1, "arrivalCycle": 35},
            {"partId": "valve-kit", "name": "비례 방향 제어 밸브", "unit": "개", "qty": 1, "arrivalCycle": 21},   # already arrived
        ]
        payload["partWaits"] = [{"part": "accumulator", "partIds": ["accumulator-charging-kit"], "from": 28, "arrivalCycle": 35}]
        report = report_service.build_report("r1", payload)
        self.assertEqual([(item["partId"], item["qty"], item["waiting"]) for item in report["spareParts"]],
                         [("accumulator-charging-kit", 2, True)])
        self.assertEqual(report["spareLine"], "준비할 예비품(가상): 축압기 질소 충전·측정 키트 2세트 · 35일째 도착 예정 [부품 대기]")
        subject, text, body = report_service.render_mail(report)
        self.assertIn(report["spareLine"], text)
        self.assertIn("35일째 도착 예정", body)

    def test_spare_line_without_pending_orders(self):
        report = report_service.build_report("r1", run(cycle=4))
        self.assertEqual((report["spareParts"], report["spareLine"]), ([], "준비할 예비품(가상): 도착 대기 중인 발주 없음"))

    def test_preview_uses_the_latest_saved_run_and_404_without_one(self):
        with self.assertRaises(HTTPException) as empty:
            reports.preview()
        self.assertEqual(empty.exception.status_code, 404)
        maintenance.create_run(run(cycle=4))
        self.assertEqual(reports.preview()["cycle"], 4)

    def test_old_12_minute_runs_are_skipped(self):
        maintenance.create_run(run(cycle=4))
        old = {**run(cycle=124, next_inspection=1680), "id": "old", "policyVersion": "v7.0",
               "timing": {"cyclesPerDay": 120, "minutesPerCycle": 12, "inspectionCycle": 1680}}
        maintenance.create_run(old)                               # saved last, but not day-based
        self.assertEqual(reports.preview()["runId"], "r1")
        with self.assertRaises(HTTPException) as refused:
            reports.preview("old")
        self.assertEqual(refused.exception.status_code, 404)

    def test_runs_without_model_readings_are_skipped_and_refused(self):
        maintenance.create_run(run(cycle=4))
        blank = {**run(cycle=6), "id": "blank", "modelVersion": None,
                 "observations": [{"cycle": c, "source": 1700, "models": {}} for c in range(1, 7)]}
        maintenance.create_run(blank)                             # saved last, but the model file was not loaded
        preview = reports.preview()
        self.assertEqual((preview["runId"], len(preview["components"])), ("r1", 4))
        with self.assertRaises(HTTPException) as refused:
            reports.preview("blank")
        self.assertEqual(refused.exception.status_code, 404)
        self.assertIn("모델 판정이 없어", refused.exception.detail)

    def test_preview_carries_the_mail_subject(self):
        maintenance.create_run(run(cycle=4))
        self.assertEqual(reports.preview()["mailSubject"], "[고로쇠] 2주 점검 리포트 · 가상 운전 4일째 · 다음 점검 14일째")

    def test_preview_and_send_use_the_run_the_screen_sends_even_if_not_saved(self):
        # 12/12: the screen's run was never saved (sync timed out) -> "가상 운전 기록을 찾을 수 없습니다".
        screen = run(cycle=9)
        preview = reports.preview_run(reports.ReportInput(runId="r1", run=screen))
        self.assertEqual((preview["runId"], preview["cycle"], preview["daysLeft"]), ("r1", 9, 5))
        with self.assertRaises(HTTPException) as missing:              # the saved-run path still says not found
            reports.preview("r1")
        self.assertEqual(missing.exception.status_code, 404)
        with mock.patch.dict(os.environ, MAIL_ENV), mock.patch.object(report_service.smtplib, "SMTP", FakeSMTP):
            result = reports.send(reports.ReportInput(runId="r1", run=screen))
        self.assertTrue(result["success"])
        self.assertEqual((reports.history()[0]["runId"], reports.history()[0]["cycle"]), ("r1", 9))
        old = {**screen, "timing": {"cyclesPerDay": 120}}
        with self.assertRaises(HTTPException) as refused:
            reports.preview_run(reports.ReportInput(run=old))
        self.assertIn("이전 정책", refused.exception.detail)
        with self.assertRaises(HTTPException) as blank:
            reports.preview_run(reports.ReportInput(run={**screen, "observations": []}))
        self.assertEqual(blank.exception.status_code, 404)

    def test_mail_carries_the_screen_spare_decisions(self):
        spare = {"name": "축압기 질소 충전·측정 키트 <공구>", "partNo": "GS-ACC-CK-01", "decision": "review",
                 "action": "검토 필요 · 지금 주문해도 늦음", "detail": "보유 0세트로 1세트 부족합니다."}
        preview = reports.preview_run(reports.ReportInput(run=run(cycle=4), spares=[spare]))
        self.assertEqual(preview["spareDecisions"][0]["decision"], "review")
        _, text, body = report_service.render_mail(preview)
        self.assertIn("예비품 발주 판단(가상 재고):\n- [검토] 축압기 질소 충전·측정 키트 <공구> — 검토 필요 · 지금 주문해도 늦음. 보유 0세트로", text)
        self.assertIn("&lt;공구&gt;", body)                                   # escaped in HTML
        self.assertNotIn("<공구>", body)
        empty = reports.preview_run(reports.ReportInput(run=run(cycle=4), spares=[]))
        self.assertIn("다음 점검에 필요한 예비품 없음", report_service.render_mail(empty)[1])
        plain = reports.preview_run(reports.ReportInput(run=run(cycle=4)))  # e.g. auto send: no screen, no section
        self.assertNotIn("spareDecisions", plain)
        self.assertNotIn("예비품 발주 판단", report_service.render_mail(plain)[1])
        with mock.patch.dict(os.environ, MAIL_ENV), mock.patch.object(report_service.smtplib, "SMTP", FakeSMTP):
            reports.send(reports.ReportInput(run=run(cycle=4), spares=[spare]))
        self.assertIn("[검토] 축압기", FakeSMTP.sent[0].get_body(("plain",)).get_content())

    def test_send_without_mail_settings_is_502_and_recorded(self):
        maintenance.create_run(run())
        with mock.patch.dict(os.environ, {}, clear=False):
            for key in MAIL_ENV:
                os.environ.pop(key, None)
            with self.assertRaises(HTTPException) as failed:
                reports.send()
        self.assertEqual(failed.exception.status_code, 502)
        self.assertIn("메일 설정이 없습니다", failed.exception.detail)
        self.assertEqual(reports.history()[0]["success"], False)

    def test_send_delivers_to_configured_team_addresses_only_and_masks_history(self):
        maintenance.create_run(run())
        with mock.patch.dict(os.environ, MAIL_ENV), mock.patch.object(report_service.smtplib, "SMTP", FakeSMTP):
            result = reports.send(reports.ReportInput(runId="r1"))
        self.assertTrue(result["success"])
        message = FakeSMTP.sent[0]
        self.assertEqual(message["To"], "leader@example.test, member@example.test")
        body = message.get_body(("plain",)).get_content()
        self.assertIn("1. 제어 밸브", body)
        self.assertIn("https://gorosteel.example.test/equipment/valve", body)
        self.assertNotIn("secret-password", message.as_string())
        entry = reports.history()[0]
        self.assertEqual((entry["success"], entry["recipients"]), (True, ["le***@example.test", "me***@example.test"]))

    def test_auto_send_once_per_inspection_window(self):
        env = {**MAIL_ENV, "GOROSTEEL_REPORT_AUTO_DAYS": "3"}
        sync = mock.patch.object(report_service.threading, "Thread",
                                 lambda target, daemon: mock.Mock(start=target))
        with mock.patch.dict(os.environ, env), mock.patch.object(report_service.smtplib, "SMTP", FakeSMTP), sync:
            maintenance.create_run(run(cycle=10))                  # 4 days before: not yet
            self.assertEqual(reports.history(), [])
            maintenance.update_run("r1", run(cycle=11))            # 3 days before: send
            maintenance.update_run("r1", run(cycle=12))            # same inspection: no duplicate
        history = reports.history()
        self.assertEqual([(item["trigger"], item["success"], item["nextInspection"]) for item in history], [("auto", True, 14)])
        self.assertEqual(len(FakeSMTP.sent), 1)


if __name__ == "__main__":
    unittest.main()
