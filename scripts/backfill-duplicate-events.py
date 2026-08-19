#!/usr/bin/env python3
"""
Backfill duplicate and same-event metadata for existing articles.

Usage:
  conda run -n ml_env python scripts/backfill-duplicate-events.py --dry-run --limit 500
  conda run -n ml_env python scripts/backfill-duplicate-events.py --limit 500
  conda run -n ml_env python scripts/backfill-duplicate-events.py --days 30 --report data/duplicate_event_report.json
"""

import argparse
import json
import os
import sys
from datetime import datetime, timedelta
from difflib import SequenceMatcher
from pathlib import Path
from types import SimpleNamespace
from typing import Dict, List, Optional

from pymongo import MongoClient, UpdateOne

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from crawler.Crawformongo import DuplicateDetector  # noqa: E402


def load_env_file(path: Path) -> None:
    if not path.exists():
        return

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def parse_time(value) -> Optional[datetime]:
    if isinstance(value, datetime):
        return value
    if isinstance(value, str):
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
            try:
                return datetime.strptime(value[:19], fmt)
            except ValueError:
                continue
    return None


def article_from_doc(doc: Dict) -> SimpleNamespace:
    return SimpleNamespace(
        id=doc.get("_id"),
        url=doc.get("url") or "",
        source=doc.get("source") or "",
        title=doc.get("title") or "",
        summary=doc.get("ai_summary") or doc.get("summary") or "",
        content=doc.get("content") or "",
        publish_date=doc.get("publish_date") or "",
        published_at=doc.get("published_at"),
        category=doc.get("category") or "",
        original_category=doc.get("original_category") or "",
        event_id=doc.get("event_id"),
        near_duplicate_hash=doc.get("near_duplicate_hash") or doc.get("content_simhash") or "",
        content_hash=doc.get("content_hash") or "",
        event_match_method=doc.get("event_match_method") or "",
        event_match_score=doc.get("event_match_score") or 0.0,
    )


def similarity_score(article, candidate: Dict, detector: DuplicateDetector) -> Dict:
    title_sim = SequenceMatcher(
        None,
        article.title.lower(),
        (candidate.get("title") or "").lower(),
    ).ratio()
    content_sim = SequenceMatcher(
        None,
        article.content[:1000].lower(),
        (candidate.get("content") or "")[:1000].lower(),
    ).ratio()
    simhash_distance = detector._hamming_distance(
        article.near_duplicate_hash,
        detector._candidate_simhash(candidate),
    )
    same_source = article.source == candidate.get("source")
    score = max(title_sim, content_sim, 1 - (simhash_distance / 64))

    duplicate = (
        (
            simhash_distance <= (5 if same_source else 4)
            and (content_sim >= (0.45 if same_source else 0.55) or title_sim >= 0.65)
        )
        or content_sim >= (0.90 if same_source else 0.92)
        or (title_sim >= (0.92 if same_source else 0.88) and content_sim >= 0.70)
    )
    same_event = (
        (title_sim >= 0.72 and content_sim >= 0.35)
        or (title_sim >= 0.62 and simhash_distance <= 12)
        or content_sim >= 0.85
        or (not same_source and title_sim >= 0.68)
    )

    return {
        "title_sim": title_sim,
        "content_sim": content_sim,
        "simhash_distance": simhash_distance,
        "same_source": same_source,
        "score": score,
        "duplicate": duplicate,
        "same_event": same_event,
    }


def compact_article(doc: Dict) -> Dict:
    return {
        "id": str(doc.get("_id")),
        "source": doc.get("source"),
        "category": doc.get("category"),
        "title": doc.get("title"),
        "url": doc.get("url"),
        "published_at": str(doc.get("published_at") or doc.get("publish_date") or doc.get("crawl_timestamp") or ""),
    }


