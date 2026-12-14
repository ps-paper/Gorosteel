"""FR-26~30: 2주 점검 리포트 (미리보기·메일 발송·발송 이력).

리포트 값은 "같은 시점의 대시보드 값"이어야 한다(FR-26). 그래서 백엔드가 따로 다시 판정하지 않고, 프론트가 저장한
가상 운전 기록(maintenance_runs.payload)의 마지막 관측 사이클 값(모델 판정·건강 지수·위험 점수·이력 RUL D14)을 그대로 쓴다.
판단 근거 상위 3개만 같은 원본 사이클의 결과 파일 설명값에서 가져온다.

리포트 순서(FR-27, 12/12 방법 A): 화면이 운전 기록에 실어 보낸 점검 순서(screenOrder)를 그대로 쓴다. 화면 순서 =
대시보드 점검 순위(경보 부품: 위험 → 즉시 정비할 주의 → 정기점검 연계 → 작업자 보류, 같은 묶음은 위험 점수 순) 다음에
경보 없는 부품을 모델 순위(긴급도 → 판정 보류는 맨 뒤 → 위험 점수)로. 그래서 리포트 1순위 = 화면 1순위다.
화면 순서가 없는 옛 기록은 ① 다음 점검 전 고장 예상 부품(RUL ≤ 남은 일수) 먼저, ② 나머지는 모델 순위로 정한다.
주기 단축 권장(FR-29): 평균 P-F 간격 ÷ 2 < 점검 주기(14일)인 부품 (현재 밸브 20 ÷ 2 = 10일).

메일 계정은 환경 변수(.env)에만 둔다(NFR-11). 수신자는 설정된 팀원 주소만 쓰고, 요청 본문으로 받지 않는다.
"""
import html
import json
import os
import re
import smtplib
import ssl
import threading
import logging
from email.message import EmailMessage
from time import time_ns

from app.config import INSPECTION_INTERVAL_CYCLES
from app.db import maintenance_connection
from app.services.model_feed import sensor_label, top_evidence

logger = logging.getLogger(__name__)
COMPONENTS = ("cooler", "valve", "pump", "accumulator")
NAMES = {"cooler": "냉각기", "valve": "제어 밸브", "pump": "유압 펌프", "accumulator": "축압기"}
STATE_TEXT = {"normal": "정상", "observe": "관찰", "caution": "주의", "risk": "위험"}
DISCLAIMER = "UCI 실험 장치 데이터 기반, 실제 설비 검증 전"
DAY_NOTE = "잔여 수명은 1 Cycle = 하루 1회 측정을 가정한 가상 일수입니다 (D13)"


# 리포트를 만들 기록이 없거나 판정이 비어 있을 때 → API에서 404.
class ReportUnavailable(Exception):
    pass


# 메일 설정 누락·SMTP 실패 → API에서 502. 메시지에 계정 정보를 넣지 않는다.
class MailError(Exception):
    pass


def _now() -> int:
    """현재 시각(밀리초). 화면·DB의 시각 단위와 같다."""
    return time_ns() // 1_000_000


def _number(value):
    """int·float만 숫자로 인정하고 나머지(None, 문자열, bool)는 None."""
    return float(value) if type(value) in (int, float) else None


def _rul(part: str, reading: dict) -> tuple[float | None, str]:
    """리포트에 쓸 잔여 수명(일)과 표시 문구.

    보류(D12) → 냉각기(궤적 1개라 검증 불가) → 검증 안 된 부품(축압기) 순으로 숫자 대신 이유를 적는다.
    P 탐지 전이라 RUL 숫자가 없으면 "P-F 간격 이상 남음"으로 표시한다.
    """
    if reading.get("held"):
        return None, "보류 (냉각기 위험 예측, 냉각기 먼저 점검)"
    if part == "cooler":
        return None, "검증 불가 (열화 궤적 1개라 잔여 수명·P-F 곡선 없음)"
    pf = _number(reading.get("rulPfCycles"))
    if reading.get("rulValidated") is not True or pf is None:
        return None, "검증 불가 (신뢰도 낮음·참고)" if part == "accumulator" else "검증 불가"
    rul = _number(reading.get("rulCycles"))
    if rul is None:
        return None, f"P-F 간격({pf:g}일) 이상 남음"
    return rul, f"{rul:g}일"


