"""Shared accumulator feature extraction for classification and regression."""
from pathlib import Path

import numpy as np
import pandas as pd

from features import RAW

PRESSURE = ('PS1', 'PS2', 'PS3', 'PS5', 'PS6')
FLOW = ('FS1', 'FS2')
PRESSURE_PAIRS = (('PS1', 'PS2'), ('PS1', 'PS3'), ('PS2', 'PS3'), ('PS5', 'PS6'))
CANDIDATES = {'v2': (), 'rates': ('rates',), 'relative': ('relative',),
              'rates_relative': ('rates', 'relative')}


def build_cycle_features(cycles, raw_dir=RAW):
    """Return rate/relative features indexed by the original zero-based UCI cycle."""
    cycle_index = pd.Index(cycles, name='cycle')
    if cycle_index.empty or not cycle_index.is_unique or not pd.api.types.is_integer_dtype(cycle_index) or min(cycle_index) < 0:
        raise ValueError('Expected unique nonnegative integer cycle IDs')
    rates, relative, aligned = {}, {}, {}
    for sensor in (*PRESSURE, *FLOW):
        hz = 100 if sensor in PRESSURE else 10
        matrix = pd.read_csv(Path(raw_dir) / f'{sensor}.txt', sep='\t', header=None).to_numpy()
        if matrix.shape != (2205, hz * 60) or max(cycle_index) >= len(matrix):
            raise ValueError(f'{sensor}: unexpected raw matrix shape {matrix.shape}')
        matrix = matrix[cycle_index.to_numpy()]
        if not np.isfinite(matrix).all():
            raise ValueError(f'{sensor}: non-finite raw values')
        if hz == 100:
            # 0.1 s averages align the raw pressure trace to flow sampling.
            matrix = matrix.reshape(len(matrix), 600, 10).mean(axis=2)
            slope = np.diff(matrix, axis=1) * 10
            for part, segment in enumerate(np.array_split(slope, 6, axis=1)):
                rates[f'ACC_{sensor}_rise_p95_{part}'] = np.quantile(np.maximum(segment, 0), .95, axis=1)
                rates[f'ACC_{sensor}_fall_p95_{part}'] = np.quantile(np.maximum(-segment, 0), .95, axis=1)
        aligned[sensor] = matrix
        center = np.median(matrix, axis=1, keepdims=True)
        spread = np.quantile(matrix, .95, axis=1) - np.quantile(matrix, .05, axis=1)
        for part, segment in enumerate(np.array_split(matrix, 6, axis=1)):
            relative[f'ACC_{sensor}_within_cycle_{part}'] = (segment - center).mean(axis=1) / np.maximum(spread, 1e-6)
    for left, right in (*PRESSURE_PAIRS, FLOW):
        a, b = aligned[left], aligned[right]
        # A symmetric signed relative difference also works near zero flow.
        ratio = (a - b) / np.maximum(np.abs(a) + np.abs(b), 1e-6)
        for part, segment in enumerate(np.array_split(ratio, 6, axis=1)):
            relative[f'ACC_{left}_{right}_relative_{part}'] = np.median(segment, axis=1)
    return {'rates': pd.DataFrame(rates, index=cycle_index),
            'relative': pd.DataFrame(relative, index=cycle_index)}


def candidate_frames(base, raw_dir=RAW):
    """Keep the frozen base and return the same ordered candidates for both tasks."""
    groups = build_cycle_features(base.index, raw_dir)
    return {name: pd.concat([base, *(groups[group] for group in selected)], axis=1)
            for name, selected in CANDIDATES.items()}


def post_service_deltas(frame, training_cycles, output_cycles, reference_cycles):
    """Subtract medians from the latest verified reference run in the training past.

    reference_cycles maps confirmed normal cycle IDs to maintenance event IDs.
    Unknown baselines produce NaNs, which callers may impute within training.
    """
    training = set(training_cycles)
    runs = {}
    # The entire approved normal window must predate prediction and belong to training.
    for cycle, event in reference_cycles.items():
        runs.setdefault(event, []).append(cycle)
    references = sorted((max(ids), frame.loc[ids].median().to_numpy())
                        for ids in runs.values() if set(ids) <= training)
    answer = np.full((len(output_cycles), frame.shape[1]), np.nan)
    for i, cycle in enumerate(output_cycles):
        available = [vector for end, vector in references if end < cycle]
        if available:
            answer[i] = frame.loc[cycle].to_numpy() - available[-1]
    return pd.DataFrame(answer, index=output_cycles, columns='ACC_service_delta_' + frame.columns)
