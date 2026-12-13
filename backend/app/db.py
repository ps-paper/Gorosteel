"""정비 기록용 SQLite 연결과 표 정의.

표 4개: maintenance_runs(가상 운전 1회), maintenance_notes(알림별 정비 메모),
diagnoses(사이클별 진단 이력, FR-07), reports(2주 리포트 발송 이력, FR-28·30).
센서 특징 표 2개는 cycle_store.py가 따로 만든다.
"""
import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager

from app.config import MAINTENANCE_DB

SCHEMA = """
-- 가상 운전 한 번 = 한 줄. 화면 상태 전체는 payload(JSON)에 그대로 담고, 검색에 쓰는 값만 열로 뺀다.
CREATE TABLE IF NOT EXISTS maintenance_runs (
    id TEXT PRIMARY KEY NOT NULL,
    status TEXT NOT NULL,
    seed INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    model_version TEXT,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
-- 알림 하나에 남긴 정비 결과 메모. 실행을 지우면 같이 지워진다(ON DELETE CASCADE).
CREATE TABLE IF NOT EXISTS maintenance_notes (
    id INTEGER PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES maintenance_runs(id) ON DELETE CASCADE,
    alert_id TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS maintenance_notes_run_id ON maintenance_notes(run_id);
-- FR-07: 가상 운전의 사이클별 진단 결과. 정비 실행을 저장할 때 payload의 observations에서 채운다.
CREATE TABLE IF NOT EXISTS diagnoses (
    run_id TEXT NOT NULL REFERENCES maintenance_runs(id) ON DELETE CASCADE,
    cycle INTEGER NOT NULL CHECK(cycle >= 1),
    component TEXT NOT NULL CHECK(component IN ('cooler', 'valve', 'pump', 'accumulator')),
    source_cycle INTEGER NOT NULL,
    model_version TEXT,
    predicted TEXT,
    label INTEGER,
    probabilities_json TEXT,
    health REAL,
    risk_score REAL,
    rank INTEGER,
    rul_cycles REAL,
    rul_lower_cycles REAL,
    held INTEGER NOT NULL DEFAULT 0,
    recorded_at INTEGER NOT NULL,
    PRIMARY KEY (run_id, cycle, component)
);
CREATE INDEX IF NOT EXISTS diagnoses_component_time ON diagnoses(component, recorded_at);
-- FR-28·30, DR-10: 2주 점검 리포트 발송 이력. 정비 실행을 지워도 발송 기록은 남긴다(외래 키 없음). 수신자는 가린 주소.
CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY,
    created_at INTEGER NOT NULL,
    run_id TEXT NOT NULL,
    cycle INTEGER NOT NULL,
    next_inspection INTEGER NOT NULL,
    trigger TEXT NOT NULL CHECK(trigger IN ('manual', 'auto')),
    recipients TEXT NOT NULL,
    success INTEGER,
    detail TEXT NOT NULL,
    report_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reports_run_inspection ON reports(run_id, next_inspection, trigger);
"""


@contextmanager
def maintenance_connection() -> Iterator[sqlite3.Connection]:
    """요청마다 새 연결을 열고, 블록이 끝나면 커밋(오류면 롤백) 후 닫는다. 외래 키 검사를 켠다."""
    with closing(sqlite3.connect(MAINTENANCE_DB)) as connection:
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        with connection:
            yield connection


def initialize_maintenance_db() -> None:
    """서버 시작 때 한 번 호출. 표가 이미 있으면 그대로 둔다(CREATE TABLE IF NOT EXISTS)."""
    MAINTENANCE_DB.parent.mkdir(parents=True, exist_ok=True)
    with maintenance_connection() as connection:
        connection.executescript("BEGIN;" + SCHEMA + "COMMIT;")
