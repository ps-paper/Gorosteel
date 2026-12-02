import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager

from app.config import MAINTENANCE_DB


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
        connection.executescript(
            """
            BEGIN;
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
            COMMIT;
            """
        )
