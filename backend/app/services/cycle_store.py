"""Validated D8 feature import for the local SQLite database.

The existing UCI label feed still reads ``hyd_cycles.csv``. This module stores
``hyd_cycles_v2.csv`` separately for later model inference, preserving the CSV
feature order and the raw 0-based cycle key.
"""

import csv
import hashlib
import io
import json
import math
import sqlite3
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from time import time_ns

from app.config import CYCLES_CSV, CYCLES_V2_CSV, MAINTENANCE_DB

DATASET_ID = "d8-v2"
EXPECTED_CYCLES = 2205
EXPECTED_FEATURES = 415
LABEL_COLUMNS = (
    "cooler_pct",
    "valve_pct",
    "pump_leak",
    "accumulator_bar",
    "stable_flag",
)
VALID_LABELS = (
    {100, 20, 3},
    {100, 90, 80, 73},
    {0, 1, 2},
    {130, 115, 100, 90},
    {0, 1},
)


class FeatureImportError(ValueError):
    """The D8 CSV is missing or does not match the agreed input contract."""


@dataclass(frozen=True)
class ImportResult:
    dataset_id: str
    row_count: int
    feature_count: int
    sha256: str
    changed: bool


def _read_csv(csv_path: Path, labels_csv_path: Path) -> tuple[list[str], list[tuple], str]:
    """D8 특징 CSV(2,205행 × 415열)와 라벨 CSV를 읽어 (열 이름, 행 목록, 파일 해시)를 돌려준다.

    열 구성(cycle + 특징 415 + 라벨 5, PS4 제외)·사이클 순서·값이 규격과 다르거나,
    라벨이 화면 피드(hyd_cycles.csv)와 다르면 FeatureImportError.
    """
    try:
        raw = csv_path.read_bytes()
        text = raw.decode("utf-8-sig")
    except (OSError, UnicodeError) as error:
        raise FeatureImportError(f"Cannot read D8 CSV: {csv_path}") from error

    # A Windows checkout may use CRLF while the Git blob uses LF. Hash the
    # canonical LF content so the same dataset has one source fingerprint.
    digest = hashlib.sha256(raw.replace(b"\r\n", b"\n")).hexdigest()
    try:
        reader = csv.DictReader(io.StringIO(text, newline=""))
        columns = reader.fieldnames
        if columns is None or len(columns) != len(set(columns)):
            raise FeatureImportError("D8 CSV header is missing or duplicated")
        if (columns[0] != "cycle" or tuple(columns[-5:]) != LABEL_COLUMNS
            or len(columns) != 1 + EXPECTED_FEATURES + len(LABEL_COLUMNS)):
            raise FeatureImportError("D8 CSV must contain cycle, 415 features, and five labels")
        features = columns[1:-5]
        if any(name.startswith("PS4") for name in features):
            raise FeatureImportError("PS4 must not be a model feature")
        if "FS1_sat_n" not in features or "SE_min" not in features:
            raise FeatureImportError("D8 feature additions are missing")

        rows = []
        for expected_cycle, row in enumerate(reader):
            try:
                if None in row or any(value is None for value in row.values()):
                    raise FeatureImportError(f"D8 row width is invalid at cycle {expected_cycle}")
                if int(row["cycle"]) != expected_cycle:
                    raise FeatureImportError(f"D8 cycle order breaks at {expected_cycle}")
                values = [float(row[name]) for name in features]
                if not all(math.isfinite(value) for value in values):
                    raise FeatureImportError(f"D8 feature is not finite at cycle {expected_cycle}")
                labels = tuple(int(row[name]) for name in LABEL_COLUMNS)
                if any(value not in allowed for value, allowed in zip(labels, VALID_LABELS)):
                    raise FeatureImportError(f"D8 label is invalid at cycle {expected_cycle}")
            except (KeyError, TypeError, ValueError) as error:
                if isinstance(error, FeatureImportError):
                    raise
                raise FeatureImportError(f"D8 row is invalid at cycle {expected_cycle}") from error
            rows.append((
                DATASET_ID,
                expected_cycle,
                json.dumps(values, allow_nan=False, separators=(",", ":")),
                *labels,
            ))
        if len(rows) != EXPECTED_CYCLES:
            raise FeatureImportError(f"Expected {EXPECTED_CYCLES} cycles, got {len(rows)}")
    except csv.Error as error:
        raise FeatureImportError("D8 CSV syntax is invalid") from error

    try:
        with labels_csv_path.open(encoding="utf-8-sig", newline="") as file:
            originals = list(csv.DictReader(file))
            if len(originals) != EXPECTED_CYCLES:
                raise FeatureImportError("Current label feed must contain 2,205 cycles")
            for expected_cycle, (stored, original) in enumerate(zip(rows, originals)):
                expected = (str(expected_cycle), *(str(value) for value in stored[3:]))
                actual = (original["cycle"], *(original[name] for name in LABEL_COLUMNS))
                if actual != expected:
                    raise FeatureImportError(f"D8 labels differ from the current feed at cycle {expected_cycle}")
    except (OSError, UnicodeError, csv.Error, KeyError) as error:
        raise FeatureImportError(f"Cannot validate D8 labels against {labels_csv_path}") from error
    return features, rows, digest


