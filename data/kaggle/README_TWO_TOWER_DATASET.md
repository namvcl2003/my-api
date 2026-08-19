# Two-Tower Recommender Dataset for Kaggle

## Files

- `two_tower_synthetic_dataset.jsonl`
  - Dataset bootstrap de test pipeline train Two-Tower tren Kaggle.
  - Tao tu `data/category_dataset_sample.jsonl`, gom bai viet that da crawl nhung hanh vi user la mo phong.
  - Khong dung dataset nay de ket luan chat luong recommender cuoi cung.
- `two_tower_synthetic_large_dataset.jsonl`
  - Ban synthetic lon hon de train/demo on dinh hon trong thoi gian chua co du event that.
  - Cung la hanh vi mo phong, khong thay the dataset that tu `recommendation_events`.

## Dataset schema

Moi dong JSONL co dang:

```json
{
  "user_id": "synthetic_user_0001",
  "article_id": "article_id",
  "label": 1,
  "user_embedding": [0.01, -0.02],
  "article_embedding": [0.03, 0.04],
  "dense_features": {
    "recency_hours": 24,
    "article_age_hours": 24,
    "crawl_delay_hours": 2,
    "is_stale": 0,
    "popularity_log": 0.5,
    "quality_score": 0.9,
    "position": 3,
    "rule_score": 0.8,
    "has_event_cluster": 0
  },
  "meta": {
    "category": "Cong nghe",
    "source": "dantri",
    "event_types": ["read"],
    "history_size": 8,
    "embedding_model": "hashing_embedding_v1",
    "synthetic": true
  }
}
```

## Current sample stats

Small dataset:

- Rows: 2488
- Positives: 1216
- Negatives: 1272
- Synthetic users: 160
- Articles: 331
- Embedding dim: 256

Large dataset:

- Rows: 33915
- Positives: 11410
- Negatives: 22505
- Synthetic users: 1000
- Articles: 331
- Embedding dim: 256

- Temporal features:
  - `article_age_hours`: do tuoi bai tinh tu thoi diem dang that.
  - `crawl_delay_hours`: do tre tu luc bao dang den luc he thong crawl duoc.
  - `is_stale`: 1 neu bai qua cu hoac crawl qua tre.
- Categories:
  - Cong nghe
  - Du lich
  - Giai tri
  - Giao duc
  - Kinh te
  - Phap luat
  - Quoc te
  - Suc khoe
  - The thao
  - Thoi su

## Kaggle training command

Upload project code hoac rieng cac file:

- `ml/train_two_tower_recommender.py`
- `data/kaggle/two_tower_synthetic_dataset.jsonl`

Then run:

```bash
python /kaggle/input/your-code/ml/train_two_tower_recommender.py \
  --dataset /kaggle/input/your-dataset/two_tower_synthetic_dataset.jsonl \
  --output-dir /kaggle/working/recommender-two-tower \
  --epochs 10 \
  --batch-size 128
```

Output:

- `/kaggle/working/recommender-two-tower/model.pt`
- `/kaggle/working/recommender-two-tower/metrics.json`

Tai `model.pt` ve local/backend tai:

```text
my-api/models/recommender-two-tower/model.pt
```

## Important note

Dataset nay chi dung de:

- Test Kaggle notebook.
- Kiem tra trainer co chay duoc.
- Demo pipeline hoc may ban dau.
- Lam baseline bootstrap khi chua co nhieu hanh vi that.

Dataset tot nghiep chinh nen duoc build tu `recommendation_events` that:

```bash
npm run rec:build-two-tower-dataset -- --output data/two_tower_dataset.jsonl
```

Sau khi co du event that, upload `data/two_tower_dataset.jsonl` len Kaggle va train lai.