def _spare_parts(payload: dict, cycle: int) -> tuple[list[dict], str]:
    """FR-36(선택): 준비할 예비품 한 줄. 프론트가 저장한 정기점검 발주(regularOrders) 중 아직 도착 전인 것을 모으고,
    같은 부품으로 부품 대기(partWaits) 중이면 표시한다. 재고·납기는 가상 데이터(D10)라 문구에 '가상'을 붙인다."""
    waiting = {part_id for wait in payload.get("partWaits") or [] if isinstance(wait, dict)
               and type(wait.get("arrivalCycle")) is int and wait["arrivalCycle"] > cycle
               for part_id in wait.get("partIds") or [] if isinstance(part_id, str)}
    merged: dict[tuple, dict] = {}
    for order in payload.get("regularOrders") or []:
        if not (isinstance(order, dict) and isinstance(order.get("name"), str)
                and type(order.get("arrivalCycle")) is int and order["arrivalCycle"] > cycle):
            continue
        key = (order.get("partId"), order["arrivalCycle"])
        item = merged.setdefault(key, {"partId": order.get("partId"), "name": order["name"], "qty": 0,
                                       "unit": order.get("unit") if isinstance(order.get("unit"), str) else "",
                                       "arrivalCycle": order["arrivalCycle"], "waiting": order.get("partId") in waiting})
        item["qty"] += order["qty"] if type(order.get("qty")) is int else 0
    items = sorted(merged.values(), key=lambda item: (item["arrivalCycle"], item["name"]))
    if not items:
        return [], "준비할 예비품(가상): 도착 대기 중인 발주 없음"
    texts = [f"{item['name']} {item['qty']}{item['unit']} · {item['arrivalCycle']}일째 도착 예정"
             + (" [부품 대기]" if item["waiting"] else "") for item in items]
    return items, "준비할 예비품(가상): " + "; ".join(texts)


def _last_observation(payload: dict) -> dict | None:
    """가상 운전 기록에서 가장 마지막 날의 관측(부품별 판정 포함). 리포트는 이 하루의 화면 값을 그대로 쓴다."""
    observations = [item for item in payload.get("observations") or []
                    if isinstance(item, dict) and type(item.get("cycle")) is int and isinstance(item.get("models"), dict)]
    return max(observations, key=lambda item: item["cycle"]) if observations else None


def _has_readings(payload: dict) -> bool:
    """마지막 관측에 부품 판정이 하나라도 있어야 리포트가 된다. 판정 파일을 못 불러온 채 저장된 기록은 부품이 0개다."""
    last = _last_observation(payload)
    return last is not None and any(isinstance(last["models"].get(part), dict) for part in COMPONENTS)


def _screen_order(payload: dict) -> list[str] | None:
    """화면 점검 순서(frontend maintenance-simulation.ts screenOrder). 네 부품이 한 번씩 들어 있을 때만 쓴다."""
    order = payload.get("screenOrder")
    if isinstance(order, list) and len(order) == len(COMPONENTS) and set(order) == set(COMPONENTS):
        return order
    return None


