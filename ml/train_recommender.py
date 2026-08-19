#!/usr/bin/env python3
"""
Train a simple ML recommender from recommendation_dataset.jsonl.

This is a first learned-ranker baseline for the thesis:
- Model: Logistic Regression
- Labels: positive user interactions vs impressions/skips
- Output: sklearn joblib model + metrics JSON
"""

import argparse
import json
import os
from typing import Dict, List

try:
    import joblib
    import numpy as np
    from sklearn.linear_model import LogisticRegression
    from sklearn.metrics import average_precision_score, f1_score, roc_auc_score
    from sklearn.model_selection import train_test_split
    from sklearn.pipeline import Pipeline
    from sklearn.preprocessing import StandardScaler
except ImportError as exc:
    raise SystemExit(
        "Missing ML dependencies. Install them first:\n"
        "python3 -m pip install scikit-learn joblib numpy\n"
        f"Original error: {exc}"
    )


FEATURE_NAMES = [
    "recommendation_score",
    "user_category_score",
    "recency_hours",
    "popularity_log",
    "quality_score",
    "same_source_impression",
    "position",
    "has_event_cluster",
]


def read_jsonl(path: str) -> List[Dict]:
    rows = []
    with open(path, "r", encoding="utf-8") as file:
        for line in file:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def vectorize(rows: List[Dict]):
    x = []
    y = []
    sample_weights = []

    for row in rows:
        features = row.get("features", {})
        x.append([float(features.get(name, 0) or 0) for name in FEATURE_NAMES])
        y.append(int(row.get("label", 0)))
        sample_weights.append(max(1.0, float(row.get("label_weight", 0) or 0)))

    return np.array(x), np.array(y), np.array(sample_weights)


def main() -> int:
    parser = argparse.ArgumentParser(description="Train ML recommendation baseline.")
    parser.add_argument("--dataset", default="data/recommendation_dataset.jsonl")
    parser.add_argument("--output-dir", default="models/recommender-logreg")
    parser.add_argument("--test-size", type=float, default=0.2)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    rows = read_jsonl(args.dataset)
    if len(rows) < 20:
        raise RuntimeError(f"Need at least 20 rows to train, got {len(rows)}")

    x, y, sample_weights = vectorize(rows)
    if len(set(y.tolist())) < 2:
        raise RuntimeError("Need both positive and negative labels to train")

    x_train, x_test, y_train, y_test, w_train, _ = train_test_split(
        x,
        y,
        sample_weights,
        test_size=args.test_size,
        random_state=args.seed,
        stratify=y,
    )

    model = Pipeline([
        ("scaler", StandardScaler()),
        ("classifier", LogisticRegression(max_iter=1000, class_weight="balanced")),
    ])

    model.fit(x_train, y_train, classifier__sample_weight=w_train)
    probabilities = model.predict_proba(x_test)[:, 1]
    predictions = (probabilities >= 0.5).astype(int)

    metrics = {
        "roc_auc": float(roc_auc_score(y_test, probabilities)),
        "average_precision": float(average_precision_score(y_test, probabilities)),
        "f1": float(f1_score(y_test, predictions)),
        "rows": len(rows),
        "positive_rate": float(y.mean()),
        "features": FEATURE_NAMES,
    }

    os.makedirs(args.output_dir, exist_ok=True)
    joblib.dump(model, os.path.join(args.output_dir, "model.joblib"))
    with open(os.path.join(args.output_dir, "metrics.json"), "w", encoding="utf-8") as file:
        json.dump(metrics, file, ensure_ascii=False, indent=2)

    print(json.dumps(metrics, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
