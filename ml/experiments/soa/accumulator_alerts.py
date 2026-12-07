"""Report risk-threshold sensitivity and chronological alert episodes."""
import numpy as np
import pandas as pd
from sklearn.metrics import average_precision_score, precision_recall_curve

COST_RATIOS = (1., 5., 10.)


def risk_counts(actual, predicted, normal):
    return {'tp': int((actual & predicted).sum()),
            'fn': int((actual & ~predicted).sum()),
            'fp': int((~actual & predicted).sum()),
            'tn': int((~actual & ~predicted).sum()),
            'normal_to_risk': int((normal & predicted).sum())}


def threshold_reports(y, variants, cutoffs, decide, ratios, output):
    rows, curves = [], []
    actual = y == 90
    for name, (prob, selected) in variants.items():
        scores = prob[:, 0]
        precision, recall, thresholds = precision_recall_curve(actual, scores)
        ap = average_precision_score(actual, scores)
        curves.append(pd.DataFrame({'variant': name, 'precision': precision,
                                    'recall': recall, 'score_threshold': np.r_[thresholds, np.nan],
                                    'average_precision': ap}))
        policies = [(cutoff, decide(prob, cutoff)) for cutoff in cutoffs]
        if selected is not None:
            policies.append(('inner_selected_by_fold', selected))
        for cutoff, pred in policies:
            counts = risk_counts(actual, pred == 90, y == 130)
            tp, fn, fp = (counts[key] for key in ('tp', 'fn', 'fp'))
            for ratio in ratios:
                rows.append({'variant': name, 'threshold': cutoff, **counts,
                             'precision': tp / (tp + fp) if tp + fp else np.nan,
                             'recall': tp / (tp + fn),
                             'fn_cost_units': ratio, 'fp_cost_units': 1,
                             'total_cost_units': ratio * fn + fp})
    pd.DataFrame(rows).to_csv(output / 'threshold_sensitivity.csv', index=False)
    pd.concat(curves, ignore_index=True).to_csv(output / 'precision_recall_curve.csv', index=False)


def alert_counts(actual, predicted, folds, confirmations):
    """Replay each test block separately; emit once per uninterrupted risk run."""
    streak = alarms = bad_alarms = hit_episodes = episodes = 0
    delays, episode_start = [], None
    episode_hit = False
    for i, (is_risk, predicts_risk) in enumerate(zip(actual, predicted, strict=True)):
        new_fold = i == 0 or folds[i] != folds[i - 1]
        if new_fold or not is_risk:
            episode_start = None
            episode_hit = False
        if is_risk and episode_start is None:
            episode_start = i
            episodes += 1
        if new_fold:
            streak = 0
        streak = streak + 1 if predicts_risk else 0
        if streak == confirmations:
            alarms += 1
            bad_alarms += int(not is_risk)
            if is_risk and not episode_hit:
                delays.append(i - episode_start)
                hit_episodes += 1
                episode_hit = True
    return {'notifications': alarms, 'false_notifications': bad_alarms,
            'risk_episodes': episodes, 'detected_risk_episodes': hit_episodes,
            'missed_risk_episodes': episodes - hit_episodes,
            'median_delay_cycles': float(np.median(delays)) if delays else np.nan,
            'max_delay_cycles': max(delays, default=np.nan)}


def alert_report(components, folds, output):
    rows = []
    for component, variant, actual, predicted in components:
        rows.append({'component': component, 'variant': variant,
                     'policy': 'every_predicted_risk_cycle',
                     'notifications': int(predicted.sum()),
                     'false_notifications': int((predicted & ~actual).sum())})
        for k in (1, 2, 3):
            rows.append({'component': component, 'variant': variant,
                         'policy': f'once_per_risk_run_confirm_{k}',
                         **alert_counts(actual, predicted, folds, k)})
    counts = pd.DataFrame(rows)
    counts['evaluated_cycles'] = len(folds)
    counts['notifications_per_1000_cycles'] = counts.notifications * 1000 / len(folds)
    counts.to_csv(output / 'alerts_by_component.csv', index=False)
