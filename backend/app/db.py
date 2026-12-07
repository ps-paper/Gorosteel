import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager

from app.config import MAINTENANCE_DB

SCHEMA = """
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
"""


@contextmanager
def maintenance_connection() -> Iterator[sqlite3.Connection]:
    with closing(sqlite3.connect(MAINTENANCE_DB)) as connection:
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        with connection:
            yield connection


def initialize_maintenance_db() -> None:
    MAINTENANCE_DB.parent.mkdir(parents=True, exist_ok=True)
    with maintenance_connection() as connection:
        connection.executescript("BEGIN;" + SCHEMA + "COMMIT;")
