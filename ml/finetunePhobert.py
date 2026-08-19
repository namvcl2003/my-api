print("="*60)
print("STEP 1: INSTALL LIBRARIES")
print("="*60)

!pip install -q \
    transformers \
    datasets \
    evaluate \
    accelerate \
    scikit-learn \
    huggingface_hub \
    --no-deps

print("✓ Libraries installed")




//--------------------------------------------------------------------------
//--------------------------------------------------------------------------
print("="*60)
print("CHECK GPU")
print("="*60)

import torch

print("CUDA available:", torch.cuda.is_available())

if torch.cuda.is_available():
    print("GPU:", torch.cuda.get_device_name(0))


//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 2: LOGIN HUGGINGFACE")
print("="*60)

from huggingface_hub import login
import os

# bkai-foundation-models/NewsCategory là gated dataset — os.environ không tự có HF_TOKEN dù đã
# thêm secret trên Kaggle (Add-ons > Secrets), phải chủ động lấy qua kaggle_secrets rồi gán vào
# os.environ. Có fallback đọc thẳng os.environ để chạy được ở môi trường khác ngoài Kaggle.
HF_TOKEN = os.environ.get("HF_TOKEN")
if not HF_TOKEN:
    try:
        from kaggle_secrets import UserSecretsClient
        HF_TOKEN = UserSecretsClient().get_secret("HF_TOKEN")
        os.environ["HF_TOKEN"] = HF_TOKEN
    except Exception as exc:
        print(f"Không lấy được HF_TOKEN từ Kaggle Secrets: {exc}")

if HF_TOKEN:
    login(token=HF_TOKEN, add_to_git_credential=True)
    print("✓ HuggingFace login successful")
else:
    raise RuntimeError(
        "Thiếu HF_TOKEN — thêm secret tên 'HF_TOKEN' qua Add-ons > Secrets trên Kaggle, "
        "nhớ bật toggle gắn secret vào notebook này, rồi chạy lại cell. Token tạo tại "
        "https://huggingface.co/settings/tokens (quyền Read là đủ), và phải đã bấm "
        "'Agree and access repository' ở trang dataset trước đó."
    )


//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 3: LOAD DATASET")
print("="*60)

from datasets import load_dataset

dataset = load_dataset("bkai-foundation-models/NewsCategory")

print(dataset)

sample_split = list(dataset.keys())[0]

print("\nExample:")
print(dataset[sample_split][0])


//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 3.5: CLEAN DATASET")
print("="*60)

# Bài thiếu content/label (None hoặc chuỗi rỗng/toàn khoảng trắng) sẽ làm cả pipeline crash giữa
# chừng: sort() không so sánh được None với chuỗi (STEP 6), tokenizer không nhận None làm input
# (STEP 8) — lọc bỏ NGAY TỪ ĐẦU, trước khi tốn hàng giờ train rồi mới chết giữa đường vì 1 dòng
# dữ liệu xấu. In ra số dòng bị loại để biết tỉ lệ dữ liệu bẩn thật sự trong dataset.
def is_valid_row(example):
    content = example.get("content")
    label = example.get("label")
    return bool(content and content.strip()) and bool(label and label.strip())

before_count = len(dataset["train"])
dataset["train"] = dataset["train"].filter(is_valid_row)
after_count = len(dataset["train"])
print(f"Loại bỏ {before_count - after_count:,} / {before_count:,} bài thiếu content/label "
      f"({(before_count - after_count) / before_count * 100:.2f}%)")
print(f"Còn lại: {after_count:,} bài")


//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 4: TRAIN TEST SPLIT")
print("="*60)

dataset = dataset["train"].train_test_split(
    test_size=0.1,
    seed=42
)

train_ds = dataset["train"]
test_ds = dataset["test"]

print(f"Train samples: {len(train_ds):,}")
print(f"Test samples : {len(test_ds):,}")


//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 4.5: SHUFFLE DATASET")
print("="*60)

# Shuffle trước để dữ liệu phân bố ngẫu nhiên qua các batch khi train.
# Trước đây có .select(range(100000))/.select(range(10000)) cắt bớt xuống 100k/10k —
# bỏ hẳn 2 dòng đó để dùng TOÀN BỘ tập train/test thật (~600k), đúng mục tiêu lần finetune này.
train_ds = train_ds.shuffle(seed=42)
test_ds = test_ds.shuffle(seed=42)

