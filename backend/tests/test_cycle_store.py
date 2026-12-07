import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from app.config import CYCLES_CSV, CYCLES_V2_CSV
from app.services.cycle_store import FeatureImportError, import_d8_features


class CycleStoreTest(unittest.TestCase):
    def test_import_is_idempotent_and_invalid_csv_preserves_existing_rows(self):
        with tempfile.TemporaryDirectory() as directory:
            db_path = Path(directory) / "gorosteel.db"
            first = import_d8_features(db_path=db_path)
            second = import_d8_features(db_path=db_path)
            self.assertTrue(first.changed)
            self.assertFalse(second.changed)
            self.assertEqual((first.row_count, first.feature_count), (2205, 415))

            with closing(sqlite3.connect(db_path)) as connection:
                self.assertEqual(
                    connection.execute("SELECT COUNT(*), MIN(cycle), MAX(cycle) FROM cycle_features").fetchone(),
                    (2205, 0, 2204),
                )
                columns = json.loads(connection.execute(
                    "SELECT feature_columns_json FROM cycle_feature_datasets WHERE dataset_id = 'd8-v2'"
                ).fetchone()[0])
                values = json.loads(connection.execute(
                    "SELECT features_json FROM cycle_features WHERE cycle = 0"
                ).fetchone()[0])
                self.assertEqual(len(columns), len(values))
                self.assertEqual((columns[-2], columns[-1]), ("SE_s10_mean", "SE_s11_mean"))

            # A truncated replacement must fail before touching the valid DB.
            bad_csv = Path(directory) / "truncated.csv"
            bad_csv.write_bytes(b"".join(CYCLES_V2_CSV.read_bytes().splitlines(keepends=True)[:-1]))
            with self.assertRaises(FeatureImportError):
                import_d8_features(csv_path=bad_csv, db_path=db_path, labels_csv_path=CYCLES_CSV)
            with closing(sqlite3.connect(db_path)) as connection:
                self.assertEqual(connection.execute("SELECT COUNT(*) FROM cycle_features").fetchone()[0], 2205)
                self.assertEqual(connection.execute(
                    "SELECT sha256 FROM cycle_feature_datasets WHERE dataset_id = 'd8-v2'"
                ).fetchone()[0], first.sha256)


if __name__ == "__main__":
    unittest.main()
