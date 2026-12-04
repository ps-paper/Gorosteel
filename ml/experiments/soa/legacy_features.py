"""SOA 실험 공통 모듈: 원본 데이터 → 특징 v1·v2.

- v1: 센서별 사이클 통계(평균·표준편차·최솟값·최댓값), 61개
- v2: v1 + 60초를 12구간으로 나눈 평균(고주파 센서는 표준편차도) + 주파수 대역 에너지 8개, 413개
- PS4는 정답 누수가 있어 제외합니다 (결정 D1, 가설 H11).
- SE는 매 사이클 앞 8초가 0이라 잘라 냅니다.

처음 실행할 때 원본을 읽어 cache/features.pkl에 저장하고(약 1분), 다음부터는 캐시를 씁니다.
원본은 루트 README 3절대로 data/raw/에 내려받아 두어야 합니다.
"""
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
ROOT = next(p for p in [HERE, *HERE.parents] if (p / "data" / "processed").exists())
RAW = ROOT / "data" / "raw"
CACHE = HERE / "cache"
OUT = HERE / "outputs"

SENSORS = ["PS1", "PS2", "PS3", "PS5", "PS6", "EPS1", "FS1", "FS2",
           "TS1", "TS2", "TS3", "TS4", "VS1", "CE", "CP", "SE"]          # PS4 제외 (D1)
NSEG = 12
LABELS = ["cooler", "valve", "pump", "acc", "stable"]
WORST = {"cooler": 3, "valve": 73, "pump": 2, "acc": 90}               # 고장 직전 등급


def health_index(prof):
    """건강 지수: 1 = 정상, 0 = 고장 직전 (기획안 9절)"""
    return {"cooler": (prof.cooler - 3) / 97, "valve": (prof.valve - 73) / 27,
            "pump": 1 - prof.pump / 2, "acc": (prof.acc - 90) / 40}


def load(refresh=False):
    """(X1, X2, prof)를 돌려줍니다. X1 = 특징 v1, X2 = 특징 v2, prof = 라벨 5개"""
    CACHE.mkdir(exist_ok=True)
    OUT.mkdir(exist_ok=True)
    f = CACHE / "features.pkl"
    if f.exists() and not refresh:
        return pd.read_pickle(f)
    if not (RAW / "profile.txt").exists():
        raise FileNotFoundError(f"{RAW / 'profile.txt'} 가 없습니다. 루트 README 3절대로 원본을 내려받으세요.")

    prof = pd.read_csv(RAW / "profile.txt", sep="\t", header=None, names=LABELS)
    v1, v2 = {}, {}
    for s in SENSORS:
        a = pd.read_csv(RAW / f"{s}.txt", sep="\t", header=None).to_numpy()
        if s == "SE":
            a = a[:, a.shape[1] * 8 // 60:]                              # 앞 8초 제거
        v1[f"{s}_mean"], v1[f"{s}_std"], v1[f"{s}_min"], v1[f"{s}_max"] = a.mean(1), a.std(1), a.min(1), a.max(1)
        for i, g in enumerate(np.array_split(a, NSEG, axis=1)):
            v2[f"{s}_s{i}_mean"] = g.mean(1)
            if a.shape[1] >= 600:
                v2[f"{s}_s{i}_std"] = g.std(1)
        if a.shape[1] >= 600:                                            # 10 Hz 이상: 주파수 대역 에너지
            sp = np.abs(np.fft.rfft(a - a.mean(1, keepdims=True), axis=1)) ** 2
            for j, band in enumerate(np.array_split(sp[:, 1:], 8, axis=1)):
                v2[f"{s}_fft{j}"] = np.log1p(band.sum(1))
    X1 = pd.DataFrame(v1)
    X1 = X1.loc[:, X1.std() > 0]
    X2 = pd.concat([X1, pd.DataFrame(v2)], axis=1)
    X2 = X2.loc[:, X2.std() > 0]
    pd.to_pickle((X1, X2, prof), f)
    return X1, X2, prof


if __name__ == "__main__":
    X1, X2, prof = load(refresh=True)
    print("특징 v1", X1.shape[1], "개 / v2", X2.shape[1], "개 / 사이클", len(prof))

