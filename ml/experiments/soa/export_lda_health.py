"""Export held-out sensor predictions for the simulator model feed."""
# 화면 결과 파일(ml/models/uci-lda-health.json)을 만든다.
# 각 사이클은 그 사이클이 든 블록을 학습에서 뺀 모델로 예측한다(시간 순서 블록 5-fold, D3·D16).
# 사이클마다 LDA 등급·확률, 건강 지수, 판단 근거(센서별 기여도)를 담는다.

import argparse
import json
from pathlib import Path

import numpy as np
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import f1_score, mean_absolute_error
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from threadpoolctl import threadpool_limits

from features import ROOT, SENSORS, health_index, load


GRADES = {
    "cooler": {100: "normal", 20: "caution", 3: "risk"},
    "valve": {100: "normal", 90: "observe", 80: "caution", 73: "risk"},
    "pump": {0: "normal", 1: "caution", 2: "risk"},
    "acc": {130: "normal", 115: "observe", 100: "caution", 90: "risk"},
}


def summarize_contributions(values, baseline, total):
    """센서별 기여도 중 크기 상위 4개만 남기고 나머지는 'other'로 합친다(화면·메일의 판단 근거 표)."""
    ranked = sorted(zip(SENSORS, values), key=lambda item: abs(item[1]), reverse=True)
    top = ranked[:4]
    top.append(("other", sum(value for _, value in ranked[4:])))
    return {
        "baseline": round(float(baseline), 5),
        "total": round(float(total), 5),
        "contributions": [{"sensor": sensor, "value": round(float(value), 5)} for sensor, value in top],
    }


def explain_health(model, features, sensor_columns, feature_sensors):
    """건강 지수 예측을 센서별 몫으로 나눈다. 기준값 + 센서 몫의 합 = 예측값이 되도록 계산한다.

    RF: 트리마다 루트에서 잎까지 내려가며 노드 값이 바뀐 만큼을 그 분기 특징의 센서에 더한다(Saabas 방식).
    Ridge: 표준화한 특징 × 계수를 센서별로 더한다.
    """
    if isinstance(model, RandomForestRegressor):
        values = features.to_numpy(dtype=np.float32)
        contributions = np.zeros((len(features), len(SENSORS)))
        baseline = 0.0
        for estimator in model.estimators_:
            tree = estimator.tree_
            branch_nodes = np.flatnonzero(tree.children_left != -1)
            children = np.concatenate((tree.children_left[branch_nodes], tree.children_right[branch_nodes]))
            parents = np.tile(branch_nodes, 2)
            node_values = tree.value[:, 0, 0]
            changes = np.zeros(tree.node_count)
            changes[children] = node_values[children] - node_values[parents]
            sensors = np.zeros(tree.node_count, dtype=int)
            sensors[children] = feature_sensors[tree.feature[parents]]
            samples, nodes = estimator.decision_path(values).nonzero()
            np.add.at(contributions, (samples, sensors[nodes]), changes[nodes])
            baseline += node_values[0]
        return baseline / len(model.estimators_), contributions / len(model.estimators_)
    effects = model[0].transform(features) * model[-1].coef_
    return model[-1].intercept_, np.column_stack([effects[:, columns].sum(axis=1) for columns in sensor_columns])


