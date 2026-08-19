#!/usr/bin/env python3
"""
Batch inference for the Two-Tower recommender.

Input JSONL rows:
  { "request_id": "...", "user_embedding": [...], "article_embedding": [...], "dense_features": {...} }

Output JSONL rows:
  { "request_id": "...", "score": 0.83 }
"""

import argparse
import json

try:
    import torch
    from train_two_tower_recommender import TwoTowerRecommender, normalize_dense
except ImportError as exc:
    raise SystemExit(f"Missing dependencies or train module: {exc}")


def read_jsonl(path: str):
    rows = []
    with open(path, "r", encoding="utf-8") as file:
        for line in file:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Two-Tower batch inference.")
    parser.add_argument("--model", default="models/recommender-two-tower/model.pt")
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    checkpoint = torch.load(args.model, map_location="cpu")
    model = TwoTowerRecommender(
        embedding_dim=checkpoint["embedding_dim"],
        dense_dim=len(checkpoint["dense_features"]),
    )
    model.load_state_dict(checkpoint["model_state_dict"])
    model.eval()
    dense_features = checkpoint.get("dense_features")

    rows = read_jsonl(args.input)
    outputs = []

    with torch.no_grad():
        for row in rows:
            user = torch.tensor([row["user_embedding"]], dtype=torch.float32)
            article = torch.tensor([row["article_embedding"]], dtype=torch.float32)
            dense = torch.tensor([normalize_dense(row.get("dense_features", {}), dense_features)], dtype=torch.float32)
            score = torch.sigmoid(model(user, article, dense)).item()
            outputs.append({
                "request_id": row.get("request_id"),
                "article_id": row.get("article_id"),
                "score": score,
            })

    with open(args.output, "w", encoding="utf-8") as file:
        for row in outputs:
            file.write(json.dumps(row, ensure_ascii=False) + "\n")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
