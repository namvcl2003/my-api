#!/usr/bin/env python3
"""
Backfill/sửa lại published_at cho bài viết đã crawl trước khi 2 lỗi sau được vá trong
crawler/Crawformongo.py:
  1. VnExpressScraper chưa từng gọi parse_datetime() -> published_at rỗng với MỌI bài VnExpress.
  2. Nhánh regex trong NewsScraper.parse_datetime() trả về datetime "naive" (không gắn múi giờ)
     mang giờ địa phương VN, bị Mongo lưu thẳng như UTC -> published_at bị lệch sớm ~7 tiếng cho
     các bài đi qua nhánh này (chủ yếu vietnamnet).

Quét TOÀN BỘ bài có publish_date, tính lại published_at bằng đúng parse_datetime() (đã sửa) —
chỉ ghi đè nếu published_at đang rỗng, hoặc lệch giá trị tính lại quá 1 giờ (bắt đúng các bài bị
lỗi #2, không đụng bài vốn đã đúng).
"""

import argparse
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(__file__) + '/../crawler')
from Crawformongo import NewsScraper  # noqa: E402

from pymongo import MongoClient, UpdateOne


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


def to_utc_naive(value):
    """Chuẩn hoá về datetime naive UTC để so sánh/lưu nhất quán với các giá trị cũ trong DB
    (được Mongo lưu implicit-UTC)."""
    if value.tzinfo is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def main() -> int:
    parser = argparse.ArgumentParser(description="Backfill/sửa lại published_at từ publish_date.")
    parser.add_argument("--limit", type=int, default=0, help="0 = toàn bộ")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    load_env_file()
    mongo_uri = os.getenv("MONGODB_URI")
    database_name = os.getenv("MONGODB_DATABASE", "news_database")
    if not mongo_uri:
        raise RuntimeError("MONGODB_URI is required")

    client = MongoClient(mongo_uri)
    db = client[database_name]
    articles_collection = db["news_articles"]

    scraper = NewsScraper()  # chỉ để tái dùng parse_datetime(), không gọi network

    query = {"publish_date": {"$exists": True, "$ne": ""}}
    cursor = articles_collection.find(query, {"_id": 1, "source": 1, "publish_date": 1, "published_at": 1})
    if args.limit:
        cursor = cursor.limit(args.limit)

    stats_by_source = {}
    ops = []
    examples = []

    for doc in cursor:
        source = doc.get("source") or "unknown"
        stats = stats_by_source.setdefault(source, {"scanned": 0, "filled": 0, "corrected": 0})
        stats["scanned"] += 1

        parsed = scraper.parse_datetime(doc.get("publish_date"))
        if not parsed:
            continue
        parsed_naive = to_utc_naive(parsed)

        current = doc.get("published_at")
        if current is None:
            stats["filled"] += 1
            action = "filled"
        else:
            current_naive = current if current.tzinfo is None else to_utc_naive(current)
            if abs((parsed_naive - current_naive).total_seconds()) <= 3600:
                continue
            stats["corrected"] += 1
            action = "corrected"

        if len(examples) < 10:
            examples.append(f"  [{action}] {source} {doc['_id']}: {current} -> {parsed_naive}")

        ops.append(UpdateOne({"_id": doc["_id"]}, {"$set": {"published_at": parsed_naive}}))

    print(f"Quét xong{' (dry-run)' if args.dry_run else ''}:")
    for source, stats in sorted(stats_by_source.items()):
        print(f"- {source}: quét {stats['scanned']}, sẽ set mới {stats['filled']}, sẽ sửa lệch giờ {stats['corrected']}")
    print(f"Tổng thao tác ghi: {len(ops)}")
    if examples:
        print("Ví dụ:")
        for line in examples:
            print(line)

    if not args.dry_run and ops:
        BATCH = 1000
        for i in range(0, len(ops), BATCH):
            articles_collection.bulk_write(ops[i:i + BATCH], ordered=False)
        print(f"Đã ghi {len(ops)} bản cập nhật published_at.")

    client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
