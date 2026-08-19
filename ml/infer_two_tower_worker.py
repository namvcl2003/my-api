#!/usr/bin/env python3
"""Persistent JSONL worker for Two-Tower recommender inference.

Nạp model 1 lần lúc khởi động rồi đứng chờ nhận request qua stdin — khác hẳn infer_two_tower.py
(script rời rạc, mỗi lần gọi phải torch.load() lại từ đầu, mất 20-70s/lượt vì cả nạp model lẫn
khởi động tiến trình Python đều tốn thời gian). Cùng giao thức JSONL qua stdin/stdout với
semantic_encoder_worker.py, chỉ khác là xử lý theo LÔ (1 dòng request mang nhiều bài viết cần
chấm điểm cùng lúc, thay vì 1 văn bản/dòng) vì Two-Tower vốn được gọi để xếp hạng cả trăm bài ứng
viên trong 1 lượt, không phải để encode từng câu riêng lẻ như tìm kiếm ngữ nghĩa.

Protocol:
  stdin  JSON line: {"id": "request-id", "rows": [{"request_id"/"article_id", "user_embedding",
                     "article_embedding", "dense_features"}, ...]}
  stdout JSON line: {"id": "request-id", "scores": [{"article_id": "...", "score": 0.83}, ...]}
                     hoặc {"id": "request-id", "error": "..."} nếu lỗi
  stderr JSON line: {"type": "ready_start"|"ready", ...} — trạng thái worker, không phải dữ liệu
"""

import argparse
import json
import os
import sys
import traceback

try:
    import torch
    from train_two_tower_recommender import TwoTowerRecommender, normalize_dense
except ImportError as exc:
    raise SystemExit(f"Missing dependencies or train module: {exc}")


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def emit_status(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False), file=sys.stderr, flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Persistent Two-Tower inference worker.")
    parser.add_argument("--model", default="models/recommender-two-tower/model.pt")
    args = parser.parse_args()

    emit_status({"type": "ready_start", "model": args.model, "device": "cpu"})

    checkpoint = torch.load(args.model, map_location="cpu")
    model = TwoTowerRecommender(
        embedding_dim=checkpoint["embedding_dim"],
        dense_dim=len(checkpoint["dense_features"]),
    )
    model.load_state_dict(checkpoint["model_state_dict"])
    model.eval()
    dense_features = checkpoint.get("dense_features")

    emit_status({
        "type": "ready",
        "model": args.model,
        "device": "cpu",
        "embedding_dim": checkpoint["embedding_dim"],
    })

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue

        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            rows = request.get("rows") or []
            if not request_id:
                raise ValueError("id is required")

            scores = []
            with torch.no_grad():
                for row in rows:
                    user = torch.tensor([row["user_embedding"]], dtype=torch.float32)
                    article = torch.tensor([row["article_embedding"]], dtype=torch.float32)
                    dense = torch.tensor(
                        [normalize_dense(row.get("dense_features", {}), dense_features)],
                        dtype=torch.float32,
                    )
                    score = torch.sigmoid(model(user, article, dense)).item()
                    scores.append({
                        "request_id": row.get("request_id"),
                        "article_id": row.get("article_id"),
                        "score": score,
                    })

            emit({"id": request_id, "scores": scores})
        except Exception as exc:
            emit({
                "id": request_id,
                "error": str(exc),
                "trace": traceback.format_exc(limit=2),
            })

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
