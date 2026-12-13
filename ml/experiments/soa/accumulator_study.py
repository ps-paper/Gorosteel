"""Accumulator classification on the frozen 415 features with nested block CV."""
# 축압기 2차 최적화 실험(12/4~12/7, SOA 5.6). 고정된 특징 415개로 판정선·특징 선택·기준선 보정을
# 이중 블록 교차검증으로 비교한다. 결론: 모델로는 한계라 운영 규칙(D12, 냉각기 위험 시 판정 보류)으로 대응.
import argparse
import hashlib
import json
import sys
from importlib.metadata import version
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
from sklearn.impute import SimpleImputer
from sklearn.metrics import confusion_matrix, f1_score
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from threadpoolctl import threadpool_limits

import features
from accumulator_alerts import COST_RATIOS, alert_report, threshold_reports
from accumulator_features import candidate_frames, post_service_deltas

LEVELS = np.array([90, 100, 115, 130])
LABELS = ['cooler_pct', 'valve_pct', 'pump_leak', 'accumulator_bar', 'stable_flag']
THRESHOLDS = (0., .5, .6, .7, .8, .9, .95, .99)


def audit():
    """저장소의 v2 CSV가 원본에서 features.py로 다시 만든 값과 같은지 확인하고, 두 파일의 해시를 남긴다."""
    path = features.ROOT / 'data/processed/hyd_cycles_v2.csv'
    data = pd.read_csv(path)
    old = pd.read_csv(path.with_name('hyd_cycles.csv'))
    _, expected, profile = features.load(refresh=True)
    fields = ['cycle', *expected.columns, *LABELS]
    if (data.shape != (2205, 421) or list(data.columns) != fields
            or any(c.startswith('PS4_') for c in expected)
            or not {'FS1_sat_n', 'SE_min'} <= set(expected)
            or not np.array_equal(data.cycle, np.arange(len(data)))
            or not np.array_equal(data[LABELS], profile)
            or not data[['cycle', *LABELS]].equals(old[['cycle', *LABELS]])
            or not np.allclose(data[expected.columns], expected, rtol=1e-12, atol=1e-12)):
        raise ValueError('The committed v2 CSV and the raw/features.py contract differ')
    fingerprint = {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                   for p in (path, Path(features.__file__))}
    return data.set_index('cycle'), expected.set_axis(data.cycle), fingerprint


def measures(y, pred):
    """macro F1, 고장 직전(90 bar) 재현율, 정상→고장 직전 오경보 수와 그 반대, 혼동행렬."""
    cm = confusion_matrix(y, pred, labels=LEVELS)
    return {'macro_f1': f1_score(y, pred, labels=LEVELS, average='macro', zero_division=0),
            'worst_recall': cm[0, 0] / cm[0].sum() if cm[0].sum() else None,
            'normal_to_worst': cm[3, 0].item(), 'worst_to_normal': cm[0, 3].item(),
            'confusion_90_100_115_130': cm.tolist()}


def decisions(prob, cutoff):
    """판정선 적용: 90 bar 확률이 cutoff보다 낮으면 90 bar 후보에서 빼고 나머지 중 가장 높은 등급으로 판정한다."""
    scores = prob.copy()
    scores[prob[:, 0] < cutoff, 0] = -1
    return LEVELS[scores.argmax(axis=1)]


def predict_prob(frame, y, train, test, anchors=None, levels=LEVELS):
    """한 겹의 학습·예측. anchors가 있으면 정비 직후 기준값과의 차이 특징을 학습 구간 정보로만 만들어 붙인다."""
    x_train, x_test = frame.loc[train], frame.loc[test]
    if anchors:
        # Learn the normal reference only from this fit's training partition.
        reference_features = frame.filter(regex=r'^ACC_|^(PS[12356]|FS[12])_mean$')
        x_train = x_train.join(post_service_deltas(reference_features, train, train, anchors))
        x_test = x_test.join(post_service_deltas(reference_features, train, test, anchors))
    model = make_pipeline(SimpleImputer(strategy='median', keep_empty_features=True),
                          StandardScaler(), LinearDiscriminantAnalysis())
    model.fit(x_train, y[train])
    probabilities = np.zeros((len(test), len(levels)))
    probabilities[:, np.searchsorted(levels, model.classes_)] = model.predict_proba(x_test)
    return probabilities