print(f"Train samples: {len(train_ds):,}")
print(f"Test samples : {len(test_ds):,}")



//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 5: INSPECT DATA")
print("="*60)

print(train_ds.column_names)

for col in train_ds.column_names:
    print(f"\n----- {col} -----")
    print(train_ds[0][col])



//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 6: ENCODE LABELS")
print("="*60)

content_column = "content"
label_column = "label"

# Dataset gốc có 21 nhãn nhưng nhiều nhãn thực chất cùng 1 chuyên mục app đang dùng (vd
# 'Ngôi Sao'/'Thư giãn'/'Podcasts'/'Giải trí giới trẻ' đều là Giải trí) — gộp về đúng 14 chuyên
# mục chuẩn của app NGAY TRƯỚC KHI train, thay vì để model học 21 lớp rồi ánh xạ ở tầng backend
# như model cũ. Model mới output thẳng ra chuyên mục app dùng, không cần lớp ánh xạ nữa, và bài
# toán phân loại cũng dễ hơn (bớt nhầm lẫn giữa các nhãn gần nghĩa nhau) — kỳ vọng giúp tăng độ
# chính xác song song với việc train trên toàn bộ dữ liệu.
# 21 nhãn gốc lấy đúng từ config.json của model đã train trước đó
# (models/kaggle/working/phobert_news_classifier_final).
LABEL_TO_APP_CATEGORY = {
    "Bất động sản": "Bất động sản",
    "Du lịch": "Du lịch",
    "Giáo dục": "Giáo dục",
    "Giải trí": "Giải trí",
    "Giải trí giới trẻ": "Giải trí",
    "Góc nhìn": "Khác",
    "Khoa học": "Khoa học",
    "Kinh doanh": "Kinh tế",
    "Ngôi Sao": "Giải trí",
    "Pháp luật": "Pháp luật",
    "Podcasts": "Giải trí",
    "Số hóa": "Khoa học",
    "Sức khỏe": "Sức khỏe",
    "Thư giãn": "Giải trí",
    "Thế giới": "Quốc tế",
    "Thể thao": "Thể thao",
    "Thời sự": "Thời sự",
    "Tâm sự": "Khác",
    "Xe": "Xe",
    "Ý kiến": "Khác",
    "Đời sống": "Đời sống",
}

def remap_label(example):
    raw = example[label_column]
    example[label_column] = LABEL_TO_APP_CATEGORY.get(raw, raw)
    return example

train_ds = train_ds.map(remap_label)
test_ds = test_ds.map(remap_label)

# ── Cân bằng lớp (chỉ áp dụng cho TRAIN, không đụng test set) ──────────────────────────────
# Lần train trước "Giải trí" gộp tới 5 nhãn gốc (Giải trí, Giải trí giới trẻ, Ngôi Sao,
# Podcasts, Thư giãn) trong khi các category khác chỉ 1-2 nhãn — khiến "Giải trí" trở thành
# lớp áp đảo trong 600k mẫu, model học lệch nặng: thực tế kiểm tra trên dữ liệu production
# cho thấy model gán "Giải trí" cho cả tin cháy nổ/tai nạn/kiện tụng/bóng đá với độ tin cậy
# 0.9-1.0 — dấu hiệu kinh điển của mất cân bằng lớp, không phải model "hơi nhầm lẫn".
# Khắc phục: giới hạn số mẫu tối đa mỗi lớp = CAP_MULTIPLIER lần trung vị (median) các lớp,
# bớt phần dư của lớp áp đảo, không đụng test set để đánh giá vẫn phản ánh đúng phân bố thật.
from collections import Counter
import random

CAP_MULTIPLIER = 2  # hạ từ 3 -> 2: 3x vẫn để Giải trí gấp 1.85 lần lớp lớn thứ 2 (Quốc tế) —
# với mức độ lỗi nghiêm trọng đã thấy ở bản v2 (đoán bừa "Giải trí" độ tin cậy 0.9-1.0 cho cả
# tin cháy nổ/tai nạn/bóng đá), siết thêm 1 nấc để an toàn hơn, chấp nhận bớt dữ liệu Giải trí.

