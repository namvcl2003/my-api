#!/usr/bin/env python3
"""
Fine-tune PhoBERT for Vietnamese news category classification.

Input JSONL from:
  npm run nlp:export-category:node -- --output data/category_dataset.jsonl

Expected row:
  {"text": "...", "label": "Kinh tế", ...}
"""

import argparse
import json
import os
import random
from typing import Dict, List

try:
    import numpy as np
    from sklearn.metrics import accuracy_score, f1_score
    from sklearn.model_selection import train_test_split
    from datasets import Dataset
    from transformers import (
        AutoModelForSequenceClassification,
        AutoTokenizer,
        DataCollatorWithPadding,
        Trainer,
        TrainingArguments,
    )
except ImportError as exc:
    raise SystemExit(
        "Missing ML dependencies. Install them first, e.g.:\n"
        "python3 -m pip install -r requirements-ml.txt datasets accelerate\n"
        f"Original error: {exc}"
    )


def read_jsonl(path: str) -> List[Dict]:
    rows = []
    with open(path, "r", encoding="utf-8") as file:
        for line in file:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def compute_metrics(eval_pred):
    logits, labels = eval_pred
    predictions = np.argmax(logits, axis=-1)
    return {
        "accuracy": accuracy_score(labels, predictions),
        "macro_f1": f1_score(labels, predictions, average="macro"),
        "weighted_f1": f1_score(labels, predictions, average="weighted"),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Fine-tune PhoBERT category classifier.")
    parser.add_argument("--dataset", default="data/category_dataset.jsonl")
    parser.add_argument("--model", default="vinai/phobert-large")
    parser.add_argument("--output-dir", default="models/phobert-category")
    parser.add_argument("--test-size", type=float, default=0.15)
    parser.add_argument("--epochs", type=float, default=3)
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--learning-rate", type=float, default=2e-5)
    parser.add_argument("--max-length", type=int, default=256)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    random.seed(args.seed)
    rows = read_jsonl(args.dataset)
    if not rows:
        raise RuntimeError(f"No rows found in {args.dataset}")

    labels = sorted({row["label"] for row in rows})
    label2id = {label: index for index, label in enumerate(labels)}
    id2label = {index: label for label, index in label2id.items()}

    train_rows, eval_rows = train_test_split(
        rows,
        test_size=args.test_size,
        random_state=args.seed,
        stratify=[row["label"] for row in rows],
    )

    tokenizer = AutoTokenizer.from_pretrained(args.model, use_fast=False)
    model = AutoModelForSequenceClassification.from_pretrained(
        args.model,
        num_labels=len(labels),
        label2id=label2id,
        id2label=id2label,
    )

    def tokenize(batch):
        return tokenizer(
            batch["text"],
            truncation=True,
            max_length=args.max_length,
        )

    train_dataset = Dataset.from_list([
        {"text": row["text"], "label": label2id[row["label"]]}
        for row in train_rows
    ]).map(tokenize, batched=True)

    eval_dataset = Dataset.from_list([
        {"text": row["text"], "label": label2id[row["label"]]}
        for row in eval_rows
    ]).map(tokenize, batched=True)

    training_args = TrainingArguments(
        output_dir=args.output_dir,
        eval_strategy="epoch",
        save_strategy="epoch",
        learning_rate=args.learning_rate,
        per_device_train_batch_size=args.batch_size,
        per_device_eval_batch_size=args.batch_size,
        num_train_epochs=args.epochs,
        weight_decay=0.01,
        load_best_model_at_end=True,
        metric_for_best_model="macro_f1",
        greater_is_better=True,
        logging_steps=50,
        seed=args.seed,
    )

    trainer = Trainer(
        model=model,
        args=training_args,
        train_dataset=train_dataset,
        eval_dataset=eval_dataset,
        tokenizer=tokenizer,
        data_collator=DataCollatorWithPadding(tokenizer=tokenizer),
        compute_metrics=compute_metrics,
    )

    trainer.train()
    metrics = trainer.evaluate()
    print(json.dumps(metrics, ensure_ascii=False, indent=2))

    os.makedirs(args.output_dir, exist_ok=True)
    trainer.save_model(args.output_dir)
    tokenizer.save_pretrained(args.output_dir)
    with open(os.path.join(args.output_dir, "labels.json"), "w", encoding="utf-8") as file:
        json.dump({"label2id": label2id, "id2label": id2label}, file, ensure_ascii=False, indent=2)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
