"""Build ordered UCI playback from the official hydraulic systems ZIP.

Replay values keep the existing rounded one-second aggregates. Diagnostic
features are calculated from native-rate samples. Array position is the
zero-based original cycle ID.
"""
import json
import sys
from pathlib import Path
from statistics import pstdev
from zipfile import ZipFile

from prepare_uci import CHANNELS

DIAGNOSTIC_MEANS = {"CE", "CP", "TS1", "TS2", "PS1", "PS2", "FS1", "FS2", "VS1", "SE", "EPS1"}
PRESSURE_DEVIATIONS = {"PS1", "PS2"}


def main():
    with ZipFile(sys.argv[1]) as archive:
        labels = [list(map(int, row.split())) for row in archive.read("profile.txt").splitlines()]
        if len(labels) != 2205:
            raise ValueError("Expected 2,205 original profiles")
        rows = [{"id": i, "labels": label, "values": {}, "features": {}} for i, label in enumerate(labels)]
        with archive.open("FS1.txt") as channel:
            fs1_max = max(max(map(float, line.split())) for line in channel)
        saturation = []
        for sensor, rate in {**CHANNELS, "CP": 1, "TS2": 1, "SE": 1, "FS2": 10}.items():
            with archive.open(f"{sensor}.txt") as channel:
                count = 0
                for i, line in enumerate(channel):
                    values = list(map(float, line.split()))
                    if len(values) != 60 * rate:
                        raise ValueError(f"{sensor} row {i + 1} does not span 60 seconds")
                    if sensor in CHANNELS and sensor != "EPS1":
                        seconds = [round(sum(values[t:t + rate]) / rate, 3) for t in range(0, len(values), rate)]
                        rows[i]["values"][sensor] = round(sum(seconds) / 60, 8)
                    if sensor in DIAGNOSTIC_MEANS:
                        rows[i]["features"][f"{sensor}_mean"] = round(sum(values) / len(values), 8)
                    if sensor == "FS1":
                        # Match H12's numpy.isclose defaults against the global FS1 maximum.
                        saturation.append(sum(abs(value - fs1_max) <= 1e-8 + 1e-5 * abs(fs1_max) for value in values))
                    if sensor in PRESSURE_DEVIATIONS:
                        rows[i]["features"][f"{sensor}_std"] = round(pstdev(values), 8)
                    count += 1
                if count != len(rows):
                    raise ValueError(f"{sensor} has {count} rows")
        output = Path(__file__).resolve().parents[1] / "src" / "uci-replay.json"
        output.write_text(json.dumps(rows, separators=(",", ":")) + "\n", encoding="utf-8")
        output.with_name("uci-fs1-saturation.json").write_text(
            json.dumps(saturation, separators=(",", ":")) + "\n", encoding="utf-8"
        )


if __name__ == "__main__":
    main()
