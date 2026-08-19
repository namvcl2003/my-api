#!/usr/bin/env python3
"""
Phân loại lại category cho TOÀN BỘ bài báo hiện có trong CSDL bằng model PhoBERT mới
(phobert_news_classifier_v3, 14 nhãn khớp category chuẩn của app).

Khác với nlp_worker.py --reprocess: script này CHỈ cập nhật các field liên quan category
(category, original_category, classification_confidence, classification_method) — không đụng
tới ai_summary/summary_status/nlp_status, để không vô tình đánh dấu "đã xử lý NLP xong" cho các
bài mới chỉ được phân loại lại category chứ chưa qua tóm tắt.

Dùng lại NlpWorker.classify() từ nlp_worker.py — không viết lại logic phân loại.

Cách chạy:
    python3 crawler/reclassify_categories.py --dry-run --limit 20     # thử trước, không ghi DB
    python3 crawler/reclassify_categories.py                          # chạy thật, toàn bộ CSDL
    python3 crawler/reclassify_categories.py --limit 500              # chỉ 500 bài đầu tiên
"""

import argparse
import os
import sys
import time
from collections import Counter
from datetime import datetime
from typing import Dict

from pymongo import MongoClient

# Import lại đúng NlpWorker/load_env_file từ nlp_worker.py — cùng thư mục crawler/, tránh chép
# lại logic load model/kết nối Mongo.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from nlp_worker import NlpWorker, load_env_file  # noqa: E402