def is_candidate_pair(article, candidate: Dict, max_time_gap_hours: int) -> bool:
    if article.id == candidate.get("_id") or article.url == candidate.get("url"):
        return False

    category_terms = {
        term
        for term in [article.category, article.original_category]
        if term
    }
    if category_terms:
        candidate_terms = {
            term
            for term in [candidate.get("category"), candidate.get("original_category")]
            if term
        }
        if not category_terms.intersection(candidate_terms):
            return False

    article_time = parse_time(article.published_at) or parse_time(article.publish_date)
    candidate_time = parse_time(candidate.get("published_at")) or parse_time(candidate.get("crawl_timestamp"))
    if article_time and candidate_time:
        gap_hours = abs((article_time - candidate_time).total_seconds()) / 3600
        if gap_hours > max_time_gap_hours:
            return False

    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="Backfill duplicate and same-event metadata.")
    parser.add_argument("--limit", type=int, default=1000)
    parser.add_argument("--days", type=int, default=0, help="Only scan recent N days. 0 means no date filter.")
    parser.add_argument("--candidate-limit", type=int, default=80)
    parser.add_argument("--max-time-gap-hours", type=int, default=72)
    parser.add_argument("--force-hash", action="store_true", help="Recompute hash fields even if they already exist.")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--report", default="data/duplicate_event_report.json")
    args = parser.parse_args()

    load_env_file(ROOT / ".env")
    mongo_uri = os.getenv("MONGODB_URI")
    database_name = os.getenv("MONGODB_DATABASE", "news_database")
    if not mongo_uri:
        raise RuntimeError("MONGODB_URI is required in .env or environment")

    client = MongoClient(mongo_uri)
    db = client[database_name]
    articles_collection = db["news_articles"]
    event_collection = db["event_clusters"]
    detector = DuplicateDetector(articles_collection, event_collection)

    query = {
        "title": {"$exists": True, "$ne": ""},
        "content": {"$exists": True, "$ne": ""},
        "crawl_status": {"$in": ["success", "partial"]},
    }
    if args.days > 0:
        since = datetime.utcnow() - timedelta(days=args.days)
        since_string = since.strftime("%Y-%m-%d %H:%M:%S")
        query["$or"] = [
            {"published_at": {"$gte": since}},
            {"processed_at": {"$gte": since}},
            {"crawl_timestamp": {"$gte": since_string}},
        ]

    docs = list(
        articles_collection
        .find(query)
        .sort("crawl_timestamp", -1)
        .limit(args.limit)
    )

    print(f"[Backfill] Articles scanned: {len(docs)}")
    if args.dry_run:
        print("[Backfill] DRY RUN - not writing to DB")

    hash_ops: List[UpdateOne] = []
    duplicate_ops: List[UpdateOne] = []
    duplicates = []
    same_events = []
    now = datetime.utcnow()

    computed_docs = []
    for doc in docs:
        article = article_from_doc(doc)
        content_hash = detector._calculate_content_hash(article.content)
        near_hash = detector._simhash(detector._article_signature_text(article))
        old_content_hash = doc.get("content_hash")
        old_near_hash = doc.get("near_duplicate_hash")
        doc["content_hash"] = content_hash
        doc["near_duplicate_hash"] = near_hash
        doc["content_simhash"] = near_hash
        computed_docs.append(doc)

        if args.force_hash or old_content_hash != content_hash or old_near_hash != near_hash:
            hash_ops.append(UpdateOne(
                {"_id": doc["_id"]},
                {
                    "$set": {
                        "content_hash": content_hash,
                        "near_duplicate_hash": near_hash,
                        "content_simhash": near_hash,
                        "duplicate_backfilled_at": now,
                    }
                },
            ))

    for index, doc in enumerate(computed_docs, 1):
        article = article_from_doc(doc)

        candidates = (
            candidate
            for candidate in computed_docs
            if is_candidate_pair(article, candidate, args.max_time_gap_hours)
        )

        best_duplicate = None
        best_event = None

        checked_candidates = 0
        for candidate in candidates:
            checked_candidates += 1
            if checked_candidates > args.candidate_limit:
                break
            if article.content_hash and article.content_hash == candidate.get("content_hash"):
                best_duplicate = {
                    "candidate": candidate,
                    "metrics": {
                        "title_sim": 1.0,
                        "content_sim": 1.0,
                        "simhash_distance": 0,
                        "score": 1.0,
                        "method": "content_hash_exact",
                    },
                }
                break

            metrics = similarity_score(article, candidate, detector)
            if metrics["duplicate"]:
                best_duplicate = {"candidate": candidate, "metrics": metrics}
                break
            if metrics["same_event"] and (best_event is None or metrics["score"] > best_event["metrics"]["score"]):
                best_event = {"candidate": candidate, "metrics": metrics}

        if best_duplicate:
            candidate = best_duplicate["candidate"]
            metrics = best_duplicate["metrics"]
            reason = (
                f"Backfill duplicate: title={metrics['title_sim']:.2%}, "
                f"content={metrics['content_sim']:.2%}, "
                f"simhash_distance={metrics['simhash_distance']}"
            )
            duplicates.append({
                "article": compact_article(doc),
                "duplicate_of": compact_article(candidate),
                "reason": reason,
                "score": round(float(metrics["score"]), 4),
            })
            duplicate_ops.append(UpdateOne(
                {"_id": doc["_id"]},
                {
                    "$set": {
                        "duplicate_of": candidate["_id"],
                        "duplicate_reason": reason,
                        "duplicate_score": float(metrics["score"]),
                        "duplicate_backfilled_at": now,
                    }
                },
            ))
            continue

        if best_event:
            candidate = best_event["candidate"]
            metrics = best_event["metrics"]
            if args.dry_run:
                event_id = candidate.get("event_id") or article.event_id
            else:
                event_id = detector.assign_event_cluster(
                    article,
                    candidate,
                    method="backfill_simhash_title_content",
                    score=float(metrics["score"]),
                )
            same_events.append({
                "article": compact_article(doc),
                "matched_article": compact_article(candidate),
                "event_id": str(event_id) if event_id else None,
                "score": round(float(metrics["score"]), 4),
                "title_sim": round(float(metrics["title_sim"]), 4),
                "content_sim": round(float(metrics["content_sim"]), 4),
                "simhash_distance": metrics["simhash_distance"],
            })
            if event_id:
                duplicate_ops.append(UpdateOne(
                    {"_id": doc["_id"]},
                    {
                        "$set": {
                            "event_id": event_id,
                            "event_match_method": "backfill_simhash_title_content",
                            "event_match_score": float(metrics["score"]),
                            "duplicate_backfilled_at": now,
                        }
                    },
                ))

        if index % 100 == 0:
            print(f"[Backfill] processed={index}/{len(docs)}")

    if not args.dry_run:
        if hash_ops:
            result = articles_collection.bulk_write(hash_ops, ordered=False)
            print(f"[Backfill] Hash updates: {result.modified_count}")
        if duplicate_ops:
            result = articles_collection.bulk_write(duplicate_ops, ordered=False)
            print(f"[Backfill] Duplicate/event updates: {result.modified_count}")

    report = {
        "generated_at": now.isoformat(),
        "dry_run": args.dry_run,
        "scanned": len(docs),
        "hash_updates_planned": len(hash_ops),
        "duplicates_found": len(duplicates),
        "same_events_found": len(same_events),
        "duplicates_sample": duplicates[:50],
        "same_events_sample": same_events[:50],
    }
    report_path = ROOT / args.report
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2, default=str), encoding="utf-8")

    print("[Backfill] Summary:")
    print(f"  hash_updates_planned={len(hash_ops)}")
    print(f"  duplicates_found={len(duplicates)}")
    print(f"  same_events_found={len(same_events)}")
    print(f"  report={report_path}")

    client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