def build_report(run_id: str, payload: dict, public_url: str | None = None) -> dict:
    """2주 점검 리포트 본문(dict)을 만든다. 메일·미리보기·발송 이력이 모두 이 결과를 쓴다.

    부품마다 상태·건강 지수·잔여 수명·배지(점검 전 고장 가능, 주기 단축 권장, 신뢰도 낮음)·판단 근거 상위 3을 싣고,
    순서는 화면 점검 순서를 따른다(모듈 설명 참고).
    """
    last = _last_observation(payload)
    if last is None:
        raise ReportUnavailable("리포트를 만들 가상 운전 관측이 아직 없습니다")
    if not _has_readings(payload):
        raise ReportUnavailable("이 가상 운전 기록에는 모델 판정이 없어 리포트를 만들 수 없습니다")
    cycle = last["cycle"]
    next_inspection = payload.get("nextInspection")
    if type(next_inspection) is not int:
        next_inspection = cycle + INSPECTION_INTERVAL_CYCLES
    # 다음 정기점검까지 남은 날. 잔여 수명이 이보다 짧으면 '점검 전 고장 가능' 배지를 붙인다.
    days_left = max(0, next_inspection - cycle)
    source_cycle = last["source"] + 1 if type(last.get("source")) is int else None
    base = (public_url or "").rstrip("/")
    parts = []
    for part in COMPONENTS:
        reading = last["models"].get(part)
        if not isinstance(reading, dict):
            continue
        rul, rul_text = _rul(part, reading)
        pf = _number(reading.get("rulPfCycles")) if reading.get("rulValidated") is True else None
        state = reading.get("predicted")
        parts.append({
            "component": part, "name": NAMES[part], "state": state, "stateText": STATE_TEXT.get(state, "판정 없음"),
            "label": reading.get("label"), "labelSeverity": reading.get("labelSeverity"),
            "health": _number(reading.get("health")),
            "riskScore": 0.0 if reading.get("held") else (_number(reading.get("riskScore")) or 0.0),
            "dashboardRank": reading.get("rank") if type(reading.get("rank")) is int else None,
            "rulCycles": rul, "rulLowerCycles": _number(reading.get("rulLowerCycles")), "rulText": rul_text,
            "failsBeforeInspection": rul is not None and rul <= days_left,
            "shortenInspection": pf is not None and pf / 2 < INSPECTION_INTERVAL_CYCLES,
            "held": bool(reading.get("held")), "lowConfidence": bool(reading.get("lowConfidence")),
            "evidence": top_evidence(source_cycle, part) if source_cycle else [],
            "link": f"{base}/equipment/{part}",
        })
    order = _screen_order(payload)
    if order:
        # 12/12 방법 A: 화면이 보낸 점검 순서(대시보드 점검 순위 → 나머지는 모델 순위)를 그대로 쓴다. 리포트 1순위 = 화면 1순위.
        parts.sort(key=lambda item: order.index(item["component"]) if item["component"] in order else len(order))
    else:
        # 화면 순서가 없는 옛 기록: 점검 전 고장 예상 부품 먼저, 나머지는 모델 순위(긴급도 → 보류 → 위험 점수).
        parts.sort(key=lambda item: (not item["failsBeforeInspection"],
                                     item["dashboardRank"] if item["dashboardRank"] is not None else 99,
                                     -item["riskScore"], item["component"]))
    for rank, item in enumerate(parts, start=1):
        item["reportRank"] = rank
    spare_parts, spare_line = _spare_parts(payload, cycle)
    return {
        "spareParts": spare_parts, "spareLine": spare_line,
        "runId": run_id, "generatedAt": _now(), "cycle": cycle, "nextInspection": next_inspection, "daysLeft": days_left,
        "inspectionIntervalCycles": INSPECTION_INTERVAL_CYCLES, "sourceCycle": source_cycle,
        "modelVersion": payload.get("modelVersion"), "policyVersion": payload.get("policyVersion"),
        "orderRule": "화면 점검 순위와 같음 (대시보드 점검 순위 → 나머지는 모델 순위, FR-27)" if order else "다음 점검 전 고장 가능 부품 먼저, 나머지는 모델 순위 순 (FR-27)",
        "components": parts, "disclaimer": DISCLAIMER, "dayNote": DAY_NOTE,
    }


def _day_based(payload: dict) -> bool:
    """1 Cycle = 1일(D13) 기록만 리포트한다. 12분 = 1 Cycle 시절(policy v7 이전) 기록은 남은 일수가 맞지 않는다."""
    timing = payload.get("timing")
    return not isinstance(timing, dict) or timing.get("cyclesPerDay", 1) == 1


def given_run(run: dict) -> tuple[str, dict]:
    """화면이 보낸 가상 운전 기록을 그대로 쓴다.

    화면 기록은 비동기로 서버에 저장되고, 저장이 한 번 시간 초과되면 그 운전은 더 저장되지 않는다
    (maintenance-sync.ts). 그래서 run_id로 서버에서 찾으면 "찾을 수 없음"이나 화면보다 뒤처진 리포트가 나왔다 (12/12).
    """
    run_id = run.get("id")
    if not isinstance(run_id, str) or not run_id:
        raise ReportUnavailable("가상 운전 기록에 id가 없습니다")
    if not _day_based(run):
        raise ReportUnavailable("이전 정책(1 Cycle = 12분) 기록이라 리포트를 만들 수 없습니다. 새 가상 운전을 시작해 주세요")
    return run_id, run


def find_run(run_id: str | None, run: dict | None = None) -> tuple[str, dict]:
    """화면이 기록을 직접 보냈으면(run) 그것을, 아니면 저장된 기록(run_id 또는 최신)을 쓴다."""
    return given_run(run) if run is not None else latest_run(run_id)