def build_reclassify_query() -> Dict:
    """Toàn bộ bài có content, không lọc theo nlp_status — khác build_query() trong
    nlp_worker.py (chỉ nhắm bài 'pending'). Ở đây cố tình lấy CẢ bài đã xong NLP lẫn bài còn
    tồn đọng, vì mục tiêu là áp model category mới cho toàn bộ kho dữ liệu hiện có."""
    return {
        "$and": [
            {
                "$or": [
                    {"crawl_status": {"$in": ["success", "partial"]}},
                    {"crawl_status": {"$exists": False}},
                    {"crawl_status": None},
                ]
            },
            {"content": {"$exists": True, "$ne": ""}},
        ]
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Re-classify category for all articles using the new PhoBERT model.")
    parser.add_argument("--limit", type=int, default=0, help="Số bài tối đa xử lý (0 = toàn bộ)")
    parser.add_argument("--dry-run", action="store_true", help="Chỉ in kết quả, không ghi vào MongoDB")
    parser.add_argument("--phobert-category-model", type=str, default=None,
                         help="Override PHOBERT_CATEGORY_MODEL env variable")
    parser.add_argument("--confidence-threshold", type=float, default=None,
                         help="Override NLP_CONFIDENCE_THRESHOLD env variable (mặc định 0.8, "
                              "giống nlp_worker.py — dưới ngưỡng này thì giữ nguyên category cũ)")
    args = parser.parse_args()

    load_env_file()

    if args.phobert_category_model:
        os.environ["PHOBERT_CATEGORY_MODEL"] = args.phobert_category_model
    if args.confidence_threshold is not None:
        os.environ["NLP_CONFIDENCE_THRESHOLD"] = str(args.confidence_threshold)

    # Không cần ViT5 cho việc phân loại category — bỏ trống để NlpWorker() không tải model tóm
    # tắt (nặng, chậm khởi động, không dùng tới trong script này).
    os.environ["VIT5_MODEL"] = ""
    os.environ["CATEGORY_BI_ENCODER_MODEL"] = os.environ.get("CATEGORY_BI_ENCODER_MODEL", "")

    mongo_uri = os.getenv("MONGODB_URI")
    database_name = os.getenv("MONGODB_DATABASE", "news_database")
    if not mongo_uri:
        raise RuntimeError("MONGODB_URI is required. Set it in .env or environment.")

    client = MongoClient(
        mongo_uri,
        serverSelectionTimeoutMS=30000,
        connectTimeoutMS=30000,
        socketTimeoutMS=60000,
    )
    collection = client[database_name]["news_articles"]

    worker = NlpWorker(categories_collection=client[database_name]["categories"])
    if worker.category_pipe is None:
        raise RuntimeError(
            "PHOBERT_CATEGORY_MODEL chưa cấu hình hoặc model không tải được — "
            "kiểm tra lại .env / đường dẫn model trước khi chạy script này."
        )
    confidence_threshold = float(os.getenv("NLP_CONFIDENCE_THRESHOLD", "0.8"))
    print(f"[Reclassify] PhoBERT model: {worker.phobert_model}")
    print(f"[Reclassify] Confidence threshold: {confidence_threshold}")
    print(f"[Reclassify] device={worker.device}")

    query = build_reclassify_query()
    cursor = collection.find(query, {"_id": 1}).sort("crawl_timestamp", -1)
    if args.limit > 0:
        cursor = cursor.limit(args.limit)
    article_ids = [doc["_id"] for doc in cursor]
    total = len(article_ids)
    print(f"[Reclassify] Tổng số bài sẽ xử lý: {total}")
    if args.dry_run:
        print("[Reclassify] DRY RUN — không ghi vào MongoDB")

    before_counts: Counter = Counter()
    after_counts: Counter = Counter()
    changed = 0
    low_confidence = 0
    processed = 0
    start = datetime.utcnow()

    for article_id in article_ids:
        article = collection.find_one({"_id": article_id})
        if not article:
            continue

        old_category = article.get("category") or ""
        category, confidence, category_model = worker.classify(article)

        if confidence < confidence_threshold:
            category = old_category or category
            category_model = f"{category_model}:low_confidence"
            low_confidence += 1

        before_counts[old_category] += 1
        after_counts[category] += 1
        if category != old_category:
            changed += 1

        processed += 1
        elapsed = (datetime.utcnow() - start).total_seconds()
        avg = elapsed / processed
        arrow = "≠" if category != old_category else "="
        print(
            f"[{processed}/{total}] {str(article_id)[:8]}... "
            f"{old_category or '(rỗng)'} {arrow} {category} "
            f"({confidence:.2f}, {category_model}) | {avg:.2f}s/bài"
        )

        if not args.dry_run:
            update = {
                "category": category,
                "original_category": article.get("original_category") or old_category,
                "classification_confidence": confidence,
                "classification_method": category_model,
                "category_reclassified_at": datetime.utcnow(),
            }
            resolved_category_id = worker.resolve_category_id(category)
            if resolved_category_id:
                update["category_id"] = resolved_category_id
            for attempt in range(3):
                try:
                    collection.update_one({"_id": article_id}, {"$set": update})
                    break
                except Exception as exc:
                    if attempt == 2:
                        print(f"[Reclassify] Write failed after 3 attempts: {exc}")
                        break
                    print(f"[Reclassify] Write error (retry {attempt + 1}/3): {exc}")
                    time.sleep(2 ** attempt)

    elapsed_total = (datetime.utcnow() - start).total_seconds()
    print("\n" + "=" * 60)
    print(f"[Reclassify] Hoàn tất: {processed} bài trong {elapsed_total:.1f}s "
          f"({elapsed_total / max(processed, 1):.2f}s/bài)")
    print(f"[Reclassify] Đổi category: {changed} bài ({changed / max(processed, 1) * 100:.1f}%)")
    print(f"[Reclassify] Dưới ngưỡng tin cậy (giữ category cũ): {low_confidence} bài")
    print("\n[Reclassify] Phân bố category TRƯỚC:")
    for cat, count in before_counts.most_common():
        print(f"  {cat or '(rỗng)':<24} {count}")
    print("\n[Reclassify] Phân bố category SAU:")
    for cat, count in after_counts.most_common():
        print(f"  {cat or '(rỗng)':<24} {count}")

    client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
