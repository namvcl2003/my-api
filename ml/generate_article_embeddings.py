#!/usr/bin/env python3
"""
Generate article embeddings for recommendation models.

Preferred mode:
  ARTICLE_EMBEDDING_MODEL=models/vietnamese-bi-encoder python ml/generate_article_embeddings.py

Fallback mode:
  If transformers/torch/model are unavailable, this script writes deterministic
  hashing embeddings. They are weaker than pretrained semantic embeddings, but
  keep the recommendation pipeline runnable for development and ablation tests.
"""

import argparse
import hashlib
import os
import re
from datetime import datetime
from typing import Dict, List

try:
    import numpy as np
    from pymongo import MongoClient
except ImportError as exc:
    raise SystemExit(
        "Missing dependencies. Install requirements first:\n"
        "python3 -m pip install -r requirements-ml.txt\n"
        f"Original error: {exc}"
    )

try:
    import torch
    from transformers import AutoModel, AutoTokenizer
    TRANSFORMERS_AVAILABLE = True
except ImportError:
    TRANSFORMERS_AVAILABLE = False

try:
    from sentence_transformers import SentenceTransformer
    SENTENCE_TRANSFORMERS_AVAILABLE = True
except ImportError:
    SENTENCE_TRANSFORMERS_AVAILABLE = False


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


def article_text(article: Dict, max_chars: int = 1800) -> str:
    return clean_text(" ".join([
        article.get("title") or "",
        article.get("ai_summary") or article.get("summary") or "",
        (article.get("raw_content") or article.get("content") or "")[:max_chars],
    ]))


def l2_normalize(vector: np.ndarray) -> List[float]:
    norm = np.linalg.norm(vector)
    if norm == 0:
        return vector.astype(float).tolist()
    return (vector / norm).astype(float).tolist()


def hashing_embedding(text: str, dim: int = 256) -> List[float]:
    vector = np.zeros(dim, dtype=np.float32)
    tokens = re.findall(r"[\wÀ-ỹ]+", text.lower())

    for token in tokens:
        digest = hashlib.md5(token.encode("utf-8")).hexdigest()
        index = int(digest[:8], 16) % dim
        sign = 1 if int(digest[8:10], 16) % 2 == 0 else -1
        vector[index] += sign

    return l2_normalize(vector)


class TransformerEmbedder:
    def __init__(self, model_name: str, device: str):
        self.model_name = model_name
        self.device = device
        self.tokenizer = AutoTokenizer.from_pretrained(model_name, use_fast=False)
        self.model = AutoModel.from_pretrained(model_name).to(device)
        self.model.eval()

    def encode_batch(self, texts: List[str], max_length: int) -> List[List[float]]:
        with torch.no_grad():
            encoded = self.tokenizer(
                texts,
                padding=True,
                truncation=True,
                max_length=max_length,
                return_tensors="pt",
            )
            encoded = {key: value.to(self.device) for key, value in encoded.items()}
            output = self.model(**encoded)

            token_embeddings = output.last_hidden_state
            attention_mask = encoded["attention_mask"].unsqueeze(-1)
            masked_embeddings = token_embeddings * attention_mask
            summed = masked_embeddings.sum(dim=1)
            counts = attention_mask.sum(dim=1).clamp(min=1)
            embeddings = summed / counts
            embeddings = torch.nn.functional.normalize(embeddings, p=2, dim=1)

        return embeddings.cpu().numpy().astype(float).tolist()


class SentenceTransformerEmbedder:
    def __init__(self, model_name: str, device: str):
        self.model_name = model_name
        self.device = device
        self.model = SentenceTransformer(model_name, device=device)

    def encode_batch(self, texts: List[str], max_length: int) -> List[List[float]]:
        # SentenceTransformer handles truncation based on model config; max_length is
        # kept for CLI compatibility with the transformer fallback.
        embeddings = self.model.encode(
            texts,
            batch_size=len(texts),
            convert_to_numpy=True,
            normalize_embeddings=True,
            show_progress_bar=False,
        )
        return embeddings.astype(float).tolist()