def latest_run(run_id: str | None) -> tuple[str, dict]:
    """run_id가 없으면 1 Cycle = 1일 기준이고 모델 판정이 있는 가장 최근 가상 운전을 쓴다."""
    with maintenance_connection() as connection:
        if run_id:
            rows = connection.execute("SELECT id, payload FROM maintenance_runs WHERE id = ?", (run_id,)).fetchall()
        else:
            rows = connection.execute("SELECT id, payload FROM maintenance_runs ORDER BY updated_at DESC, rowid DESC").fetchall()
    if run_id and not rows:
        raise ReportUnavailable(f"가상 운전 기록 {run_id}을(를) 찾을 수 없습니다")
    for row in rows:
        payload = json.loads(row["payload"])
        if _day_based(payload) and (run_id or _has_readings(payload)):
            return row["id"], payload
    if run_id:
        raise ReportUnavailable("이전 정책(1 Cycle = 12분) 기록이라 리포트를 만들 수 없습니다. 새 가상 운전을 시작해 주세요")
    if rows:
        raise ReportUnavailable("모델 판정이 있는 가상 운전 기록이 없습니다. 판정 파일을 불러온 상태로 가상 운전을 진행해 주세요")
    raise ReportUnavailable("저장된 가상 운전 기록이 없습니다")


# ---------------------------------------------------------------- 메일
def mail_settings() -> dict:
    env = os.environ.get
    port = int(env("GOROSTEEL_SMTP_PORT") or 587)
    recipients = [item.strip() for item in (env("GOROSTEEL_REPORT_TO") or "").split(",") if item.strip()]
    return {
        "host": env("GOROSTEEL_SMTP_HOST"), "port": port, "user": env("GOROSTEEL_SMTP_USER"),
        "password": env("GOROSTEEL_SMTP_PASSWORD"), "sender": env("GOROSTEEL_MAIL_FROM") or env("GOROSTEEL_SMTP_USER"),
        "security": (env("GOROSTEEL_SMTP_SECURITY") or ("ssl" if port == 465 else "starttls")).lower(),
        "recipients": recipients, "public_url": env("GOROSTEEL_PUBLIC_URL"),
        "auto_days": int(env("GOROSTEEL_REPORT_AUTO_DAYS")) if (env("GOROSTEEL_REPORT_AUTO_DAYS") or "").strip() else None,
    }


DECISION_TEXT = {"order": "발주", "review": "검토", "reserve": "예약"}


def attach_spares(report: dict, spares: list[dict] | None) -> dict:
    """화면이 계산한 다음 점검 예비품 판단(차별화 ②, FR-32~36)을 메일에 싣는다.
    재고·납기 계산은 화면(spare-summary.ts) 한 곳에서만 하고, 서버는 받은 문장을 그대로 보여 준다.
    None(자동 발송처럼 화면이 없을 때)이면 이 단락을 빼고, 빈 목록이면 '필요 없음'을 적는다."""
    if spares is not None:
        report["spareDecisions"] = spares
    return report


def _spare_decision_lines(report: dict) -> list[str]:
    """화면에서 함께 보낸 예비품 발주 판단(가상 재고)을 메일 문장으로. 안 보냈으면 빈 목록."""
    spares = report.get("spareDecisions")
    if spares is None:
        return []
    if not spares:
        return ["예비품 발주 판단(가상 재고): 다음 점검에 필요한 예비품 없음"]
    return ["예비품 발주 판단(가상 재고):"] + [
        f"- [{DECISION_TEXT.get(item['decision'], item['decision'])}] {item['name']} — {item['action']}. {item['detail']}"
        for item in spares]


def mask(address: str) -> str:
    """발송 이력에 주소를 그대로 노출하지 않는다 (배포 화면은 외부에서도 열린다)."""
    name, _, domain = address.partition("@")
    return f"{name[:2]}***@{domain}" if domain else "***"


