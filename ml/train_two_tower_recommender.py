#!/usr/bin/env python3
"""
Train a Two-Tower neural recommender for Vietnamese news.

Dataset JSONL is produced by:
  npm run rec:build-two-tower-dataset -- --output data/two_tower_dataset.jsonl

Each row contains:
  user_embedding, article_embedding, dense_features, label
"""

import argparse
import json
import os
from typing import Dict, List

try:
    import numpy as np
    import torch
    from sklearn.metrics import average_precision_score, f1_score, roc_auc_score
    from sklearn.model_selection import train_test_split
    from torch import nn
    from torch.utils.data import DataLoader, TensorDataset
except ImportError as exc:
    raise SystemExit(
        "Missing ML dependencies. Install requirements first:\n"
        "python3 -m pip install -r requirements-ml.txt\n"
        f"Original error: {exc}"
    )


DENSE_FEATURES = [
    "recency_hours",
    "article_age_hours",
    "crawl_delay_hours",
    "is_stale",
    "popularity_log",
    "quality_score",
    "position",
    "rule_score",
    "has_event_cluster",
]


def normalize_feature(name: str, features: Dict) -> float:
    value = float(features.get(name, 0) or 0)
    if name in ("recency_hours", "article_age_hours"):
        return min(float(features.get(name, 9999) or 9999) / 168, 10)
    if name == "crawl_delay_hours":
        return min(value / 168, 10)
    if name == "position":
        return min(value / 50, 5)
    return value


def read_jsonl(path: str) -> List[Dict]:
    rows = []
    with open(path, "r", encoding="utf-8") as file:
        for line in file:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def normalize_dense(features: Dict, feature_names: List[str] = None) -> List[float]:
    names = feature_names or DENSE_FEATURES
    return [normalize_feature(name, features) for name in names]


def vectorize(rows: List[Dict]):
    user_embeddings = np.array([row["user_embedding"] for row in rows], dtype=np.float32)
    article_embeddings = np.array([row["article_embedding"] for row in rows], dtype=np.float32)
    dense_features = np.array([normalize_dense(row.get("dense_features", {})) for row in rows], dtype=np.float32)
    labels = np.array([row["label"] for row in rows], dtype=np.float32)
    return user_embeddings, article_embeddings, dense_features, labels


class TwoTowerRecommender(nn.Module):
    def __init__(self, embedding_dim: int, dense_dim: int, hidden_dim: int = 128, tower_dim: int = 64):
        super().__init__()
        self.user_tower = nn.Sequential(
            nn.Linear(embedding_dim, hidden_dim),
            nn.ReLU(),
            nn.Dropout(0.15),
            nn.Linear(hidden_dim, tower_dim),
        )
        self.article_tower = nn.Sequential(
            nn.Linear(embedding_dim, hidden_dim),
            nn.ReLU(),
            nn.Dropout(0.15),
            nn.Linear(hidden_dim, tower_dim),
        )
        self.rank_head = nn.Sequential(
            nn.Linear((tower_dim * 3) + dense_dim, hidden_dim),
            nn.ReLU(),
            nn.Dropout(0.15),
            nn.Linear(hidden_dim, 1),
        )

    def forward(self, user_embedding, article_embedding, dense_features):
        user_vector = nn.functional.normalize(self.user_tower(user_embedding), p=2, dim=1)
        article_vector = nn.functional.normalize(self.article_tower(article_embedding), p=2, dim=1)
        interaction = user_vector * article_vector
        features = torch.cat([user_vector, article_vector, interaction, dense_features], dim=1)
        return self.rank_head(features).squeeze(1)


