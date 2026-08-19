#!/usr/bin/env python3
"""
Export a balanced category dataset from MongoDB for PhoBERT fine-tuning.

Output format: JSONL
Each line:
{"text": "...", "label": "Kinh tế", "article_id": "...", "source": "...", "url": "..."}
"""

import argparse
import json
import os
import random
import re
from collections import defaultdict
from typing import Dict, List

from pymongo import MongoClient


SOURCE_CATEGORY_MAP = {
    "Xã hội": "Thời sự",
    "Thời sự": "Thời sự",
    "Kinh doanh": "Kinh tế",
    "Kinh tế": "Kinh tế",
    "Bất động sản": "Kinh tế",
    "Số hóa": "Công nghệ",
    "Công nghệ": "Công nghệ",
    "Khoa học": "Công nghệ",
    "Startup": "Công nghệ",
    "Thể thao": "Thể thao",
    "Giải trí": "Giải trí",
    "Sức khỏe": "Sức khỏe",
    "Đời sống": "Sức khỏe",
    "Giáo dục": "Giáo dục",
    "Pháp luật": "Pháp luật",
    "Du lịch": "Du lịch",
    "Thế giới": "Quốc tế",
    "Quốc tế": "Quốc tế",
}


def load_env_file(path: str = ".env") -> None:
    if not os.path.exists(path):
        return

    with open(path, "r", encoding="utf-8") as file:
        for raw_line in file:
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def build_text(article: Dict, max_content_chars: int) -> str:
    parts = [
        article.get("title") or "",
        article.get("raw_summary") or article.get("summary") or "",
        (article.get("raw_content") or article.get("content") or "")[:max_content_chars],
    ]
    return clean_text(". ".join(part for part in parts if part))


def get_label(article: Dict) -> str:
    raw = article.get("original_category") or article.get("category") or ""
    return SOURCE_CATEGORY_MAP.get(raw, raw)


def main() -> int:
    parser = argparse.ArgumentParser(description="Export category dataset for PhoBERT fine-tuning.")
    parser.add_argument("--output", default="data/category_dataset.jsonl")
    parser.add_argument("--limit-per-label", type=int, default=2000)
    parser.add_argument("--min-text-length", type=int, default=80)
    parser.add_argument("--max-content-chars", type=int, default=1200)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    random.seed(args.seed)
    load_env_file()

    mongo_uri = os.getenv("MONGODB_URI")
    database_name = os.getenv("MONGODB_DATABASE", "news_database")
    if not mongo_uri:
        raise RuntimeError("MONGODB_URI is required")

    client = MongoClient(mongo_uri)
    collection = client[database_name]["news_articles"]

    query = {
        "title": {"$exists": True, "$ne": ""},
        "category": {"$exists": True, "$ne": ""},
        "$or": [
            {"crawl_status": {"$in": ["success", "partial"]}},
            {"crawl_status": {"$exists": False}},
        ],
    }

    buckets: Dict[str, List[Dict]] = defaultdict(list)
    for article in collection.find(query):
        label = get_label(article)
        if label not in SOURCE_CATEGORY_MAP.values():
            continue

        text = build_text(article, args.max_content_chars)
        if len(text) < args.min_text_length:
            continue

        buckets[label].append({
            "text": text,
            "label": label,
            "article_id": article.get("_id"),
            "source": article.get("source"),
            "url": article.get("url"),
            "original_category": article.get("original_category") or article.get("category"),
        })

    rows = []
    stats = {}
    for label, items in buckets.items():
        random.shuffle(items)
        selected = items[:args.limit_per_label]
        rows.extend(selected)
        stats[label] = len(selected)

    random.shuffle(rows)
    os.makedirs(os.path.dirname(args.output), exist_ok=True)
    with open(args.output, "w", encoding="utf-8") as file:
        for row in rows:
            file.write(json.dumps(row, ensure_ascii=False) + "\n")

    print(f"Exported {len(rows)} rows to {args.output}")
    for label, count in sorted(stats.items()):
        print(f"- {label}: {count}")

    client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