def render_mail(report: dict) -> tuple[str, str, str]:
    """리포트를 메일 (제목, 일반 텍스트 본문, HTML 본문)으로 바꾼다. 미리보기 제목도 여기서 만든다."""
    subject = f"[고로쇠] 2주 점검 리포트 · 가상 운전 {report['cycle']}일째 · 다음 점검 {report['nextInspection']}일째"
    lines = [f"생성: 가상 운전 {report['cycle']}일째 · 다음 점검 {report['nextInspection']}일째 ({report['daysLeft']}일 남음)",
             f"순서: {report['orderRule']}", ""]
    rows = []
    for item in report["components"]:
        badges = [text for flag, text in ((item["failsBeforeInspection"], "점검 전 고장 가능"),
                                          (item["shortenInspection"], "주기 단축 권장"),
                                          (item["lowConfidence"], "신뢰도 낮음·참고")) if flag]
        health = "—" if item["health"] is None else f"{item['health']:.2f}"
        label = "" if item["labelSeverity"] is None else f" (실험 정답 {STATE_TEXT.get(item['labelSeverity'], item['labelSeverity'])})"
        evidence = ", ".join(f"{e.get('label') or sensor_label(e['sensor'])} {e['share']}%" if "share" in e
                             else f"{e.get('label') or sensor_label(e['sensor'])} {e['value']:+g}"
                             for e in item["evidence"]) or "—"
        lines += [f"{item['reportRank']}. {item['name']} · {item['stateText']}{label} · 건강 지수 {health} · 잔여 수명 {item['rulText']}"
                  + (f" · [{' / '.join(badges)}]" if badges else ""),
                  f"   판단 근거: {evidence}" + (f" · {item['link']}" if item["link"].startswith("http") else "")]
        name = html.escape(item["name"])
        link = html.escape(item["link"])
        # Python 3.10(Docker·배포판)은 f-string 식 안에 역슬래시를 허용하지 않으므로 링크를 먼저 만든다.
        cell = '<a href="' + link + '">' + name + "</a>" if item["link"].startswith("http") else name
        rows.append(
            f"<tr><td>{item['reportRank']}</td><td>{cell}</td>"
            f"<td>{html.escape(item['stateText'] + label)}</td><td>{health}</td><td>{html.escape(item['rulText'])}</td>"
            f"<td>{html.escape(' / '.join(badges)) or '—'}</td><td>{html.escape(evidence)}</td></tr>")
    spare_line = report.get("spareLine") or ""
    decisions = _spare_decision_lines(report)
    header = lines[:2]
    lines += [""] + decisions if decisions else []
    lines += ["", spare_line, report["dayNote"], report["disclaimer"]] if spare_line else ["", report["dayNote"], report["disclaimer"]]
    decision_html = ""
    if decisions:
        items = "".join(f"<li>{html.escape(text[2:])}</li>" for text in decisions[1:])
        decision_html = f"<p><b>{html.escape(decisions[0].rstrip(':'))}</b></p>" + (f"<ul>{items}</ul>" if items else "")
    body_html = (
        f"<p>{html.escape(header[0])}<br>{html.escape(header[1])}</p>"
        "<table border='1' cellpadding='4' cellspacing='0'><tr><th>순서</th><th>부품</th><th>상태</th><th>건강 지수</th>"
        "<th>잔여 수명</th><th>배지</th><th>판단 근거 상위 3 (점수 차이 비중)</th></tr>" + "".join(rows) + "</table>"
        + decision_html
        + (f"<p>{html.escape(spare_line)}</p>" if spare_line else "")
        + f"<p>{html.escape(report['dayNote'])}<br>{html.escape(report['disclaimer'])}</p>")
    return subject, "\n".join(lines), body_html


def deliver(report: dict, settings: dict) -> None:
    """SMTP로 실제 발송. 보안 방식은 .env의 설정(ssl·starttls·없음)을 따르고, 15초 안에 연결되지 않으면 실패로 본다."""
    if not settings["host"] or not settings["sender"] or not settings["recipients"]:
        raise MailError("메일 설정이 없습니다 (.env의 GOROSTEEL_SMTP_HOST·GOROSTEEL_SMTP_USER·GOROSTEEL_REPORT_TO 확인)")
    subject, text, body_html = render_mail(report)
    message = EmailMessage()
    message["Subject"], message["From"], message["To"] = subject, settings["sender"], ", ".join(settings["recipients"])
    message.set_content(text)
    message.add_alternative(body_html, subtype="html")
    try:
        if settings["security"] == "ssl":
            server = smtplib.SMTP_SSL(settings["host"], settings["port"], timeout=15, context=ssl.create_default_context())
        else:
            server = smtplib.SMTP(settings["host"], settings["port"], timeout=15)
        with server:
            if settings["security"] == "starttls":
                server.starttls(context=ssl.create_default_context())
            if settings["user"] and settings["password"]:
                server.login(settings["user"], settings["password"])
            server.send_message(message)
    except (OSError, smtplib.SMTPException) as error:
        # 오류 문구에 계정 정보가 섞일 수 있어 종류와 서버 응답 코드만 남긴다.
        code = getattr(error, "smtp_code", None)
        raise MailError(f"메일 발송 실패: {type(error).__name__}" + (f" (SMTP {code})" if code else "")) from error