def _create_tables(connection: sqlite3.Connection) -> None:
    """특징 표 2개: 데이터셋 정보(cycle_feature_datasets)와 사이클별 특징 값."""
    connection.execute("""
        CREATE TABLE IF NOT EXISTS cycle_feature_datasets (
            dataset_id TEXT PRIMARY KEY NOT NULL,
            source_file TEXT NOT NULL,
            sha256 TEXT NOT NULL,
            feature_columns_json TEXT NOT NULL,
            feature_count INTEGER NOT NULL,
            row_count INTEGER NOT NULL,
            imported_at_ms INTEGER NOT NULL
        )
    """)
    connection.execute("""
        CREATE TABLE IF NOT EXISTS cycle_features (
            dataset_id TEXT NOT NULL REFERENCES cycle_feature_datasets(dataset_id) ON DELETE CASCADE,
            cycle INTEGER NOT NULL CHECK(cycle BETWEEN 0 AND 2204),
            features_json TEXT NOT NULL,
            cooler_pct INTEGER NOT NULL,
            valve_pct INTEGER NOT NULL,
            pump_leak INTEGER NOT NULL,
            accumulator_bar INTEGER NOT NULL,
            stable_flag INTEGER NOT NULL,
            PRIMARY KEY (dataset_id, cycle)
        )
    """)


def import_d8_features(
    csv_path: Path | None = None,
    db_path: Path | None = None,
    labels_csv_path: Path | None = None,
) -> ImportResult:
    """Validate all rows, then replace the D8 rows in one SQLite transaction."""
    csv_path = CYCLES_V2_CSV if csv_path is None else Path(csv_path)
    db_path = MAINTENANCE_DB if db_path is None else Path(db_path)
    labels_csv_path = CYCLES_CSV if labels_csv_path is None else Path(labels_csv_path)
    features, rows, digest = _read_csv(csv_path, labels_csv_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(db_path, timeout=5)) as connection:
        connection.execute("PRAGMA foreign_keys = ON")
        _create_tables(connection)
        existing = connection.execute(
            "SELECT sha256, feature_count, row_count FROM cycle_feature_datasets WHERE dataset_id = ?",
            (DATASET_ID,),
        ).fetchone()
        actual_rows = connection.execute(
            "SELECT COUNT(*) FROM cycle_features WHERE dataset_id = ?", (DATASET_ID,)
        ).fetchone()[0]
        if existing == (digest, len(features), len(rows)) and actual_rows == len(rows):
            return ImportResult(DATASET_ID, len(rows), len(features), digest, False)

        with connection:
            connection.execute("DELETE FROM cycle_feature_datasets WHERE dataset_id = ?", (DATASET_ID,))
            connection.execute("""
                INSERT INTO cycle_feature_datasets (
                    dataset_id, source_file, sha256, feature_columns_json,
                    feature_count, row_count, imported_at_ms
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """, (
                DATASET_ID, csv_path.name, digest,
                json.dumps(features, ensure_ascii=False, separators=(",", ":")),
                len(features), len(rows), time_ns() // 1_000_000,
            ))
            connection.executemany("""
                INSERT INTO cycle_features (
                    dataset_id, cycle, features_json, cooler_pct, valve_pct,
                    pump_leak, accumulator_bar, stable_flag
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, rows)
    return ImportResult(DATASET_ID, len(rows), len(features), digest, True)


if __name__ == "__main__":
    print(import_d8_features())