def pick_device() -> str:
    if TRANSFORMERS_AVAILABLE and torch.cuda.is_available():
        return "cuda"
    if TRANSFORMERS_AVAILABLE and hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate article embeddings.")
    parser.add_argument("--limit", type=int, default=500)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--max-length", type=int, default=256)
    parser.add_argument(
        "--model",
        default=os.getenv("ARTICLE_EMBEDDING_MODEL")
        or os.getenv("CATEGORY_BI_ENCODER_MODEL")
        or "models/vietnamese-bi-encoder",
    )
    # Field đích để ghi vector — mặc định "embedding" (bkai, dùng cho $vectorSearch chính,
    # article_semantic_vector_index, 768 chiều). Đổi field này khi muốn sinh vector cho 1 model
    # SO SÁNH khác song song mà không đụng tới field/index đang chạy thật — vd
    # --field embedding_aiteamvn cho model 1024 chiều, ghi kèm {field}_model/{field}_generated_at
    # tương ứng, đúng quy ước đặt tên đã dùng cho field "embedding" gốc.
    parser.add_argument("--field", default="embedding")
    # Chỉ xử lý bài đã có sẵn field khác (vd --require-existing-field embedding) — dùng để sinh
    # vector model so sánh trên ĐÚNG tập bài đã có vector của model đang chạy thật, so sánh mới
    # công bằng (cùng 1 tập bài, không lệch do model A phủ nhiều bài hơn model B).
    parser.add_argument("--require-existing-field", default=None)
    parser.add_argument("--reprocess", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    field = args.field
    field_model = f"{field}_model"
    field_generated_at = f"{field}_generated_at"

    load_env_file()
    mongo_uri = os.getenv("MONGODB_URI")
    database_name = os.getenv("MONGODB_DATABASE", "news_database")
    if not mongo_uri:
        raise RuntimeError("MONGODB_URI is required")

    embedder = None
    model_name = "hashing_embedding_v1"
    if args.model and SENTENCE_TRANSFORMERS_AVAILABLE:
        device = pick_device()
        print(f"[embeddings] Loading SentenceTransformer '{args.model}' on {device}")
        embedder = SentenceTransformerEmbedder(args.model, device)
        model_name = args.model
    elif args.model and TRANSFORMERS_AVAILABLE:
        device = pick_device()
        print(f"[embeddings] Loading transformer '{args.model}' on {device}")
        embedder = TransformerEmbedder(args.model, device)
        model_name = args.model
    else:
        print("[embeddings] No embedding model available, using hashing fallback")

    client = MongoClient(mongo_uri)
    collection = client[database_name]["news_articles"]

    query = {
        "title": {"$exists": True, "$ne": ""},
        "$and": [
            {
                "$or": [
                    {"crawl_status": {"$in": ["success", "partial"]}},
                    {"crawl_status": {"$exists": False}},
                ],
            },
            {"nlp_status": "done"},
            {
                "$or": [
                    {"summary_status": "done"},
                    {"ai_summary": {"$exists": True, "$ne": ""}},
                ],
            },
        ],
    }
    if not args.reprocess:
        query["$and"].append({
            "$or": [
                {field: {"$exists": False}},
                {field: {"$size": 0}},
                {field_model: {"$ne": model_name}},
            ]
        })
    if args.require_existing_field:
        query["$and"].append({
            args.require_existing_field: {"$exists": True, "$ne": []},
        })

    articles = list(
        collection.find(query)
        .sort("crawl_timestamp", -1)
        .limit(args.limit)
    )

    processed = 0
    for start in range(0, len(articles), args.batch_size):
        batch = articles[start:start + args.batch_size]
        texts = [article_text(article) for article in batch]

        if embedder:
            embeddings = embedder.encode_batch(texts, args.max_length)
        else:
            embeddings = [hashing_embedding(text) for text in texts]

        for article, embedding in zip(batch, embeddings):
            processed += 1
            print(f"[{processed}] {article['_id']} embedding_dim={len(embedding)} model={model_name}")
            if not args.dry_run:
                collection.update_one(
                    {"_id": article["_id"]},
                    {"$set": {
                        field: embedding,
                        field_model: model_name,
                        field_generated_at: datetime.utcnow(),
                    }}
                )

    print(f"Generated embeddings for {processed} article(s)")
    client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
