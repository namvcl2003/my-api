# PhoBERT Category Classification Experiment

## Mục tiêu

Fine-tune PhoBERT cho bài toán phân loại chuyên mục tin tức tiếng Việt, sau đó tích hợp model vào `crawler/nlp_worker.py` để tự động gán `category` cho bài báo sau khi crawl.

## Dataset

- Nguồn dữ liệu: `bkai-foundation-models/NewsCategory` trên HuggingFace.
- Trường đầu vào: `content`.
- Trường nhãn: `label`.
- Số nhãn: 21.
- Chia dữ liệu: `train_test_split(test_size=0.1, seed=42)`.
- Mẫu dùng train: 100,000 bài.
- Mẫu dùng test/validation: 10,000 bài.

## Model

- Base model: `vinai/phobert-base-v2`.
- Kiến trúc: `AutoModelForSequenceClassification`.
- Tokenizer: `AutoTokenizer`.
- Max length: 256 tokens.
- Output model trong project:
  `models/kaggle/working/phobert_news_classifier_final`

## Hyperparameters

- Epochs: 3.
- Learning rate: `2e-5`.
- Batch size train: 8.
- Batch size eval: 8.
- Weight decay: `0.01`.
- Mixed precision: `fp16=True`.
- Evaluation strategy: theo epoch.
- Save strategy: theo epoch.
- Best model metric: `macro_f1`.

## Metrics

Metric dùng trong quá trình train:

- Accuracy.
- Macro F1.

Kết quả tốt nhất quan sát từ log train đã lưu:

| Step | Validation Loss | Accuracy | Macro F1 |
| ---: | ---: | ---: | ---: |
| 12000 | 0.828241 | 0.871300 | 0.858682 |
| 12500 | 0.821794 | 0.872200 | 0.858580 |

Nhận xét:

- Accuracy đạt khoảng 87.2%.
- Macro F1 đạt khoảng 85.9%.
- Macro F1 cao cho thấy model không chỉ tốt ở lớp phổ biến mà còn tương đối cân bằng giữa các chuyên mục.

## Tích hợp vào hệ thống

Model được cấu hình qua biến môi trường:

```bash
PHOBERT_CATEGORY_MODEL=./models/kaggle/working/phobert_news_classifier_final
```

Trong `crawler/nlp_worker.py`, PhoBERT fine-tuned được ưu tiên cho phân loại category. Bi-encoder tiếng Việt chỉ được dùng làm fallback nếu PhoBERT lỗi.

Một số nhãn không có trực tiếp trong app được map về chuyên mục đang hỗ trợ:

| Nhãn model | Chuyên mục app |
| --- | --- |
| Giải trí giới trẻ | Giải trí |
| Ngôi Sao | Giải trí |
| Thư giãn | Giải trí |
| Podcasts | Giải trí |

Các nhãn như `Kinh doanh`, `Số hóa`, `Thế giới`, `Xe`, `Đời sống`, `Tâm sự` được giữ nguyên vì app đã hỗ trợ.

## Vai trò trong đồ án

Thành phần này chứng minh hệ thống không chỉ dùng rule-based classification mà có fine-tune mô hình ngôn ngữ tiếng Việt cho tác vụ phân loại tin tức. Đây là một phần AI có thể trình bày trong chương thực nghiệm của báo cáo.