def temperature_diagnostics(data, y, pred, folds):
    """유온 구간(40·50·60℃)별 오경보 분포. 오경보가 온도에 몰려 있는지 보는 진단표 (H04)."""
    rows = []
    for sensor in ('TS1_mean', 'TS2_mean', 'TS3_mean', 'TS4_mean'):
        temp = data[sensor].to_numpy()
        for lower, upper in zip((-np.inf, 40, 50, 60), (40, 50, 60, np.inf)):
            mask = (temp >= lower) & (temp < upper)
            for fold in (0, 1, 2, 3, 4, 5):
                use = mask if fold == 0 else mask & (folds == fold)
                normal, worst = use & (y == 130), use & (y == 90)
                rows.append({'sensor': sensor, 'fold': fold, 'lower_c': lower, 'upper_c': upper,
                             'n': int(use.sum()), 'normal_n': int(normal.sum()), 'worst_n': int(worst.sum()),
                             'normal_to_worst': int((normal & (pred == 90)).sum()),
                             'worst_to_normal': int((worst & (pred == 130)).sum())})
    return pd.DataFrame(rows)


def experiment(data, base, mode, output, anchors, cost_ratios):
    """기준 모델과 후보(mode)를 같은 바깥 블록 5겹으로 비교하고, 판정선·비용 비율별 결과를 파일로 남긴다."""
    y = data.accumulator_bar.to_numpy()
    outer = list(KFold(5, shuffle=False).split(base))
    folds = np.zeros(len(base), dtype=int)
    baseline = np.zeros((len(base), len(LEVELS)))
    for fold, (train, test) in enumerate(outer, 1):
        baseline[test] = predict_prob(base, y, train, test)
        folds[test] = fold
    baseline_pred = decisions(baseline, 0.)
    temperature_diagnostics(data, y, baseline_pred, folds).to_csv(output / 'temperature_confusion.csv', index=False)

    matrices = candidate_frames(base)
    if anchors:
        matrices['rates_relative_service'] = matrices['rates_relative']
    candidates = {name: matrix.shape[1] for name, matrix in matrices.items()}
    if anchors:
        candidates['rates_relative_service'] += len(matrices['rates_relative'].filter(regex=r'^ACC_|^(PS[12356]|FS[12])_mean$').columns)
    cutoffs = THRESHOLDS if mode == 'threshold' else (0.,)
    pred = np.zeros_like(y)
    selected_prob = np.empty_like(baseline)
    choices = []
    for fold, (train, test) in enumerate(outer, 1):
        ranked = []
        for name, matrix in matrices.items():
            reference = anchors if name.endswith('_service') else None
            inner = np.zeros((len(train), len(LEVELS)))
            for fit, valid in KFold(4, shuffle=False).split(train):
                inner[valid] = predict_prob(matrix, y, train[fit], train[valid], reference)
            for cutoff in cutoffs:
                scores = measures(y[train], decisions(inner, cutoff))
                ranked.append((name, cutoff, scores))
        eligible = [r for r in ranked if r[2]['worst_recall'] >= .90]
        # If no candidate meets the existing recall target, keep the original decision rule.
        name, cutoff, inner_metrics = max(eligible, key=lambda r: (
            r[2]['macro_f1'], -r[2]['normal_to_worst'], -candidates[r[0]], -r[1]
        )) if eligible else ranked[0]
        reference = anchors if name.endswith('_service') else None
        prob = baseline[test] if name == 'v2' else predict_prob(matrices[name], y, train, test, reference)
        selected_prob[test] = prob
        pred[test] = decisions(prob, cutoff)
        choices.append({'fold': fold, 'test_cycle_first': int(test[0]), 'test_cycle_last': int(test[-1]),
                        'features': name, 'threshold': cutoff, 'inner_recall_target_met': bool(eligible),
                        'inner': inner_metrics, 'outer': measures(y[test], pred[test])})
    pd.DataFrame({'cycle': base.index, 'fold': folds, 'actual_bar': y, 'baseline_bar': baseline_pred,
                  'predicted_bar': pred, 'baseline_p90': baseline[:, 0],
                  'selected_p90': selected_prob[:, 0]}).to_csv(output / 'oof.csv', index=False)
    if mode == 'threshold':
        threshold_reports(y, {'v2_baseline': (baseline, None),
                              'inner_selected_features': (selected_prob, pred)},
                          cutoffs, decisions, cost_ratios, output)
        components = [('accumulator', 'v2_baseline', y == 90, baseline_pred == 90),
                      ('accumulator', 'inner_selected', y == 90, pred == 90)]
        for component, column, worst in (('cooler', 'cooler_pct', 3), ('valve', 'valve_pct', 73),
                                         ('pump', 'pump_leak', 2)):
            target = data[column].to_numpy()
            levels = np.unique(target)
            predicted = np.empty_like(target)
            for train, test in outer:
                prob = predict_prob(base, target, train, test, levels=levels)
                predicted[test] = levels[prob.argmax(axis=1)]
            components.append((component, 'v2_baseline', target == worst, predicted == worst))
        alert_report(components, folds, output)
    final = measures(y, pred)
    return {'model': 'StandardScaler + LDA', 'mode': mode, 'candidate_widths': candidates,
            'service_reference_supplied': bool(anchors), 'target_macro_f1': .85,
            'baseline': measures(y, baseline_pred), 'nested': final,
            'target_met': final['macro_f1'] >= .85, 'folds': choices}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mode', choices=('features', 'threshold'), default='features')
    parser.add_argument('--output', type=Path, default=None)
    parser.add_argument('--service-windows', type=Path, help='Verified CSV with cycle and maintenance_id')
    parser.add_argument('--fn-cost-ratios', nargs='+', type=float, default=COST_RATIOS,
                        help='Relative cost per missed risk cycle, with false-alarm cost fixed at 1')
    args = parser.parse_args()
    if not np.isfinite(args.fn_cost_ratios).all() or min(args.fn_cost_ratios) <= 0:
        parser.error('--fn-cost-ratios must be positive and finite')
    output = args.output or features.OUT / f'accumulator_{args.mode}'
    output.mkdir(parents=True, exist_ok=True)
    with threadpool_limits(limits=1):
        data, base, fingerprint = audit()
        anchors = None
        if args.service_windows:
            ref = pd.read_csv(args.service_windows)
            if (ref.empty or not {'cycle', 'maintenance_id'} <= set(ref)
                    or ref[['cycle', 'maintenance_id']].isna().any().any()
                    or ref.cycle.duplicated().any() or not ref.cycle.isin(data.index).all()
                    or not data.loc[ref.cycle, 'accumulator_bar'].eq(130).all()
                    or not data.loc[ref.cycle, 'stable_flag'].eq(0).all()):
                raise ValueError('Service windows require unique known stable normal cycles with maintenance IDs')
            anchors = ref.set_index('cycle').maintenance_id.to_dict()
            fingerprint[args.service_windows.name] = hashlib.sha256(args.service_windows.read_bytes()).hexdigest()
        pd.Series(base.columns, name='feature').to_csv(output / 'feature_columns_415.csv', index=False)
        summary = experiment(data, base, args.mode, output, anchors, args.fn_cost_ratios)
        summary['runtime'] = {'python': sys.version.split()[0],
                              **{name: version(name) for name in ('numpy', 'pandas', 'scikit-learn',
                                                                  'scipy', 'threadpoolctl')}}
        summary['fn_cost_ratios'] = list(args.fn_cost_ratios) if args.mode == 'threshold' else []
        summary['sha256'] = fingerprint
    (output / 'summary.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
    print(json.dumps({k: summary[k] for k in ('baseline', 'nested', 'target_met')}, indent=2))


if __name__ == '__main__':
    main()