def evaluate(model, loader, device):
    model.eval()
    labels = []
    probabilities = []
    with torch.no_grad():
        for user, article, dense, label in loader:
            user = user.to(device)
            article = article.to(device)
            dense = dense.to(device)
            logits = model(user, article, dense)
            probs = torch.sigmoid(logits).cpu().numpy()
            probabilities.extend(probs.tolist())
            labels.extend(label.numpy().tolist())

    labels_arr = np.array(labels)
    probs_arr = np.array(probabilities)
    preds = (probs_arr >= 0.5).astype(int)

    metrics = {
        "average_precision": float(average_precision_score(labels_arr, probs_arr)),
        "f1": float(f1_score(labels_arr, preds)),
    }
    if len(set(labels_arr.tolist())) > 1:
        metrics["roc_auc"] = float(roc_auc_score(labels_arr, probs_arr))
    return metrics


def main() -> int:
    parser = argparse.ArgumentParser(description="Train Two-Tower neural recommender.")
    parser.add_argument("--dataset", default="data/two_tower_dataset.jsonl")
    parser.add_argument("--output-dir", default="models/recommender-two-tower")
    parser.add_argument("--epochs", type=int, default=10)
    parser.add_argument("--batch-size", type=int, default=128)
    parser.add_argument("--learning-rate", type=float, default=1e-3)
    parser.add_argument("--test-size", type=float, default=0.2)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    rows = read_jsonl(args.dataset)
    if len(rows) < 50:
        raise RuntimeError(f"Need at least 50 rows to train Two-Tower, got {len(rows)}")

    y = [row["label"] for row in rows]
    if len(set(y)) < 2:
        raise RuntimeError("Need both positive and negative labels to train")

    train_rows, eval_rows = train_test_split(
        rows,
        test_size=args.test_size,
        random_state=args.seed,
        stratify=y,
    )

    train_user, train_article, train_dense, train_labels = vectorize(train_rows)
    eval_user, eval_article, eval_dense, eval_labels = vectorize(eval_rows)

    train_loader = DataLoader(
        TensorDataset(
            torch.tensor(train_user),
            torch.tensor(train_article),
            torch.tensor(train_dense),
            torch.tensor(train_labels),
        ),
        batch_size=args.batch_size,
        shuffle=True,
    )
    eval_loader = DataLoader(
        TensorDataset(
            torch.tensor(eval_user),
            torch.tensor(eval_article),
            torch.tensor(eval_dense),
            torch.tensor(eval_labels),
        ),
        batch_size=args.batch_size,
    )

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = TwoTowerRecommender(
        embedding_dim=train_user.shape[1],
        dense_dim=train_dense.shape[1],
    ).to(device)

    optimizer = torch.optim.AdamW(model.parameters(), lr=args.learning_rate, weight_decay=1e-4)
    loss_fn = nn.BCEWithLogitsLoss()

    best_metrics = {}
    best_ap = -1
    os.makedirs(args.output_dir, exist_ok=True)

    for epoch in range(1, args.epochs + 1):
        model.train()
        total_loss = 0
        for user, article, dense, label in train_loader:
            user = user.to(device)
            article = article.to(device)
            dense = dense.to(device)
            label = label.to(device)

            optimizer.zero_grad()
            logits = model(user, article, dense)
            loss = loss_fn(logits, label)
            loss.backward()
            optimizer.step()
            total_loss += loss.item()

        metrics = evaluate(model, eval_loader, device)
        metrics["epoch"] = epoch
        metrics["train_loss"] = total_loss / max(1, len(train_loader))
        print(json.dumps(metrics, ensure_ascii=False))

        if metrics["average_precision"] > best_ap:
            best_ap = metrics["average_precision"]
            best_metrics = metrics
            torch.save({
                "model_state_dict": model.state_dict(),
                "embedding_dim": train_user.shape[1],
                "dense_features": DENSE_FEATURES,
                "metrics": best_metrics,
            }, os.path.join(args.output_dir, "model.pt"))

    with open(os.path.join(args.output_dir, "metrics.json"), "w", encoding="utf-8") as file:
        json.dump(best_metrics, file, ensure_ascii=False, indent=2)

    print("Best metrics:")
    print(json.dumps(best_metrics, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
