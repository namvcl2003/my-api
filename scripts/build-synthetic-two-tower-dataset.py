#!/usr/bin/env python3
"""
Build a Kaggle-ready synthetic Two-Tower dataset from exported article data.

This is not a replacement for real user behavior. It is a controlled bootstrap
dataset for validating the training pipeline before the app has enough
recommendation_events.
"""

import argparse
import hashlib
import json
import math
import random
import re
from collections import defaultdict
from pathlib import Path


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


def l2_normalize(vector):
    norm = math.sqrt(sum(value * value for value in vector))
    if not norm:
        return vector
    return [value / norm for value in vector]


def hashing_embedding(text, dim=256):
    vector = [0.0] * dim
    tokens = re.findall(r"[\wÀ-ỹ]+", (text or "").lower())
    for token in tokens:
        digest = hashlib.md5(token.encode("utf-8")).hexdigest()
        index = int(digest[:8], 16) % dim
        sign = 1 if int(digest[8:10], 16) % 2 == 0 else -1
        vector[index] += sign
    return l2_normalize(vector)


def vector_add(left, right, weight=1.0):
    return [left[index] + right[index] * weight for index in range(len(left))]


def weighted_average(items, dim):
    vector = [0.0] * dim
    total_weight = 0.0
    for embedding, weight in items:
        vector = vector_add(vector, embedding, weight)
        total_weight += weight
    if not total_weight:
        return vector
    return l2_normalize([value / total_weight for value in vector])


def read_jsonl(path):
    rows = []
    with open(path, "r", encoding="utf-8") as file:
        for line in file:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def write_jsonl(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as file:
        for row in rows:
            file.write(json.dumps(row, ensure_ascii=False) + "\n")


def build_article_pool(rows, embedding_dim):
    articles = []
    for index, row in enumerate(rows):
        article_id = str(row.get("article_id") or f"article_{index}")
        text = row.get("text") or ""
        label = row.get("label") or "unknown"
        embedding = hashing_embedding(text, embedding_dim)
        articles.append({
            "article_id": article_id,
            "text": text,
            "category": label,
            "source": row.get("source") or "unknown",
            "url": row.get("url") or "",
            "embedding": embedding,
        })
    return articles


def sample_user_profiles(categories, user_count, rng):
    profiles = []
    category_list = sorted(categories)
    for user_index in range(user_count):
        preferred = rng.sample(category_list, k=min(rng.randint(1, 3), len(category_list)))
        blocked = [category for category in category_list if category not in preferred]
        profiles.append({
            "user_id": f"synthetic_user_{user_index:04d}",
            "preferred_categories": preferred,
            "negative_categories": rng.sample(blocked, k=min(rng.randint(1, 2), len(blocked))) if blocked else [],
        })
    return profiles


def build_rows(articles, user_count, positives_per_user, negatives_per_user, history_size, seed):
    rng = random.Random(seed)
    dim = len(articles[0]["embedding"])
    by_category = defaultdict(list)
    for article in articles:
        by_category[article["category"]].append(article)

    profiles = sample_user_profiles(by_category.keys(), user_count, rng)
    rows = []

    for profile in profiles:
        preferred_pool = [
            article
            for category in profile["preferred_categories"]
            for article in by_category[category]
        ]
        negative_pool = [
            article
            for category in profile["negative_categories"]
            for article in by_category[category]
        ] or [
            article
            for article in articles
            if article["category"] not in profile["preferred_categories"]
        ]

        if len(preferred_pool) < 2 or not negative_pool:
            continue

        rng.shuffle(preferred_pool)
        rng.shuffle(negative_pool)

        history_articles = preferred_pool[:history_size]
        history = []
        for item in history_articles:
            event_type = rng.choice(["click", "read", "bookmark", "reaction"])
            weight = {
                "click": 1.0,
                "read": 1.5,
                "reaction": 2.0,
                "bookmark": 2.5,
            }[event_type]
            history.append((item["embedding"], weight))

        user_embedding = weighted_average(history, dim)
        candidates = []

        positive_candidates = preferred_pool[history_size:history_size + positives_per_user]
        for position, article in enumerate(positive_candidates):
            event_type = rng.choice(["click", "read", "bookmark", "reaction"])
            candidates.append((article, 1, event_type, position))

        negative_candidates = negative_pool[:negatives_per_user]
        for offset, article in enumerate(negative_candidates):
            candidates.append((article, 0, "impression", len(candidates) + offset))

        rng.shuffle(candidates)
        for position, (article, label, event_type, original_position) in enumerate(candidates):
            article_age_hours = rng.randint(1, 24 * 21)
            crawl_delay_hours = rng.choice([
                rng.randint(0, 6),
                rng.randint(6, 48),
                rng.randint(48, 24 * 7),
            ])
            rows.append({
                "user_id": profile["user_id"],
                "article_id": article["article_id"],
                "label": label,
                "user_embedding": user_embedding,
                "article_embedding": article["embedding"],
                "dense_features": {
                    "recency_hours": article_age_hours,
                    "article_age_hours": article_age_hours,
                    "crawl_delay_hours": crawl_delay_hours,
                    "is_stale": 1 if article_age_hours > 168 or crawl_delay_hours > 48 else 0,
                    "popularity_log": round(rng.random(), 4),
                    "quality_score": round(rng.uniform(0.65, 1.0), 4),
                    "position": position,
                    "rule_score": round(rng.uniform(0.35, 0.95) if label else rng.uniform(0.05, 0.55), 4),
                    "has_event_cluster": rng.choice([0, 0, 0, 1]),
                },
                "meta": {
                    "category": article["category"],
                    "source": article["source"],
                    "event_types": [event_type],
                    "history_size": len(history_articles),
                    "embedding_model": "hashing_embedding_v1",
                    "synthetic": True,
                    "preferred_categories": profile["preferred_categories"],
                },
            })

    rng.shuffle(rows)
    return rows


def main():
    parser = argparse.ArgumentParser(description="Build synthetic Two-Tower dataset.")
    parser.add_argument("--input", default="data/category_dataset_sample.jsonl")
    parser.add_argument("--output", default="data/kaggle/two_tower_synthetic_dataset.jsonl")
    parser.add_argument("--users", type=int, default=120)
    parser.add_argument("--positives-per-user", type=int, default=8)
    parser.add_argument("--negatives-per-user", type=int, default=8)
    parser.add_argument("--history-size", type=int, default=8)
    parser.add_argument("--embedding-dim", type=int, default=256)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    source_rows = read_jsonl(args.input)
    articles = build_article_pool(source_rows, args.embedding_dim)
    rows = build_rows(
        articles=articles,
        user_count=args.users,
        positives_per_user=args.positives_per_user,
        negatives_per_user=args.negatives_per_user,
        history_size=args.history_size,
        seed=args.seed,
    )

    output = Path(args.output)
    write_jsonl(output, rows)

    positives = sum(1 for row in rows if row["label"] == 1)
    categories = sorted({article["category"] for article in articles})
    print(f"Exported {len(rows)} rows to {output}")
    print(f"- positives: {positives}")
    print(f"- negatives: {len(rows) - positives}")
    print(f"- users: {args.users}")
    print(f"- articles: {len(articles)}")
    print(f"- categories: {', '.join(categories)}")
    print(f"- embedding_dim: {args.embedding_dim}")


if __name__ == "__main__":
    main()
