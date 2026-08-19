#!/usr/bin/env python3
"""
Offline evaluation for recommender models.

This script evaluates ranking quality from a JSONL dataset built by:
  npm run rec:build-two-tower-dataset -- --output data/two_tower_dataset.jsonl

It compares:
- rule_score baseline
- embedding cosine baseline
- Two-Tower model score, if --model exists

Metrics:
- AUC
- Average Precision
- Precision@K
- Recall@K
- NDCG@K
- HitRate@K
"""

import argparse
import json
import math
import os
from collections import defaultdict
from typing import Dict, List

try:
    import numpy as np
    from sklearn.metrics import average_precision_score, roc_auc_score
except ImportError as exc:
    raise SystemExit(
        "Missing dependencies. Install requirements first:\n"
        "python3 -m pip install -r requirements-ml.txt\n"
        f"Original error: {exc}"
    )

try:
    import torch
    from train_two_tower_recommender import TwoTowerRecommender, normalize_dense
except ImportError:
    torch = None
    TwoTowerRecommender = None
    normalize_dense = None


def read_jsonl(path: str) -> List[Dict]:
    rows = []
    with open(path, "r", encoding="utf-8") as file:
        for line in file:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def cosine(left: List[float], right: List[float]) -> float:
    if not left or not right or len(left) != len(right):
        return 0.0
    dot = sum(a * b for a, b in zip(left, right))
    left_norm = math.sqrt(sum(a * a for a in left))
    right_norm = math.sqrt(sum(b * b for b in right))
    if not left_norm or not right_norm:
        return 0.0
    return dot / (left_norm * right_norm)


def load_two_tower(model_path: str):
    if not model_path or not os.path.exists(model_path) or torch is None:
        return None

    checkpoint = torch.load(model_path, map_location="cpu")
    model = TwoTowerRecommender(
        embedding_dim=checkpoint["embedding_dim"],
        dense_dim=len(checkpoint["dense_features"]),
    )
    model.load_state_dict(checkpoint["model_state_dict"])
    model.eval()
    return model


def two_tower_scores(rows: List[Dict], model) -> List[float]:
    if model is None:
        return []

    scores = []
    with torch.no_grad():
        for row in rows:
            user = torch.tensor([row["user_embedding"]], dtype=torch.float32)
            article = torch.tensor([row["article_embedding"]], dtype=torch.float32)
            dense = torch.tensor([normalize_dense(row.get("dense_features", {}))], dtype=torch.float32)
            score = torch.sigmoid(model(user, article, dense)).item()
            scores.append(score)
    return scores


def dcg(labels: List[int]) -> float:
    return sum((2 ** label - 1) / math.log2(index + 2) for index, label in enumerate(labels))


def ranking_metrics(rows: List[Dict], scores: List[float], k_values: List[int]) -> Dict:
    grouped = defaultdict(list)
    for row, score in zip(rows, scores):
      grouped[row["user_id"]].append((score, int(row["label"])))

    metrics = {}
    valid_users = 0
    accum = {
        f"precision@{k}": 0.0 for k in k_values
    }
    accum.update({f"recall@{k}": 0.0 for k in k_values})
    accum.update({f"ndcg@{k}": 0.0 for k in k_values})
    accum.update({f"hitrate@{k}": 0.0 for k in k_values})

    for items in grouped.values():
        positives = sum(label for _, label in items)
        if positives == 0:
            continue
        valid_users += 1
        ranked = sorted(items, key=lambda item: item[0], reverse=True)
        ideal = sorted([label for _, label in items], reverse=True)

        for k in k_values:
            top = ranked[:k]
            top_labels = [label for _, label in top]
            hits = sum(top_labels)
            accum[f"precision@{k}"] += hits / max(1, len(top))
            accum[f"recall@{k}"] += hits / positives
            ideal_dcg = dcg(ideal[:k])
            accum[f"ndcg@{k}"] += (dcg(top_labels) / ideal_dcg) if ideal_dcg else 0
            accum[f"hitrate@{k}"] += 1.0 if hits > 0 else 0.0

    for name, value in accum.items():
        metrics[name] = value / valid_users if valid_users else 0.0
    metrics["evaluated_users"] = valid_users
    return metrics


def classification_metrics(labels: List[int], scores: List[float]) -> Dict:
    if len(set(labels)) < 2:
        return {
            "auc": None,
            "average_precision": None,
        }
    return {
        "auc": float(roc_auc_score(labels, scores)),
        "average_precision": float(average_precision_score(labels, scores)),
    }


def evaluate_model(name: str, rows: List[Dict], scores: List[float], k_values: List[int]) -> Dict:
    labels = [int(row["label"]) for row in rows]
    result = {
        "model": name,
        "rows": len(rows),
        "positive_rate": sum(labels) / len(labels) if labels else 0,
    }
    result.update(classification_metrics(labels, scores))
    result.update(ranking_metrics(rows, scores, k_values))
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate recommender ranking quality.")
    parser.add_argument("--dataset", default="data/two_tower_dataset.jsonl")
    parser.add_argument("--model", default="models/recommender-two-tower/model.pt")
    parser.add_argument("--output", default="models/recommender-evaluation.json")
    parser.add_argument("--k", default="5,10,20")
    args = parser.parse_args()

    rows = read_jsonl(args.dataset)
    if not rows:
        raise RuntimeError(f"No rows found in {args.dataset}")

    k_values = [int(value.strip()) for value in args.k.split(",") if value.strip()]

    model_results = []
    rule_scores = [
        float(row.get("dense_features", {}).get("rule_score", 0) or 0)
        for row in rows
    ]
    cosine_scores = [
        max(0.0, min(1.0, (cosine(row["user_embedding"], row["article_embedding"]) + 1) / 2))
        for row in rows
    ]

    model_results.append(evaluate_model("rule_score_baseline", rows, rule_scores, k_values))
    model_results.append(evaluate_model("embedding_cosine_baseline", rows, cosine_scores, k_values))

    model = load_two_tower(args.model)
    if model is not None:
        model_results.append(evaluate_model("two_tower", rows, two_tower_scores(rows, model), k_values))

    output = {
        "dataset": args.dataset,
        "model_path": args.model if os.path.exists(args.model) else None,
        "results": model_results,
    }

    os.makedirs(os.path.dirname(args.output), exist_ok=True)
    with open(args.output, "w", encoding="utf-8") as file:
        json.dump(output, file, ensure_ascii=False, indent=2)

    print(json.dumps(output, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
