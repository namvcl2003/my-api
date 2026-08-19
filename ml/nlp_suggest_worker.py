#!/usr/bin/env python3
"""Persistent JSONL worker for interactive AI-assist while composing an article.

Reuses NlpWorker (crawler/nlp_worker.py) so model-loading/inference logic is
not duplicated — this script only adds a stdin/stdout request/response loop
around it, following the same protocol as ml/semantic_encoder_worker.py.

Protocol:
  stdin  JSON line: {"id": "request-id", "title": "...", "content": "..."}
  stdout JSON line: {"id": "request-id", "category": "...", "confidence": 0.9,
                      "classification_method": "...",
                      "content_summary": "...", "content_summary_model": "..."}
                     "content_summary" = tóm tắt dài dùng cho tính năng Nghe đọc (TTS). Sapo
                     KHÔNG được gợi ý bởi AI — biên tập viên giữ nguyên sapo gốc (từ crawler)
                     hoặc tự viết tay khi soạn bài mới.

Also supports a one-shot CLI mode (--title/--content) for use as a fallback
when the persistent worker is unavailable — prints one JSON line then exits.
"""

import argparse
import json
import os
import sys
import traceback

# crawler/ has no __init__.py, so it isn't a normal importable package —
# add it to sys.path explicitly before importing NlpWorker from it.
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "crawler"))

try:
    from nlp_worker import NlpWorker  # noqa: E402
except ImportError as exc:
    raise SystemExit(f"Missing NLP worker dependencies: {exc}")

# NlpWorker.__init__/classify()/summarize() log progress via bare print(), which
# writes to stdout by default — that would corrupt the NDJSON protocol on stdout
# (Node parses every stdout line as JSON). Keep a handle to the real stdout for
# emit() and redirect sys.stdout to stderr for everything else (including the
# NlpWorker calls below), so stray print() calls land on stderr instead.
_REAL_STDOUT = sys.stdout
sys.stdout = sys.stderr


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


def emit(payload: dict, stream=None) -> None:
    print(json.dumps(payload, ensure_ascii=False), file=stream or _REAL_STDOUT, flush=True)


def build_suggestion(worker: NlpWorker, title: str, content: str) -> dict:
    article = {"title": title or "", "summary": "", "content": content or "", "raw_content": content or ""}
    result = worker.process_article(article)
    # AI chỉ gợi ý danh mục + tóm tắt dài (dùng cho "Nghe đọc"). Sapo không nằm trong gợi ý AI —
    # giữ nguyên sapo gốc từ crawler, hoặc biên tập viên tự viết khi soạn bài mới.
    return {
        "category": result.get("category"),
        "confidence": result.get("classification_confidence"),
        "classification_method": result.get("classification_method"),
        "content_summary": result.get("ai_summary"),
        "content_summary_model": result.get("summary_model"),
    }


def run_one_shot(args) -> int:
    load_env_file()
    worker = NlpWorker()
    try:
        suggestion = build_suggestion(worker, args.title, args.content)
        emit(suggestion)
        return 0
    except Exception as exc:
        emit({"error": str(exc), "trace": traceback.format_exc(limit=2)})
        return 1


def run_worker_loop() -> int:
    load_env_file()

    emit({"type": "ready_start"}, stream=sys.stderr)
    worker = NlpWorker()
    emit({"type": "ready"}, stream=sys.stderr)

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue

        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            title = (request.get("title") or "").strip()
            content = (request.get("content") or "").strip()
            if not request_id:
                raise ValueError("id is required")
            if not title:
                raise ValueError("title is required")
            if not content:
                raise ValueError("content is required")

            suggestion = build_suggestion(worker, title, content)
            emit({"id": request_id, **suggestion})
        except Exception as exc:
            emit({
                "id": request_id,
                "error": str(exc),
                "trace": traceback.format_exc(limit=2),
            })

    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="AI-assist suggestion worker (category + summary).")
    parser.add_argument("--title", default=None, help="One-shot mode: article title")
    parser.add_argument("--content", default=None, help="One-shot mode: article content")
    args = parser.parse_args()

    if args.title is not None or args.content is not None:
        return run_one_shot(args)

    return run_worker_loop()


if __name__ == "__main__":
    raise SystemExit(main())