def export(output: Path):
    """블록 5-fold로 2,205 사이클 전체를 예측해 결과 파일로 쓴다. 기여도 합이 예측과 맞는지 assert로 확인한다."""
    _, features, labels = load()
    if features.shape != (2205, 415) or not np.isfinite(features.to_numpy()).all():
        raise ValueError("Expected 415 finite v2 features for each of the 2,205 UCI cycles")
    health_targets = health_index(labels)
    sensor_columns = [np.flatnonzero(features.columns.str.startswith(sensor + "_")) for sensor in SENSORS]
    feature_sensors = np.empty(features.shape[1], dtype=int)
    for sensor_index, columns in enumerate(sensor_columns):
        feature_sensors[columns] = sensor_index
    rows = [{"sourceCycle": cycle + 1, "components": {}} for cycle in range(len(features))]
    with threadpool_limits(limits=2):
        for part, grades in GRADES.items():
            target = labels[part].to_numpy()
            health_target = health_targets[part].to_numpy()
            predictions = np.empty_like(target)
            health_points = np.empty(len(features))
            for train, held_out in KFold(5, shuffle=False).split(features):
                train_features, test_features = features.iloc[train], features.iloc[held_out]
                classifier = make_pipeline(StandardScaler(), LinearDiscriminantAnalysis())
                classifier.fit(train_features, target[train])
                health_model = (
                    RandomForestRegressor(n_estimators=300, n_jobs=4, random_state=0)
                    if part in ("pump", "valve") else make_pipeline(StandardScaler(), Ridge(alpha=1.0, solver="svd"))
                )
                health_model.fit(train_features, health_target[train])
                raw_health = health_model.predict(test_features)
                health = np.clip(raw_health, 0.0, 1.0)
                health_baseline, health_effects = explain_health(health_model, test_features, sensor_columns, feature_sensors)
                np.testing.assert_allclose(health_baseline + health_effects.sum(axis=1), raw_health, atol=1e-8)
                scores = classifier.decision_function(test_features)
                scaled = classifier[0].transform(test_features)
                lda = classifier[-1]
                order = np.argsort(scores, axis=1)
                best, second = order[:, -1], order[:, -2]
                # LDA 판단 근거: 1순위 등급과 2순위 등급의 판별 점수 차이를 특징별로 나눈 값 (합 = 점수 차이).
                contributions = scaled * (lda.coef_[best] - lda.coef_[second])
                lda_baseline = lda.intercept_[best] - lda.intercept_[second]
                margin = scores[np.arange(len(held_out)), best] - scores[np.arange(len(held_out)), second]
                np.testing.assert_allclose(lda_baseline + contributions.sum(axis=1), margin, atol=1e-8)
                probabilities = classifier.predict_proba(test_features)
                predictions[held_out] = lda.classes_[best]
                health_points[held_out] = health
                for index, cycle in enumerate(held_out):
                    sensor_scores = [contributions[index, columns].sum() for columns in sensor_columns]
                    ranked = sorted(zip(SENSORS, sensor_scores), key=lambda entry: abs(entry[1]), reverse=True)
                    evidence = "LDA 센서 기여도(판정 등급과 차순위 등급 비교): " + ", ".join(
                        f"{sensor} ({value:+.2f})" for sensor, value in ranked[:3]
                    )
                    rows[cycle]["components"]["accumulator" if part == "acc" else part] = {
                        "predicted": grades[predictions[cycle]],
                        # FR-02: probability of every grade (sums to 1), keyed by screen severity.
                        "probabilities": {grades[label]: round(float(value), 4)
                                          for label, value in zip(lda.classes_, probabilities[index])},
                        "health": round(float(health[index]), 4),
                        "evidence": evidence,
                        "explanation": {
                            "lda": {**summarize_contributions(sensor_scores, lda_baseline[index], margin[index]),
                                    "alternative": grades[lda.classes_[second[index]]]},
                            "health": {**summarize_contributions(health_effects[index], health_baseline, raw_health[index]),
                                       "method": "RF" if part in ("pump", "valve") else "Ridge"},
                        },
                    }
            print(f"{part}: macro F1={f1_score(target, predictions, average='macro'):.3f}, "
                  f"HI MAE={mean_absolute_error(health_target, health_points):.3f}", flush=True)
    artifact = {"rigId": "HYD-01", "version": "lda-hi-v2-block5-v2", "cycles": rows}
    temporary = output.with_suffix(".tmp")
    temporary.write_text(json.dumps(artifact, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    temporary.replace(output)
    print(f"Exported {len(rows)} cycles using {features.shape[1]} features to {output}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "ml" / "models" / "uci-lda-health.json")
    args = parser.parse_args()
    export(args.output)
