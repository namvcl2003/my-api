#!/usr/bin/env python3
"""
Create event clusters from processed news articles.

This is a baseline implementation for the graduation project:
- Uses TF-IDF cosine similarity when scikit-learn is available.
- Falls back to token Jaccard similarity otherwise.
- Later, the text vector step can be replaced by PhoBERT/ViT5 embeddings.
"""

import argparse
import os
import re
from datetime import datetime, timedelta
from typing import Dict, List, Set

from bson import ObjectId
from pymongo import MongoClient

try:
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.metrics.pairwise import cosine_similarity
    SKLEARN_AVAILABLE = True
except ImportError:
    SKLEARN_AVAILABLE = False


STOPWORDS = {
    "va", "la", "cua", "co", "cho", "trong", "mot", "cac", "nhung", "duoc",
    "voi", "khi", "tu", "ve", "tai", "theo", "sau", "truoc", "nay", "do",
    "da", "dang", "se", "khong", "nguoi", "viet", "nam",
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


def normalize_for_tokens(text: str) -> str:
    text = clean_text(text).lower()
    text = re.sub(r"[^\w\sÀ-ỹ]", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def article_text(article: Dict) -> str:
    return clean_text(" ".join([
        article.get("title") or "",
        article.get("ai_summary") or article.get("summary") or "",
        (article.get("content") or "")[:800],
    ]))


def token_set(text: str) -> Set[str]:
    return {
        token
        for token in normalize_for_tokens(text).split()
        if len(token) > 2 and token not in STOPWORDS
    }


def jaccard_similarity(a: str, b: str) -> float:
    left = token_set(a)
    right = token_set(b)
    if not left or not right:
        return 0.0
    return len(left & right) / len(left | right)


def similarity_matrix(texts: List[str]):
    if SKLEARN_AVAILABLE and len(texts) > 1:
        vectorizer = TfidfVectorizer(
            max_features=5000,
            ngram_range=(1, 2),
            min_df=1,
        )
        matrix = vectorizer.fit_transform(texts)
        return cosine_similarity(matrix), "tfidf_cosine"

    size = len(texts)
    matrix = [[0.0 for _ in range(size)] for _ in range(size)]
    for i in range(size):
        matrix[i][i] = 1.0
        for j in range(i + 1, size):
            score = jaccard_similarity(texts[i], texts[j])
            matrix[i][j] = score
            matrix[j][i] = score
    return matrix, "token_jaccard"


def parse_time(article: Dict) -> datetime:
    value = article.get("published_at") or article.get("crawl_timestamp")
    if isinstance(value, datetime):
        return value
    if isinstance(value, str):
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
            try:
                return datetime.strptime(value[:19], fmt)
            except ValueError:
                continue
    return datetime.utcnow()


def extract_keywords(articles: List[Dict], max_keywords: int = 10) -> List[str]:
    counts = {}
    for article in articles:
        for token in token_set(article_text(article)):
            counts[token] = counts.get(token, 0) + 1
    return [
        token
        for token, _ in sorted(counts.items(), key=lambda item: item[1], reverse=True)[:max_keywords]
    ]


def choose_title(articles: List[Dict]) -> str:
    titles = [clean_text(article.get("title") or "") for article in articles]
    titles = [title for title in titles if title]
    return max(titles, key=len) if titles else "Su kien tin tuc"


def choose_summary(articles: List[Dict]) -> str:
    summaries = [
        clean_text(article.get("ai_summary") or article.get("summary") or "")
        for article in articles
    ]
    summaries = [summary for summary in summaries if summary]
    return max(summaries, key=len) if summaries else ""


def build_clusters(articles: List[Dict], threshold: float, max_time_gap_hours: int):
    texts = [article_text(article) for article in articles]
    sim, method = similarity_matrix(texts)
    assigned = set()
    clusters = []

    for i, seed in enumerate(articles):
        if i in assigned:
            continue

        seed_time = parse_time(seed)
        members = [i]

        for j, candidate in enumerate(articles):
            if j == i or j in assigned:
                continue
            time_gap = abs((parse_time(candidate) - seed_time).total_seconds()) / 3600
            if time_gap > max_time_gap_hours:
                continue
            if sim[i][j] >= threshold:
                members.append(j)

        for member in members:
            assigned.add(member)

        if len(members) >= 2:
            scores = [sim[i][member] for member in members if member != i]
            clusters.append({
                "articles": [articles[index] for index in members],
                "score": sum(scores) / len(scores) if scores else 1.0,
                "method": method,
            })

    return clusters


def find_matching_cluster(
    clusters_collection,
    doc: Dict,
    threshold: float,
    max_time_gap_hours: int,
    now: datetime,
):
    """Tìm 1 EventCluster đang active, cập nhật gần đây, cùng category, có nội dung đủ giống
    [doc] để gộp bài mới vào thay vì tạo cluster mới — cho phép 1 sự kiện đang diễn ra "lớn
    dần" qua nhiều lần chạy thay vì bị chẻ thành nhiều cluster cạnh tranh nhau."""
    since = now - timedelta(hours=max_time_gap_hours)
    query = {"status": "active", "last_updated_at": {"$gte": since}}
    if doc.get("category"):
        query["category"] = doc["category"]

    candidates = list(clusters_collection.find(query))
    if not candidates:
        return None

    new_text = clean_text(" ".join([
        doc["event_title"],
        doc["event_summary"],
        " ".join(doc["event_keywords"]),
    ]))

    best_match = None
    best_score = 0.0
    for candidate in candidates:
        candidate_text = clean_text(" ".join([
            candidate.get("event_title") or "",
            candidate.get("event_summary") or "",
            " ".join(candidate.get("event_keywords") or []),
        ]))
        sim, _ = similarity_matrix([new_text, candidate_text])
        score = sim[0][1]
        if score >= threshold and score > best_score:
            best_score = score
            best_match = candidate

    return best_match


def main() -> int:
    parser = argparse.ArgumentParser(description="Cluster related news articles into events.")
    parser.add_argument("--limit", type=int, default=500)
    parser.add_argument("--days", type=int, default=7)
    parser.add_argument("--threshold", type=float, default=0.42)
    parser.add_argument("--max-time-gap-hours", type=int, default=72)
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
    clusters_collection = db["event_clusters"]

    since = datetime.utcnow() - timedelta(days=args.days)
    since_string = since.strftime("%Y-%m-%d %H:%M:%S")
    query = {
        "$or": [
            {"processed_at": {"$gte": since}},
            {"published_at": {"$gte": since}},
            {"crawl_timestamp": {"$gte": since_string}},
        ],
        "crawl_status": {"$in": ["success", "partial"]},
        "title": {"$exists": True, "$ne": ""},
        "content": {"$exists": True, "$ne": ""},
        # Bài đã thuộc 1 event_cluster từ lần chạy trước thì loại khỏi vòng xét lần này —
        # nếu không, mỗi lần chạy sẽ tạo cluster mới rồi ghi đè event_id, làm phân mảnh 1 sự
        # kiện thành nhiều cluster cạnh tranh nhau qua từng lần chạy.
        "event_id": {"$exists": False},
    }

    articles = list(
        articles_collection
        .find(query)
        .sort("crawl_timestamp", -1)
        .limit(args.limit)
    )

    clusters = build_clusters(articles, args.threshold, args.max_time_gap_hours)
    print(f"Built {len(clusters)} event cluster(s) from {len(articles)} article(s)")

    now = datetime.utcnow()
    for cluster in clusters:
        members = cluster["articles"]
        article_ids = [article["_id"] for article in members]
        sources = sorted({article.get("source") for article in members if article.get("source")})
        category_counts = {}
        for article in members:
            category = article.get("category")
            if category:
                category_counts[category] = category_counts.get(category, 0) + 1
        category = max(category_counts, key=category_counts.get) if category_counts else None
        event_id = ObjectId()

        doc = {
            "_id": event_id,
            "event_title": choose_title(members),
            "event_summary": choose_summary(members),
            "event_keywords": extract_keywords(members),
            "article_ids": article_ids,
            "sources": sources,
            "category": category,
            "status": "active",
            "cluster_method": cluster["method"],
            "cluster_score": round(float(cluster["score"]), 4),
            "first_seen_at": min(parse_time(article) for article in members),
            "last_updated_at": now,
            "createdAt": now,
            "updatedAt": now,
        }

        existing = find_matching_cluster(
            clusters_collection, doc, args.threshold, args.max_time_gap_hours, now
        )

        if existing:
            print(f"- {doc['event_title'][:90]} ({len(article_ids)} articles) "
                  f"-> gộp vào event có sẵn {existing['_id']} "
                  f"({(existing.get('event_title') or '')[:60]})")
            if not args.dry_run:
                clusters_collection.update_one(
                    {"_id": existing["_id"]},
                    {
                        "$addToSet": {"article_ids": {"$each": article_ids}},
                        "$set": {"last_updated_at": now, "updatedAt": now},
                    },
                )
                articles_collection.update_many(
                    {"_id": {"$in": article_ids}},
                    {"$set": {"event_id": existing["_id"]}}
                )
        else:
            print(f"- {doc['event_title'][:90]} ({len(article_ids)} articles, score={doc['cluster_score']})")
            if not args.dry_run:
                clusters_collection.insert_one(doc)
                articles_collection.update_many(
                    {"_id": {"$in": article_ids}},
                    {"$set": {"event_id": event_id}}
                )

    client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
