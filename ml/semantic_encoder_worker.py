#!/usr/bin/env python3
"""Persistent JSONL worker for Vietnamese semantic query embeddings.

Protocol:
  stdin  JSON line: {"id": "request-id", "text": "...", "model": "..."}
  stdout JSON line: {"id": "request-id", "embedding": [...], "dimension": 768, "model": "..."}
"""

import argparse
import json
import os
import re
import sys
import traceback

try:
    import torch
    from sentence_transformers import SentenceTransformer
except ImportError as exc:
    raise SystemExit(f"Missing semantic search dependencies: {exc}")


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


def pick_device() -> str:
    if torch.cuda.is_available():
        return "cuda"
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Persistent semantic encoder worker.")
    parser.add_argument(
        "--model",
        default=os.getenv("ARTICLE_EMBEDDING_MODEL")
        or os.getenv("CATEGORY_BI_ENCODER_MODEL")
        or "models/vietnamese-bi-encoder",
    )
    args = parser.parse_args()

    load_env_file()

    device = pick_device()
    print(
        json.dumps({
            "type": "ready_start",
            "model": args.model,
            "device": device,
        }, ensure_ascii=False),
        file=sys.stderr,
        flush=True,
    )
    model = SentenceTransformer(args.model, device=device)
    get_dimension = getattr(model, "get_embedding_dimension", None) or model.get_sentence_embedding_dimension
    print(
        json.dumps({
            "type": "ready",
            "model": args.model,
            "device": device,
            "dimension": int(get_dimension()),
        }, ensure_ascii=False),
        file=sys.stderr,
        flush=True,
    )

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue

        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            text = clean_text(request.get("text", ""))
            if not request_id:
                raise ValueError("id is required")
            if not text:
                raise ValueError("text is required")

            embedding = model.encode(
                [text],
                convert_to_numpy=True,
                normalize_embeddings=True,
                show_progress_bar=False,
            )[0]

            emit({
                "id": request_id,
                "embedding": embedding.astype(float).tolist(),
                "dimension": int(embedding.shape[0]),
                "model": args.model,
            })
        except Exception as exc:
            emit({
                "id": request_id,
                "error": str(exc),
                "trace": traceback.format_exc(limit=2),
            })

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
