# Tích hợp Vietnamese Bi-Encoder cho phân loại tin tức

Model tạm dùng:

```text
bkai-foundation-models/vietnamese-bi-encoder
```

## Cách hoạt động

Đây là mô hình embedding/bi-encoder, không phải classifier đã fine-tune sẵn cho 10 nhãn báo chí.
Pipeline hiện tại dùng theo hướng zero-shot semantic classification:

1. Ghép `title + summary + content[:1600]` của bài viết.
2. Tạo mô tả tiếng Việt cho từng nhãn chuẩn: `Thời sự`, `Kinh tế`, `Công nghệ`, ...
3. Encode bài viết và mô tả nhãn bằng bi-encoder.
4. Tính cosine similarity.
5. Chọn nhãn có similarity cao nhất.

Ưu điểm: dùng được ngay, có yếu tố AI/model thật, chưa cần fine-tune.
Hạn chế: confidence không phải xác suất thật; chất lượng thấp hơn model classifier fine-tune.

## Cài dependency

Trong conda env `ml_env`:

```bash
conda run -n ml_env python -m pip install "sentence-transformers>=3.0.0"
```

## Bật model trong NLP worker

Chạy thử không ghi DB:

```bash
cd /Users/h/Desktop/desktop/New/my-api
conda run -n ml_env python crawler/nlp_worker.py \
  --dry-run \
  --limit 5 \
  --category-bi-encoder bkai-foundation-models/vietnamese-bi-encoder
```

Chạy thật:

```bash
cd /Users/h/Desktop/desktop/New/my-api
CATEGORY_BI_ENCODER_MODEL=bkai-foundation-models/vietnamese-bi-encoder \
conda run -n ml_env python crawler/nlp_worker.py --limit 50 --reprocess
```

## Bật trong crawler trực tiếp

Khi crawl bài mới:

```bash
cd /Users/h/Desktop/desktop/New/my-api
CATEGORY_BI_ENCODER_MODEL=bkai-foundation-models/vietnamese-bi-encoder \
conda run -n ml_env python crawler/Crawformongo.py
```

Nếu model/dependency không load được, hệ thống tự fallback về classifier cũ.

## Ghi vào DB

Khi dùng thành công, các trường sau sẽ được cập nhật:

```text
category
classification_confidence
classification_method = bi_encoder:bkai-foundation-models/vietnamese-bi-encoder
category_model = bi_encoder:bkai-foundation-models/vietnamese-bi-encoder
nlp_status = done
```

