#!/usr/bin/env python3
"""Encode one text/query into a normalized semantic embedding JSON payload."""

import argparse
import json
import os
import re
import sys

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


def main() -> int:
    parser = argparse.ArgumentParser(description="Encode semantic search query.")
    parser.add_argument("--text", default="")
    parser.add_argument(
        "--model",
        default=os.getenv("ARTICLE_EMBEDDING_MODEL")
        or os.getenv("CATEGORY_BI_ENCODER_MODEL")
        or "models/vietnamese-bi-encoder",
    )
    args = parser.parse_args()

    load_env_file()

    text = clean_text(args.text or sys.stdin.read())
    if not text:
        raise SystemExit("Text is required")

    device = pick_device()
    model = SentenceTransformer(args.model, device=device)
    embedding = model.encode(
        [text],
        convert_to_numpy=True,
        normalize_embeddings=True,
        show_progress_bar=False,
    )[0]

    print(json.dumps({
        "embedding": embedding.astype(float).tolist(),
        "dimension": int(embedding.shape[0]),
        "model": args.model,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
