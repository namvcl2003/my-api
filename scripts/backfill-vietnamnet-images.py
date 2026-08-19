#!/usr/bin/env python3
"""
Backfill missing image_url for Vietnamnet articles.

Usage:
  conda run -n ml_env python scripts/backfill-vietnamnet-images.py --dry-run --limit 20
  conda run -n ml_env python scripts/backfill-vietnamnet-images.py --limit 100
"""

import argparse
import os
import sys
from pathlib import Path
from datetime import datetime

from pymongo import MongoClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from crawler.Crawformongo import VietnamnetScraper  # noqa: E402


def load_env_file(path: Path) -> None:
    if not path.exists():
        return

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def main() -> int:
    parser = argparse.ArgumentParser(description="Backfill Vietnamnet image_url.")
    parser.add_argument("--limit", type=int, default=100)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    load_env_file(ROOT / ".env")
    mongo_uri = os.getenv("MONGODB_URI")
    database_name = os.getenv("MONGODB_DATABASE", "news_database")
    if not mongo_uri:
        raise RuntimeError("MONGODB_URI is required in .env or environment")

    client = MongoClient(mongo_uri)
    collection = client[database_name]["news_articles"]
    scraper = VietnamnetScraper()

    query = {
        "source": "vietnamnet",
        "$or": [
            {"image_url": {"$exists": False}},
            {"image_url": None},
            {"image_url": ""},
            {"image_url": {"$regex": "^data:", "$options": "i"}},
            {"image_url": {"$regex": "logo|icon|placeholder|google-news", "$options": "i"}},
        ],
    }

    docs = list(
        collection.find(query, {"_id": 1, "url": 1, "title": 1})
        .sort("crawl_timestamp", -1)
        .limit(args.limit)
    )
    print(f"[Backfill] Vietnamnet articles needing image: {len(docs)}")
    if args.dry_run:
        print("[Backfill] DRY RUN - not writing to DB")

    updated = 0
    failed = 0
    for index, doc in enumerate(docs, 1):
        url = doc.get("url")
        title = (doc.get("title") or "")[:80]
        if not url:
            failed += 1
            continue

        article = scraper.scrape_article(url)
        image_url = article.image_url if article else ""

        if image_url:
            updated += 1
            print(f"[{index}/{len(docs)}] OK {doc['_id']} | {image_url}")
            if not args.dry_run:
                collection.update_one(
                    {"_id": doc["_id"]},
                    {
                        "$set": {
                            "image_url": image_url,
                            "image_backfilled_at": datetime.utcnow(),
                        }
                    },
                )
        else:
            failed += 1
            print(f"[{index}/{len(docs)}] FAIL {doc['_id']} | {title}")

    print(f"[Backfill] Done. updated={updated}, failed={failed}")
    client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