def _record(connection, report: dict, trigger: str, recipients: list[str], success: bool | None, detail: str) -> int:
    """발송 이력 한 줄 저장(수신자는 가린 주소). success가 None이면 '발송 중'(자동 발송 스레드가 나중에 갱신)."""
    cursor = connection.execute(
        """INSERT INTO reports (created_at, run_id, cycle, next_inspection, trigger, recipients, success, detail, report_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (_now(), report["runId"], report["cycle"], report["nextInspection"], trigger, ",".join(mask(r) for r in recipients),
         None if success is None else int(success), detail, json.dumps(report, ensure_ascii=False)))
    return cursor.lastrowid


def send_report(run_id: str | None, trigger: str = "manual", run: dict | None = None, spares: list[dict] | None = None) -> dict:
    """'지금 발송' 버튼. 성공·실패 모두 이력에 남기고, 실패면 MailError를 다시 올려 화면에 알린다."""
    run_id, payload = find_run(run_id, run)
    settings = mail_settings()
    report = attach_spares(build_report(run_id, payload, settings["public_url"]), spares)
    try:
        deliver(report, settings)
        success, detail = True, "발송 완료"
    except MailError as error:
        success, detail = False, str(error)
    with maintenance_connection() as connection:
        report_id = _record(connection, report, trigger, settings["recipients"], success, detail)
    if not success:
        raise MailError(detail)
    return {"id": report_id, "success": True, "detail": detail, "recipients": [mask(r) for r in settings["recipients"]],
            "sentAt": report["generatedAt"], "report": report}


def list_reports(limit: int) -> list[dict]:
    """발송 이력 최신순. 리포트 본문(report_json)은 목록에서 빼고 요약만 보낸다."""
    with maintenance_connection() as connection:
        rows = connection.execute(
            """SELECT id, created_at, run_id, cycle, next_inspection, trigger, recipients, success, detail
               FROM reports ORDER BY id DESC LIMIT ?""", (limit,)).fetchall()
    return [{"id": row["id"], "sentAt": row["created_at"], "runId": row["run_id"], "cycle": row["cycle"],
             "nextInspection": row["next_inspection"], "trigger": row["trigger"],
             "recipients": [r for r in (row["recipients"] or "").split(",") if r],
             "success": None if row["success"] is None else bool(row["success"]), "detail": row["detail"]} for row in rows]


# ---------------------------------------------------------------- 자동 발송 (FR-28, 설정값)
def maybe_auto_send(run_id: str, payload: dict) -> None:
    """GOROSTEEL_REPORT_AUTO_DAYS=N이면 다음 점검 N일 전부터 점검 전까지 실행·점검 회차마다 한 번 자동 발송한다.
    정비 기록 저장 응답을 늦추지 않도록 발송은 별도 스레드에서 한다. 설정이 없으면 아무것도 하지 않는다."""
    settings = mail_settings()
    days = settings["auto_days"]
    if days is None or not settings["host"] or not settings["recipients"]:
        return
    cycles = [item.get("cycle") for item in payload.get("observations") or [] if isinstance(item, dict)]
    cycle = max((c for c in cycles if type(c) is int), default=None)
    next_inspection = payload.get("nextInspection")
    if cycle is None or type(next_inspection) is not int or not next_inspection - days <= cycle < next_inspection:
        return
    report = build_report(run_id, payload, settings["public_url"])
    with maintenance_connection() as connection:
        exists = connection.execute(
            "SELECT 1 FROM reports WHERE run_id = ? AND next_inspection = ? AND trigger = 'auto'",
            (run_id, next_inspection)).fetchone()
        if exists:
            return
        # 같은 점검 회차에 자동 발송이 두 번 나가지 않도록, 스레드를 띄우기 전에 '발송 중'으로 먼저 기록한다.
        report_id = _record(connection, report, "auto", settings["recipients"], None, "발송 중")

    def work():
        try:
            deliver(report, settings)
            success, detail = True, "자동 발송 완료"
        except MailError as error:
            success, detail = False, str(error)
        with maintenance_connection() as connection:
            connection.execute("UPDATE reports SET success = ?, detail = ? WHERE id = ?", (int(success), detail, report_id))

    threading.Thread(target=work, daemon=True).start()