label_counts_before = Counter(train_ds[label_column])
print("Phân bố nhãn TRƯỚC khi cân bằng (train set):")
for label, count in label_counts_before.most_common():
    print(f"  {label:<24} {count:,}")

sorted_counts = sorted(label_counts_before.values())
median_count = sorted_counts[len(sorted_counts) // 2]
cap = int(median_count * CAP_MULTIPLIER)
print(f"\nGiới hạn tối đa mỗi lớp: {cap:,} mẫu (= {CAP_MULTIPLIER} lần trung vị {median_count:,})")

random.seed(42)
indices_by_label = {}
for idx, label in enumerate(train_ds[label_column]):
    indices_by_label.setdefault(label, []).append(idx)

keep_indices = []
for label, indices in indices_by_label.items():
    if len(indices) > cap:
        random.shuffle(indices)
        indices = indices[:cap]
    keep_indices.extend(indices)
random.shuffle(keep_indices)

train_ds = train_ds.select(keep_indices)

label_counts_after = Counter(train_ds[label_column])
print("\nPhân bố nhãn SAU khi cân bằng (train set):")
for label, count in label_counts_after.most_common():
    print(f"  {label:<24} {count:,}")
print(f"\nTổng số mẫu train: {sum(label_counts_before.values()):,} "
      f"-> {sum(label_counts_after.values()):,} sau cân bằng")
# ─────────────────────────────────────────────────────────────────────────────────────────

labels = sorted(list(set(train_ds[label_column])))

# Nhãn nào không nằm trong 14 category chuẩn của app tức là dataset có nhãn lạ ngoài 21 nhãn đã
# biết (lỗi chính tả, nhãn hiếm...) — LABEL_TO_APP_CATEGORY.get(raw, raw) đã âm thầm giữ nguyên
# nó thành 1 lớp riêng, cảnh báo rõ ra đây để biết mà xử lý thay vì phát hiện sau khi train xong.
APP_CATEGORIES = set(LABEL_TO_APP_CATEGORY.values())
unknown_labels = [label for label in labels if label not in APP_CATEGORIES]
if unknown_labels:
    print(f"⚠️  CẢNH BÁO: {len(unknown_labels)} nhãn lạ không có trong 21 nhãn đã biết, "
          f"đang bị giữ nguyên thành lớp riêng: {unknown_labels}")
else:
    print("✓ Toàn bộ nhãn đã gộp đúng về 14 category chuẩn của app.")

label2id = {
    label: idx
    for idx, label in enumerate(labels)
}

id2label = {
    idx: label
    for label, idx in label2id.items()
}

print("Categories (đã gộp về chuyên mục app):")
for i, label in enumerate(labels):
    print(i, "->", label)

def encode_label(example):
    example["labels"] = label2id[example[label_column]]
    return example

train_ds = train_ds.map(encode_label)
test_ds = test_ds.map(encode_label)

num_labels = len(labels)

print(f"\nTotal categories: {num_labels}")




//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 7: LOAD PHOBERT TOKENIZER")
print("="*60)

from transformers import AutoTokenizer

MODEL_NAME = "vinai/phobert-base-v2"

tokenizer = AutoTokenizer.from_pretrained(
    MODEL_NAME
)

print("✓ Tokenizer loaded")





//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 8: TOKENIZATION")
print("="*60)

MAX_LENGTH = 256

# nlp_worker.py lúc phân loại thật KHÔNG chỉ đưa content vào model — nó ghép
# title + summary + content[:1200] (xem NlpWorker.classify()). Dataset bkai có sẵn cột riêng
# 'title' và 'sapo' (tương đương summary/dẫn nhập) — ghép giống hệt production để model học
# đúng dạng văn bản nó sẽ thấy lúc chạy thật, tránh lệch giữa lúc train và lúc dùng.
def build_classification_text(batch):
    titles = batch.get("title") or [""] * len(batch[content_column])
    sapos = batch.get("sapo") or [""] * len(batch[content_column])
    contents = batch[content_column]
    texts = []
    for title, sapo, content in zip(titles, sapos, contents):
        title = (title or "").strip()
        sapo = (sapo or "").strip()
        content = (content or "")[:1200]
        texts.append(" ".join(part for part in [title, sapo, content] if part))
    return texts

def tokenize_function(batch):
    texts = build_classification_text(batch)
    return tokenizer(
        texts,
        truncation=True,
        padding="max_length",
        max_length=MAX_LENGTH
    )

train_ds = train_ds.map(
    tokenize_function,
    batched=True,
    batch_size=1000,
    desc="Tokenizing train set"
)

test_ds = test_ds.map(
    tokenize_function,
    batched=True,
    batch_size=1000,
    desc="Tokenizing test set"
)

print("✓ Tokenization completed")






//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 9: PREPARE TORCH DATASET")
print("="*60)

keep_cols = [
    "input_ids",
    "attention_mask",
    "labels"
]

train_ds = train_ds.remove_columns(
    [c for c in train_ds.column_names if c not in keep_cols]
)

test_ds = test_ds.remove_columns(
    [c for c in test_ds.column_names if c not in keep_cols]
)

train_ds.set_format("torch")
test_ds.set_format("torch")

print("✓ Dataset ready")





//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 10: LOAD MODEL")
print("="*60)

from transformers import AutoModelForSequenceClassification

model = AutoModelForSequenceClassification.from_pretrained(
    MODEL_NAME,
    num_labels=num_labels,
    id2label=id2label,
    label2id=label2id
)

print(f"✓ PhoBERT loaded")
print(f"✓ Number of classes: {num_labels}")




//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 11: METRICS")
print("="*60)

import evaluate
import numpy as np

accuracy_metric = evaluate.load("accuracy")
f1_metric = evaluate.load("f1")

def compute_metrics(eval_pred):

    logits, labels = eval_pred

    preds = np.argmax(
        logits,
        axis=-1
    )

    acc = accuracy_metric.compute(
        predictions=preds,
        references=labels
    )

    f1 = f1_metric.compute(
        predictions=preds,
        references=labels,
        average="macro"
    )

    return {
        "accuracy": acc["accuracy"],
        "macro_f1": f1["f1"]
    }

print("✓ Metrics ready")




//--------------------------------------------------------------------------
//--------------------------------------------------------------------------



print("="*60)
print("STEP 12: TRAINING CONFIG")
print("="*60)

from transformers import TrainingArguments

# Dataset giờ gấp ~6 lần (100k -> toàn bộ ~600k), nên đổi vài chỗ so với lần train trước:
# - eval/save theo STEPS thay vì "epoch": 1 epoch giờ mất rất lâu, nếu Kaggle bị ngắt phiên
#   (giới hạn chạy liên tục ~9-12h) giữa epoch đầu tiên thì trước đây sẽ mất trắng, không có
#   checkpoint nào để resume. Set theo steps để có checkpoint đều đặn dọc đường.
# - batch size tăng 8 -> 16: GPU Kaggle (T4/P100 16GB) đủ sức, tận dụng tốt hơn, giảm thời gian
#   train. Nếu chạy bị lỗi hết bộ nhớ (CUDA OOM), hạ lại về 8.
# - dataloader_num_workers: BỎ (để mặc định 0, chạy trong main process) — multi-worker dataloader
#   (>0) là nguyên nhân deadlock (treo im, không báo lỗi gì) khá nổi tiếng của PyTorch khi
#   dataloader phải respawn worker lúc chuyển đổi giữa train/eval, đặc biệt trong môi trường
#   container như Kaggle. Thực tế đã gặp đúng hiện tượng treo ngay sau khi eval/checkpoint ở
#   step 2500 — đúng lúc dataloader eval respawn worker — nên bỏ hẳn để loại trừ rủi ro, đổi lại
#   nạp batch chậm hơn 1 chút nhưng ổn định, không đáng lo với 1 job chạy nhiều giờ.
# 500 step ~ 7 phút (đo thực tế 1.16 it/s ở lần chạy vừa mất) — rút ngắn từ 2000 (~29 phút) để
# nếu job Commit lỡ bị ngắt giữa chừng thì mất ít công nhất có thể, đổi lại ghi checkpoint thường
# xuyên hơn (save_total_limit=3 đã giới hạn chỉ giữ 3 bản gần nhất, không lo đầy ổ đĩa).
EVAL_SAVE_STEPS = 500

training_args = TrainingArguments(
    output_dir="./outputs",

    eval_strategy="steps",
    eval_steps=EVAL_SAVE_STEPS,

    save_strategy="steps",
    save_steps=EVAL_SAVE_STEPS,

    save_total_limit=3,

    learning_rate=2e-5,

    per_device_train_batch_size=16,

    per_device_eval_batch_size=16,

    num_train_epochs=3,

    weight_decay=0.01,

    logging_steps=100,

    fp16=True,

    load_best_model_at_end=True,

    metric_for_best_model="macro_f1",

    report_to="none"
)

print("✓ Config ready")
print(f"Eval/checkpoint mỗi {EVAL_SAVE_STEPS} step — nếu phiên Kaggle bị ngắt giữa chừng,")
print("resume bằng: trainer.train(resume_from_checkpoint=True) sau khi nạp lại từ")
print("thư mục ./outputs (nhớ lưu ./outputs thành Kaggle Dataset/Output trước khi phiên hết giờ).")









//--------------------------------------------------------------------------
//--------------------------------------------------------------------------



print("="*60)
print("STEP 13: CREATE TRAINER")
print("="*60)

from transformers import Trainer

trainer = Trainer(
    model=model,
    args=training_args,
    train_dataset=train_ds,
    eval_dataset=test_ds,
    processing_class=tokenizer,
    compute_metrics=compute_metrics
)

print("✓ Trainer created")





//--------------------------------------------------------------------------
//--------------------------------------------------------------------------



print("="*60)
print("STEP 14: START TRAINING")
print("="*60)

# Để resume từ checkpoint của lần chạy trước (vd sau khi job bị treo/ngắt giữa chừng): gắn Output
# của Version cũ làm Input cho session này (Add Input > chọn Output của notebook version trước),
# rồi điền đúng đường dẫn checkpoint vào RESUME_FROM_CHECKPOINT bên dưới. Để None nếu train mới
# hoàn toàn từ đầu (không có checkpoint cũ để tiếp).
RESUME_FROM_CHECKPOINT = None  # vd: "/kaggle/input/<ten-notebook-output>/outputs/checkpoint-2000"

if RESUME_FROM_CHECKPOINT:
    print(f"Resume từ checkpoint: {RESUME_FROM_CHECKPOINT}")
    trainer.train(resume_from_checkpoint=RESUME_FROM_CHECKPOINT)
else:
    print("Train mới từ đầu (không resume).")
    trainer.train()

print("\n✓ TRAINING FINISHED")





print("="*60)
print("STEP 15: EVALUATION")
print("="*60)

results = trainer.evaluate()

print(results)




//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 16: SAVE MODEL")
print("="*60)

# v3: đã cân bằng lớp (STEP 6) + đổi tên 4 nhãn (Quốc tế/Kinh tế/Khoa học/Khác) — đổi tên khác
# hẳn bản v2 lỗi (phobert_news_classifier_v2, gãy vì "Giải trí" áp đảo) để không ghi đè nhầm,
# tải về xong nhớ đổi PHOBERT_CATEGORY_MODEL trong .env trỏ sang bản mới.
SAVE_PATH = "./phobert_news_classifier_v3"

trainer.save_model(SAVE_PATH)

tokenizer.save_pretrained(
    SAVE_PATH
)

print("✓ Model saved")


//--------------------------------------------------------------------------
//--------------------------------------------------------------------------


print("="*60)
print("STEP 17: INFERENCE DEMO")
print("="*60)

import torch

def predict(text):

    inputs = tokenizer(
        text,
        return_tensors="pt",
        truncation=True,
        max_length=256
    )

    inputs = {
        k: v.to(model.device)
        for k, v in inputs.items()
    }

    with torch.no_grad():
        outputs = model(**inputs)

    pred = outputs.logits.argmax(-1).item()

    return id2label[pred]


sample = """
Đội tuyển Việt Nam giành chiến thắng trong trận đấu tối qua
"""

print("Prediction:")
print(predict(sample))





