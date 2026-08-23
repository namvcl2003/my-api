#!/usr/bin/env python3
"""
NLP worker for Vietnamese news articles.

This worker is intentionally model-optional:
- If VIT5_MODEL is configured, it uses transformers text2text generation.
- If PHOBERT_CATEGORY_MODEL is configured, it uses transformers text classification.
- Otherwise it falls back to lightweight summary/category logic so the pipeline
  can be developed before heavy model training is ready.
"""

import argparse
import json
import os
import re
from datetime import datetime
from typing import Dict, List, Optional, Tuple

from bson import ObjectId
from pymongo import MongoClient

try:
    import torch
    from transformers import (
        T5Tokenizer,
        AutoModelForSeq2SeqLM,
        pipeline,
    )
    TRANSFORMERS_AVAILABLE = True

    def _get_device() -> str:
        if torch.backends.mps.is_available():
            return "mps"
        if torch.cuda.is_available():
            return "cuda"
        return "cpu"

except ImportError:
    TRANSFORMERS_AVAILABLE = False
    def _get_device() -> str:
        return "cpu"

try:
    import numpy as np
    from sentence_transformers import SentenceTransformer
    SENTENCE_TRANSFORMERS_AVAILABLE = True
except ImportError:
    SENTENCE_TRANSFORMERS_AVAILABLE = False

try:
    from underthesea import word_tokenize
    UNDERTHESEA_AVAILABLE = True
except ImportError:
    UNDERTHESEA_AVAILABLE = False


STANDARD_CATEGORIES = [
    "Thời sự",
    "Kinh tế",
    "Công nghệ",
    "Thể thao",
    "Giải trí",
    "Sức khỏe",
    "Giáo dục",
    "Pháp luật",
    "Du lịch",
    "Quốc tế",
]

APP_CATEGORIES = [
    "Xã hội",
    "Thế giới",
    "Kinh tế",
    "Kinh doanh",
    "Công nghệ",
    "Khoa học công nghệ",
    "Khác",  # nhãn chuẩn model phobert_news_classifier_v3 (14 nhãn) output trực tiếp — đổi từ "Ý kiến"
    "Giải trí",
    "Thể thao",
    "Pháp luật",
    "Giáo dục",
    "Sức khỏe",
    "Đời sống",
    "Du lịch",
    "Xe",
    "Ý kiến",
    "Thời sự",
    "Góc nhìn",
    "Bất động sản",
    "Khoa học",
    "Số hóa",
    "Startup",
    "Tâm sự",
    "Quốc tế",
]

# Copy nguyên từ utils/moderationRules.js's DEFAULT_SENSITIVE_KEYWORDS — chỉ dùng khi không đọc
# được SystemSettings.contentFilters.sensitiveKeywords từ DB (khởi động lần đầu/lỗi kết nối), để
# 2 bên khớp nhau lúc đó. Nguồn thật khi server chạy bình thường vẫn là DB (1 nơi cấu hình duy
# nhất, admin sửa qua Cài đặt hệ thống), Python chỉ đọc lại — không tự có bản sao riêng biệt.
DEFAULT_SENSITIVE_KEYWORDS = [
    "tử vong", "dịch bệnh", "giết", "án mạng", "bắt giữ", "khởi tố",
    "tham nhũng", "chiến tranh", "bạo lực", "tự tử",
]

SOURCE_CATEGORY_MAP = {
    "Xã hội": "Thời sự",
    "Thời sự": "Thời sự",
    "Kinh doanh": "Kinh tế",
    "Kinh tế": "Kinh tế",
    "Bất động sản": "Kinh tế",
    "Số hóa": "Công nghệ",
    "Công nghệ": "Công nghệ",
    "Khoa học": "Công nghệ",
    "Startup": "Công nghệ",
    "Thể thao": "Thể thao",
    "Giải trí": "Giải trí",
    "Sức khỏe": "Sức khỏe",
    "Đời sống": "Sức khỏe",
    "Giáo dục": "Giáo dục",
    "Pháp luật": "Pháp luật",
    "Du lịch": "Du lịch",
    "Thế giới": "Quốc tế",
    "Quốc tế": "Quốc tế",
}

PHOBERT_LABEL_MAP = {
    "Giải trí giới trẻ": "Giải trí",
    "Ngôi Sao": "Giải trí",
    "Thư giãn": "Giải trí",
    "Podcasts": "Giải trí",
}

KEYWORDS = {
    "Thời sự": ["chính phủ", "quốc hội", "thủ tướng", "bộ trưởng", "chính sách", "tỉnh", "thành phố"],
    "Kinh tế": ["ngân hàng", "chứng khoán", "doanh nghiệp", "thị trường", "lãi suất", "bất động sản"],
    "Công nghệ": ["công nghệ", "iphone", "ai", "trí tuệ nhân tạo", "phần mềm", "chip", "smartphone"],
    "Thể thao": ["bóng đá", "cầu thủ", "trận đấu", "giải đấu", "tennis", "olympic", "huy chương"],
    "Giải trí": ["ca sĩ", "diễn viên", "phim", "showbiz", "âm nhạc", "concert", "hoa hậu"],
    "Sức khỏe": ["bệnh viện", "bác sĩ", "bệnh", "sức khỏe", "thuốc", "điều trị", "vaccine"],
    "Giáo dục": ["học sinh", "sinh viên", "trường", "tuyển sinh", "đại học", "kỳ thi"],
    "Pháp luật": ["công an", "tòa án", "bị cáo", "khởi tố", "bắt giữ", "truy tố", "án tù"],
    "Du lịch": ["du lịch", "khách sạn", "resort", "điểm đến", "tour", "visa"],
    "Quốc tế": ["ukraine", "nga", "mỹ", "trung quốc", "gaza", "ngoại giao", "xung đột", "nato"],
}

CATEGORY_DESCRIPTIONS = {
    "Thời sự": "tin thời sự trong nước, chính phủ, quốc hội, chính sách, xã hội, giao thông, đô thị và đời sống công cộng tại Việt Nam",
    "Kinh tế": "tin kinh tế, kinh doanh, tài chính, ngân hàng, chứng khoán, thị trường, doanh nghiệp, bất động sản và giá cả",
    "Công nghệ": "tin công nghệ, trí tuệ nhân tạo, phần mềm, internet, điện thoại, thiết bị số, startup, khoa học kỹ thuật và chuyển đổi số",
    "Thể thao": "tin thể thao, bóng đá, cầu thủ, huấn luyện viên, trận đấu, giải đấu, kết quả thi đấu, tennis, golf và olympic",
    "Giải trí": "tin giải trí, phim ảnh, âm nhạc, ca sĩ, diễn viên, showbiz, thời trang, hoa hậu, nghệ thuật và văn hóa đại chúng",
    "Sức khỏe": "tin sức khỏe, y tế, bệnh viện, bác sĩ, bệnh, thuốc, điều trị, vaccine, dinh dưỡng và chăm sóc sức khỏe",
    "Giáo dục": "tin giáo dục, học sinh, sinh viên, trường học, đại học, tuyển sinh, kỳ thi, điểm thi, giáo viên và học bổng",
    "Pháp luật": "tin pháp luật, công an, tòa án, điều tra, khởi tố, bắt giữ, xét xử, tội phạm, án tù và vi phạm",
    "Du lịch": "tin du lịch, điểm đến, khách sạn, resort, tour, visa, hàng không, trải nghiệm du lịch và văn hóa địa phương",
    "Quốc tế": "tin thế giới, quốc tế, ngoại giao, xung đột, chiến tranh, chính trị nước ngoài, Mỹ, Trung Quốc, Nga và các tổ chức quốc tế",
}


def load_env_file(path: str = ".env") -> None:
    # Try .env relative to the project root (parent of this script's dir)
    script_dir = os.path.dirname(os.path.abspath(__file__))
    project_root = os.path.dirname(script_dir)  # my-api/
    candidates = [path, os.path.join(project_root, ".env")]

    env_path = None
    for candidate in candidates:
        if os.path.exists(candidate):
            env_path = candidate
            break
    if not env_path:
        return

    with open(env_path, "r", encoding="utf-8") as file:
        for raw_line in file:
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))

    # Resolve relative model paths to absolute (relative to project root) — PHẢI liệt kê đủ mọi
    # biến model, kể cả ARTICLE_EMBEDDING_MODEL, nếu không giá trị của nó vẫn ở dạng "./models/..."
    # trong khi CATEGORY_BI_ENCODER_MODEL đã bị resolve thành đường dẫn tuyệt đối — khiến so sánh
    # 2 chuỗi đường dẫn (NlpWorker.__init__, đoạn tái dùng bi-encoder cho embedding) LUÔN sai dù 2
    # biến trỏ cùng 1 model, và model bị nạp trùng 2 lần vào RAM một cách lãng phí.
    for var in (
        "VIT5_MODEL",
        "PHOBERT_CATEGORY_MODEL",
        "CATEGORY_BI_ENCODER_MODEL",
        "ARTICLE_EMBEDDING_MODEL",
        "ARTICLE_EMBEDDING_MODEL_AITEAMVN",
    ):
        val = os.environ.get(var, "")
        if val and (val.startswith("./") or val.startswith("../")):
            os.environ[var] = os.path.abspath(os.path.join(project_root, val))


def clean_text(text: Optional[str]) -> str:
    if not text:
        return ""
    return re.sub(r"\s+", " ", text).strip()


def split_sentences(text: str):
    parts = re.split(r"(?<=[.!?。])\s+", clean_text(text))
    return [part.strip() for part in parts if len(part.strip()) > 20]


VI_STOPWORDS = {
    "và", "là", "của", "các", "những", "một", "được", "cho", "biết", "với",
    "trong", "theo", "tại", "về", "đã", "này", "khi", "đến", "từ", "có",
    "không", "người", "nhiều", "sau", "trước", "cũng", "đang", "sẽ", "bị",
}


def _tokenize_vi(text: str):
    return [
        token
        for token in re.findall(r"[\wÀ-ỹ]+", clean_text(text).lower())
        if len(token) >= 3 and token not in VI_STOPWORDS
    ]


def _is_near_duplicate(candidate: str, accepted: list, threshold: float = 0.58) -> bool:
    cand = set(_tokenize_vi(candidate))
    if not cand:
        return False
    for item in accepted:
        other = set(_tokenize_vi(item))
        if not other:
            continue
        overlap = len(cand & other) / max(1, min(len(cand), len(other)))
        jaccard = len(cand & other) / max(1, len(cand | other))
        if overlap >= threshold or jaccard >= 0.42:
            return True
    return False


def _finalize_sentence(text: str) -> str:
    text = clean_text(text)
    text = re.sub(r"\s+([,.;:!?])", r"\1", text)
    text = re.sub(r"\.{2,}|…", "", text).strip(" -–—,;:")
    if not text:
        return ""
    if text[-1] not in ".!?":
        text += "."
    return text


def _fit_bullet_line(text: str, max_len: int = 155) -> str:
    text = _clean_bullet_line(text)
    if not text:
        return ""

    # Prefer a complete sentence over a hard truncation.
    sentences = split_sentences(text)
    if len(sentences) > 1:
        text = sentences[0]

    if len(text) > max_len:
        cut = max(
            text.rfind(".", 0, max_len),
            text.rfind(";", 0, max_len),
            text.rfind(",", 0, max_len),
        )
        if cut >= 80:
            text = text[:cut]
        else:
            words = text[:max_len].split()
            text = " ".join(words[:-1] if len(words) > 1 else words)

    return _finalize_sentence(text)


def fallback_summary(text: str, max_sentences: int = 3, max_chars: int = 500) -> str:
    sentences = split_sentences(text)
    if not sentences:
        return clean_text(text)[:max_chars]

    summary = " ".join(sentences[:max_sentences])
    if len(summary) > max_chars:
        summary = _finalize_sentence(summary[:max_chars].rsplit(" ", 1)[0])
    return summary


def normalize_summary_style(style: str) -> str:
    style = (style or "bullets").strip().lower().replace("-", "_")
    aliases = {
        "bullet": "bullets",
        "outline": "bullets",
        "dan_y": "bullets",
        "key_points": "bullets",
        "paragraph": "paragraph",
        "normal": "paragraph",
        "extractive": "extractive_bullets",
        "extractive_bullet": "extractive_bullets",
    }
    return aliases.get(style, style if style in {"paragraph", "bullets", "extractive_bullets"} else "bullets")


def _clean_bullet_line(line: str) -> str:
    line = clean_text(line)
    line = re.sub(r"^[-•*+\d\.\)\s]+", "", line).strip()
    return line


def format_bullet_summary(text: str, source_text: str = "", max_items: int = 5, max_chars: int = 900) -> str:
    """Normalize model/fallback summary into readable Vietnamese bullet points."""
    text = clean_text(text)
    if not text and source_text:
        text = fallback_summary(source_text, max_sentences=max_items, max_chars=max_chars)
    if not text:
        return ""

    raw_lines = [line.strip() for line in re.split(r"[\n\r]+", text) if line.strip()]
    candidate_lines = []
    for line in raw_lines:
        cleaned = _clean_bullet_line(line)
        if not cleaned:
            continue
        parts = split_sentences(cleaned) if len(cleaned) > 210 else [cleaned]
        candidate_lines.extend(parts)

    # If the model returns a plain paragraph, split it into concise points.
    if len(candidate_lines) <= 1:
        candidate_lines = split_sentences(text)

    if len(candidate_lines) < 3 and source_text:
        # Keep the summary useful even when the model produces one generic sentence.
        candidate_lines.extend(split_sentences(source_text)[: max_items + 2])

    bullets = []
    accepted_texts = []
    for line in candidate_lines:
        line = _fit_bullet_line(line)
        if len(line) < 28:
            continue
        if _is_near_duplicate(line, accepted_texts):
            continue
        accepted_texts.append(line)
        bullets.append(f"- {line}")
        if len(bullets) >= max_items:
            break

    result = "\n".join(bullets)
    if len(result) > max_chars:
        result = result[:max_chars].rsplit("\n", 1)[0]
    return result


def _is_noise_sentence(sentence: str) -> bool:
    lower = clean_text(sentence).lower()
    noise_patterns = [
        "ảnh:", "video:", "đọc thêm", "xem thêm", "theo dõi", "bấm vào",
        "click", "nguồn:", "liên hệ", "hotline", "email", "tải ứng dụng",
        "mời bạn đọc", "tin liên quan", "bình luận", "chia sẻ bài viết",
    ]
    if any(pattern in lower for pattern in noise_patterns):
        return True
    return len(lower) < 35


def _sentence_score(sentence: str, index: int, title_tokens: set, lead_tokens: set) -> float:
    tokens = set(_tokenize_vi(sentence))
    if not tokens:
        return 0.0

    title_overlap = len(tokens & title_tokens) / max(1, len(title_tokens))
    lead_overlap = len(tokens & lead_tokens) / max(1, len(lead_tokens))
    score = title_overlap * 4.0 + lead_overlap * 2.2

    # News key sentences often contain numbers, dates, locations and legal/action verbs.
    if re.search(r"\d", sentence):
        score += 0.8
    if re.search(r"\b(ngày|tháng|năm|hôm nay|sáng|chiều|tối|trưa)\b", sentence.lower()):
        score += 0.7
    action_keywords = [
        "khởi tố", "bắt", "tạm giam", "điều tra", "xử phạt", "phát hiện",
        "công bố", "cho biết", "xác định", "thiệt hại", "nguyên nhân",
        "kết quả", "mục tiêu", "dự kiến", "cảnh báo", "đề xuất",
    ]
    if any(keyword in sentence.lower() for keyword in action_keywords):
        score += 1.0

    length = len(sentence)
    if 70 <= length <= 170:
        score += 0.8
    elif length > 230:
        score -= 0.9

    # Lead sentences matter, but do not let every first sentence dominate.
    score += max(0, 1.6 - index * 0.18)
    return score


def _select_key_sentences(article: Dict, max_items: int = 4) -> List[Dict]:
    """Chấm điểm và chọn các câu đại diện nhất trong bài, giữ thứ tự xuất hiện gốc (không phải
    thứ tự điểm số). Dùng chung cho extractive_bullet_summary (hiển thị trực tiếp) và
    build_filtered_summary_prompt (lọc câu trước khi đưa vào ViT5) — tránh hai nơi tự chấm điểm
    câu theo hai cách khác nhau, dễ lệch kết quả khi chỉnh sửa một bên mà quên bên còn lại."""
    content = clean_text(article.get("raw_content") or article.get("content") or "")
    title = clean_text(article.get("title") or "")
    lead = clean_text(article.get("raw_summary") or article.get("summary") or "")
    if not content:
        return []

    title_tokens = set(_tokenize_vi(title))
    lead_tokens = set(_tokenize_vi(lead))
    sentences = [
        sentence
        for sentence in split_sentences(content)
        if not _is_noise_sentence(sentence)
    ]

    scored = []
    for index, sentence in enumerate(sentences[:80]):
        fitted = _fit_bullet_line(sentence)
        if not fitted:
            continue
        scored.append({
            "index": index,
            "text": fitted,
            "score": _sentence_score(fitted, index, title_tokens, lead_tokens),
        })

    selected = []
    for item in sorted(scored, key=lambda row: row["score"], reverse=True):
        if item["score"] <= 0:
            continue
        if _is_near_duplicate(item["text"], [s["text"] for s in selected], threshold=0.55):
            continue
        selected.append(item)
        if len(selected) >= max_items:
            break

    if len(selected) < 3:
        fallback_candidates = split_sentences(" ".join([lead, content]))
        for sentence in fallback_candidates:
            fitted = _fit_bullet_line(sentence)
            if len(fitted) < 28 or _is_near_duplicate(fitted, [s["text"] for s in selected], threshold=0.55):
                continue
            selected.append({"index": 999, "text": fitted, "score": 0.0})
            if len(selected) >= max_items:
                break

    # Keep reading order instead of score order.
    selected = sorted(selected[:max_items], key=lambda item: item["index"])
    return selected


def extractive_bullet_summary(article: Dict, max_items: int = 4, max_chars: int = 720) -> str:
    selected = _select_key_sentences(article, max_items=max_items)
    if not selected:
        return ""
    result = "\n".join(f"- {item['text']}" for item in selected)
    if len(result) > max_chars:
        result = result[:max_chars].rsplit("\n", 1)[0]
    return result


def build_filtered_summary_prompt(article: Dict, style: str, max_sentences: int = 12) -> str:
    """Lọc trước các câu quan trọng nhất trong TOÀN BÀI (tái dùng logic chấm điểm của
    extractive_bullet_summary) rồi mới đưa vào ViT5, thay vì nhồi thẳng content bị cắt cụt ở
    3000 ký tự đầu như trước — cách cũ khiến ViT5 gần như chỉ "thấy" khoảng 1/4 đầu bài, vì
    tokenizer còn cắt tiếp xuống max_length=512 token phía sau. Lọc trước theo điểm liên quan
    (title/sapo overlap, số liệu, ngày tháng, động từ sự kiện) giúp ViT5 nhận được thông tin trải
    đều cả bài thay vì chỉ phần mở đầu, đồng thời giảm nhiễu đưa vào mô hình sinh văn bản — hạn
    chế rủi ro hallucination vì input đã được rút gọn về đúng các câu có khả năng mang thông tin
    chính, thay vì toàn văn còn lẫn nhiều câu phụ."""
    selected = _select_key_sentences(article, max_items=max_sentences)
    content = " ".join(item["text"] for item in selected)
    if not content:
        content = clean_text(article.get("raw_content") or article.get("content") or "")[:3000]

    if style == "paragraph":
        return "vietnews: " + content
    if style == "extractive_bullets":
        return (
            "Tóm tắt các câu chính sau thành 3 đến 5 ý dạng gạch đầu dòng. "
            "Chỉ dùng thông tin có trong các câu này, không suy diễn: "
            + content
        )
    return (
        "Tóm tắt các câu chính sau thành dàn ý các ý chính. "
        "Yêu cầu 3 đến 5 gạch đầu dòng, ngắn gọn, nêu rõ ai, việc gì, ở đâu, khi nào, nguyên nhân hoặc kết quả nếu có. "
        "Không thêm thông tin ngoài các câu này: "
        + content
    )


def fallback_category(article: Dict) -> Tuple[str, float, str]:
    source_category = article.get("original_category") or article.get("category") or ""
    mapped = SOURCE_CATEGORY_MAP.get(source_category)

    text = " ".join([
        article.get("title") or "",
        article.get("summary") or "",
        article.get("content") or "",
    ]).lower()

    scores = {
        category: sum(text.count(keyword) for keyword in keywords)
        for category, keywords in KEYWORDS.items()
    }
    best_category = max(scores, key=scores.get)
    best_score = scores[best_category]
    total_score = sum(scores.values())

    if total_score == 0:
        return mapped or "Thời sự", 0.35, "fallback_source_mapping"

    confidence = 0.45 + (best_score / total_score) * 0.45
    if mapped and (best_score / total_score) < 0.35:
        return mapped, 0.65, "fallback_mapping_preferred"

    return best_category, min(confidence, 0.95), "fallback_keyword"


class BiEncoderCategoryClassifier:
    """Zero-shot category classifier using a Vietnamese sentence embedding model."""

    def __init__(self, model_name: str, device: str = "cpu"):
        if not SENTENCE_TRANSFORMERS_AVAILABLE:
            raise RuntimeError("sentence-transformers is not installed")
        self.model_name = model_name
        self.device = device
        print(f"[NLP] Loading category bi-encoder '{model_name}' on device={device} ...")
        self.model = SentenceTransformer(model_name, device=device)
        self.label_texts = [
            self._prepare_text(f"{category}. {CATEGORY_DESCRIPTIONS[category]}")
            for category in STANDARD_CATEGORIES
        ]
        self.label_embeddings = self._normalize(
            self.model.encode(
                self.label_texts,
                convert_to_numpy=True,
                normalize_embeddings=True,
                show_progress_bar=False,
            )
        )
        print("[NLP] Category bi-encoder ready")

    def _prepare_text(self, text: str) -> str:
        text = clean_text(text).lower()
        if UNDERTHESEA_AVAILABLE:
            try:
                return word_tokenize(text, format="text")
            except Exception:
                return text
        return text

    def _build_article_text(self, article: Dict) -> str:
        parts = [
            article.get("title") or "",
            article.get("summary") or "",
            (article.get("content") or "")[:1600],
        ]
        return self._prepare_text(" ".join(parts))

    @staticmethod
    def _normalize(matrix):
        matrix = np.asarray(matrix, dtype=np.float32)
        norms = np.linalg.norm(matrix, axis=-1, keepdims=True)
        return matrix / np.clip(norms, 1e-12, None)

    def classify(self, article: Dict) -> Tuple[str, float, str]:
        text = self._build_article_text(article)
        if not text:
            return fallback_category(article)

        embedding = self.model.encode(
            [text],
            convert_to_numpy=True,
            normalize_embeddings=True,
            show_progress_bar=False,
        )[0]
        embedding = self._normalize(embedding)
        scores = np.dot(self.label_embeddings, embedding)
        best_index = int(np.argmax(scores))
        best_score = float(scores[best_index])

        # Cosine similarity is not calibrated probability; convert to a readable confidence.
        confidence = max(0.35, min(0.98, (best_score + 1.0) / 2.0))
        return STANDARD_CATEGORIES[best_index], confidence, f"bi_encoder:{self.model_name}"


def _load_category_aliases() -> Dict[str, list]:
    """Đọc config/category-aliases.json — file này CHUNG với models/Article.js (Node) qua
    require('../config/category-aliases.json'), tránh định nghĩa 2 bảng alias lệch nhau dần."""
    path = os.path.join(os.path.dirname(__file__), "..", "config", "category-aliases.json")
    try:
        with open(path, "r", encoding="utf-8") as file:
            return json.load(file)
    except Exception as exc:
        print(f"[NLP] Không đọc được category-aliases.json: {exc} — bỏ qua resolve category_id")
        return {}


class NlpWorker:
    def __init__(self, categories_collection=None, settings_collection=None):
        # category_id_by_name: tên Category chuẩn hoá (đúng như lưu trong collection categories)
        # -> ObjectId. alias_to_canonical: nhãn thô (vd "Kinh doanh") -> tên chuẩn (vd "Kinh tế").
        # Dùng để tự gán Article.category_id ngay khi NLP xác định category cuối cùng, thay vì
        # chỉ dựa vào backfill thủ công sau này — xem routes/admin/_lib/categoryBackfill.js (logic
        # tương đương phía Node, dùng khi biên tập viên bấm nút "Đồng bộ" trên màn Danh mục).
        self.category_id_by_name: Dict[str, "ObjectId"] = {}
        self.alias_to_canonical: Dict[str, str] = {}
        aliases = _load_category_aliases()
        for canonical, alias_list in aliases.items():
            for alias in alias_list:
                self.alias_to_canonical[alias] = canonical
        if categories_collection is not None:
            try:
                for doc in categories_collection.find({}, {"name": 1}):
                    self.category_id_by_name[doc["name"]] = doc["_id"]
            except Exception as exc:
                print(f"[NLP] Không đọc được collection categories: {exc} — bỏ qua resolve category_id")

        # Từ khoá nhạy cảm — đọc cùng 1 nguồn DB mà utils/moderationRules.js (Node) dùng, để 2 bên
        # không lệch danh sách theo thời gian (đúng lớp lỗi "2 nơi, quên đồng bộ" đã gặp nhiều lần
        # trong dự án). Trước đây không có chỗ nào ở khâu NLP kiểm tra từ khoá nhạy cảm — bài nhạy
        # cảm crawl xong bị auto-approve công khai ngay, "hàng chờ duyệt" phía Node chỉ lọc được
        # bài đã ở trạng thái pending vì lý do khác, không hề chặn được bài mới từ gốc.
        self.sensitive_keywords = list(DEFAULT_SENSITIVE_KEYWORDS)
        if settings_collection is not None:
            try:
                doc = settings_collection.find_one({"key": "main"}, {"contentFilters.sensitiveKeywords": 1})
                configured = (doc or {}).get("contentFilters", {}).get("sensitiveKeywords")
                if isinstance(configured, list) and configured:
                    self.sensitive_keywords = configured
            except Exception as exc:
                print(f"[NLP] Không đọc được SystemSettings.contentFilters: {exc} — dùng danh sách từ khoá mặc định")

        self.vit5_model_name = os.getenv("VIT5_MODEL", "").strip()
        self.phobert_model = os.getenv("PHOBERT_CATEGORY_MODEL", "").strip()
        self.bi_encoder_model = os.getenv("CATEGORY_BI_ENCODER_MODEL", "").strip()
        self.summary_style = normalize_summary_style(os.getenv("SUMMARY_STYLE", "bullets"))
        self.device = _get_device()
        self.tokenizer = None
        self.model = None
        self.category_pipe = None
        self.bi_encoder_classifier = None

        if TRANSFORMERS_AVAILABLE and self.vit5_model_name:
            print(f"[NLP] Loading ViT5 model '{self.vit5_model_name}' on device={self.device} ...")
            self.tokenizer = T5Tokenizer.from_pretrained(
                self.vit5_model_name, legacy=True, clean_up_tokenization_spaces=True
            )
            self.model = AutoModelForSeq2SeqLM.from_pretrained(self.vit5_model_name)
            if self.device != "cpu":
                self.model = self.model.to(self.device)
            self.model.eval()
            print(f"[NLP] ViT5 ready — params: {sum(p.numel() for p in self.model.parameters())//1_000_000}M")

        if TRANSFORMERS_AVAILABLE and self.phobert_model:
            print(f"[NLP] Loading PhoBERT model '{self.phobert_model}' ...")
            self.category_pipe = pipeline(
                "text-classification", model=self.phobert_model, top_k=None, device=-1
            )
            print("[NLP] PhoBERT ready")

        if self.bi_encoder_model:
            try:
                self.bi_encoder_classifier = BiEncoderCategoryClassifier(
                    self.bi_encoder_model,
                    device=self.device,
                )
            except Exception as exc:
                print(f"[NLP] Category bi-encoder error: {exc} — using existing classifier/fallback")

        # Embedding ngữ nghĩa — tính LUÔN trong lúc NLP xử lý bài, không còn phải chạy riêng
        # ml/generate_article_embeddings.py sau đó (script đó vẫn giữ để backfill bài cũ/đổi model).
        # Model chính (bkai) mặc định TRÙNG CATEGORY_BI_ENCODER_MODEL — nếu bi_encoder_classifier
        # đã nạp đúng model này rồi thì dùng lại luôn SentenceTransformer đã có sẵn trong RAM, tránh
        # nạp trùng 2 lần cùng 1 model ~500MB.
        self.embedding_model_name = os.getenv("ARTICLE_EMBEDDING_MODEL", "").strip() or self.bi_encoder_model
        self.embedding_model = None
        if self.bi_encoder_classifier is not None and self.embedding_model_name == self.bi_encoder_model:
            self.embedding_model = self.bi_encoder_classifier.model
            print(f"[NLP] Dùng lại bi-encoder đã nạp ({self.embedding_model_name}) để sinh embedding")
        elif SENTENCE_TRANSFORMERS_AVAILABLE and self.embedding_model_name:
            try:
                print(f"[NLP] Loading embedding model '{self.embedding_model_name}' on device={self.device} ...")
                self.embedding_model = SentenceTransformer(self.embedding_model_name, device=self.device)
                print("[NLP] Embedding model ready")
            except Exception as exc:
                print(f"[NLP] Embedding model load error: {exc} — bỏ qua sinh embedding")

        # Model so sánh (AITeamVN/Vietnamese_Embedding, 1024 chiều) — độc lập hoàn toàn, ghi vào
        # field embedding_aiteamvn riêng (xem models/Article.js INTERNAL_ONLY_FIELDS,
        # services/semanticEncoderService.js MODEL_REGISTRY phía Node).
        self.embedding_model_aiteamvn_name = os.getenv("ARTICLE_EMBEDDING_MODEL_AITEAMVN", "").strip()
        self.embedding_model_aiteamvn = None
        if SENTENCE_TRANSFORMERS_AVAILABLE and self.embedding_model_aiteamvn_name:
            try:
                print(f"[NLP] Loading embedding model AITeamVN '{self.embedding_model_aiteamvn_name}' ...")
                self.embedding_model_aiteamvn = SentenceTransformer(
                    self.embedding_model_aiteamvn_name, device=self.device
                )
                print("[NLP] Embedding model AITeamVN ready")
            except Exception as exc:
                print(f"[NLP] Embedding model AITeamVN load error: {exc} — bỏ qua")

    def build_embeddings(self, article: Dict, summary_text: str = "") -> Dict:
        """Sinh embedding ngữ nghĩa cho 1 bài — dùng ĐÚNG công thức ghép văn bản như
        ml/generate_article_embeddings.py (title + ai_summary/summary + content[:1800]) để vector
        sinh ra lúc NLP và lúc chạy batch backfill tương thích, so sánh được với nhau. Ưu tiên
        summary_text (tóm tắt VỪA sinh ở bước summarize() ngay trước đó) hơn article.get("summary")
        cũ trong DB, vì đây là bản mới nhất phản ánh đúng nội dung bài."""
        if self.embedding_model is None and self.embedding_model_aiteamvn is None:
            return {}

        text = clean_text(" ".join([
            article.get("title") or "",
            summary_text or article.get("ai_summary") or article.get("summary") or "",
            (article.get("raw_content") or article.get("content") or "")[:1800],
        ]))
        if not text:
            return {}

        result: Dict = {}
        if self.embedding_model is not None:
            try:
                vector = self.embedding_model.encode(
                    [text], convert_to_numpy=True, normalize_embeddings=True, show_progress_bar=False
                )[0]
                result["embedding"] = vector.astype(float).tolist()
                result["embedding_model"] = self.embedding_model_name
                result["embedding_generated_at"] = datetime.utcnow()
            except Exception as exc:
                print(f"[NLP] Embedding (bkai) error: {exc} — bỏ qua")
        if self.embedding_model_aiteamvn is not None:
            try:
                vector = self.embedding_model_aiteamvn.encode(
                    [text], convert_to_numpy=True, normalize_embeddings=True, show_progress_bar=False
                )[0]
                result["embedding_aiteamvn"] = vector.astype(float).tolist()
                result["embedding_aiteamvn_model"] = self.embedding_model_aiteamvn_name
                result["embedding_aiteamvn_generated_at"] = datetime.utcnow()
            except Exception as exc:
                print(f"[NLP] Embedding (AITeamVN) error: {exc} — bỏ qua")
        return result

    def resolve_category_id(self, category_text: Optional[str]) -> Optional["ObjectId"]:
        """Map nhãn category thô (text tự do NLP vừa xác định) sang Category._id chuẩn hoá, nếu
        khớp được. Trả None nếu không khớp (nhãn lạ chưa có Category tương ứng) — KHÔNG tự tạo
        Category mới, để biên tập viên chủ động thêm qua giao diện quản trị khi cần."""
        if not category_text or not self.category_id_by_name:
            return None
        if category_text in self.category_id_by_name:
            return self.category_id_by_name[category_text]
        canonical = self.alias_to_canonical.get(category_text)
        return self.category_id_by_name.get(canonical) if canonical else None

    def detect_sensitive_keywords(self, article: Dict) -> List[str]:
        """Khớp đúng logic detectSensitiveKeywords() phía utils/moderationRules.js — so khớp
        chuỗi con, không phân biệt hoa/thường, trên title + summary + ai_summary + content."""
        text = " ".join(
            str(article.get(field) or "")
            for field in ("title", "summary", "ai_summary", "content")
        ).lower()
        return [kw for kw in self.sensitive_keywords if kw.lower() in text][:6]

    def summarize(self, article: Dict) -> Tuple[str, str]:
        """ViT5 là phương án chính khi model khả dụng (đầu vào đã được lọc trước về các câu điểm
        cao nhất trên toàn bài — build_filtered_summary_prompt() — không còn nhồi content thô bị
        cắt cụt). Extractive key-points chỉ còn là lưới an toàn khi ViT5 lỗi hoặc chưa cấu hình
        model — trước đây extractive được thử trước và gần như luôn thành công nên nhánh ViT5
        trong thực tế chưa từng chạy dù model đã nạp sẵn; nay đảo thứ tự để ViT5 thực sự sinh nội
        dung thay vì chỉ trích nguyên câu có sẵn trong bài."""
        content = clean_text(article.get("raw_content") or article.get("content") or "")
        if not content:
            return "", "failed_no_content"

        if self.model is not None and self.tokenizer is not None:
            try:
                source_text = build_filtered_summary_prompt(article, self.summary_style)
                inputs = self.tokenizer(
                    source_text,
                    return_tensors="pt",
                    max_length=512,
                    truncation=True,
                    padding=False,
                )
                if self.device != "cpu":
                    inputs = {k: v.to(self.device) for k, v in inputs.items()}

                with torch.no_grad():
                    output_ids = self.model.generate(
                        **inputs,
                        max_length=220,
                        min_length=45,
                        num_beams=4,
                        early_stopping=True,
                        no_repeat_ngram_size=3,
                        length_penalty=0.9,
                    )
                text = clean_text(
                    self.tokenizer.decode(output_ids[0], skip_special_tokens=True)
                )
                if text and len(text) > 20:
                    if self.summary_style == "bullets":
                        return (
                            format_bullet_summary(text, source_text=content, max_items=4, max_chars=720),
                            f"{self.vit5_model_name}:bullets",
                        )
                    return text, self.vit5_model_name
            except Exception as exc:
                print(f"[NLP] ViT5 error: {exc} — using fallback")

        # Chỉ tới đây khi ViT5 không có model hoặc vừa lỗi ở trên — dùng extractive làm dự phòng
        # thông minh, vẫn tốt hơn nhiều so với việc lấy đại N câu đầu bài không phân biệt.
        if self.summary_style in {"bullets", "extractive_bullets"}:
            summary = extractive_bullet_summary(article, max_items=4, max_chars=720)
            if summary:
                return summary, "extractive_key_points:v2_fallback"

        if self.summary_style == "bullets":
            return (
                format_bullet_summary("", source_text=content, max_items=4, max_chars=720),
                "fallback_bullets",
            )

        return fallback_summary(content, max_sentences=6, max_chars=1200), "fallback_first_sentences"

    def classify(self, article: Dict) -> Tuple[str, float, str]:
        if self.category_pipe:
            try:
                text = clean_text(" ".join([
                    article.get("title") or "",
                    article.get("summary") or "",
                    (article.get("content") or "")[:1200],
                ]))
                results = self.category_pipe(text, truncation=True, max_length=256)
                flat_results = results[0] if results and isinstance(results[0], list) else results
                if flat_results:
                    best = max(flat_results, key=lambda item: item.get("score", 0))
                    raw_label = best.get("label", "")
                    label = PHOBERT_LABEL_MAP.get(raw_label, raw_label)
                    score = float(best.get("score", 0))
                    if label in APP_CATEGORIES:
                        return label, score, f"phobert:{self.phobert_model}:{raw_label}"
            except Exception as exc:
                print(f"[NLP] PhoBERT classify error: {exc} — using bi-encoder/fallback")

        if self.bi_encoder_classifier is not None:
            try:
                return self.bi_encoder_classifier.classify(article)
            except Exception as exc:
                print(f"[NLP] Category bi-encoder classify error: {exc} — using fallback")

        return fallback_category(article)

    def process_article(self, article: Dict, force_resummarize: bool = True) -> Dict:
        category, confidence, category_model = self.classify(article)
        original_category = article.get("original_category") or article.get("category")
        confidence_threshold = float(os.getenv("NLP_CONFIDENCE_THRESHOLD", "0.8"))
        low_confidence = confidence < confidence_threshold
        if low_confidence:
            category = article.get("category") or category
            category_model = f"{category_model}:low_confidence"

        result = {
            "category": category,
            "original_category": original_category,
            "classification_confidence": confidence,
            "classification_method": category_model,
            "category_model": category_model,
            "nlp_status": "done",
            "processed_at": datetime.utcnow(),
        }

        # Độ tin cậy phân loại thấp VÀ/HOẶC nội dung nhạy cảm — giữ bài lại chờ biên tập viên xác
        # nhận thay vì tự động công khai. Chỉ chuyển sang 'pending' nếu đang ở trạng thái mặc định
        # 'approved' (chưa từng qua tay người); không đè lên quyết định người đã có sẵn
        # ('rejected'/'unpublished'/'draft'/'scheduled') — publishableQuery() loại 'pending' khỏi
        # app công khai nên bài sẽ không hiện ra cho tới khi được duyệt qua màn Kiểm duyệt.
        reasons = []
        if low_confidence:
            reasons.append(
                f"Độ tin cậy phân loại AI thấp ({confidence:.0%} < {confidence_threshold:.0%})"
            )
        matched_keywords = self.detect_sensitive_keywords(article)
        if matched_keywords:
            reasons.append(f"Nội dung nhạy cảm: {', '.join(matched_keywords[:3])}")
        if reasons and (article.get("moderation_status") or "approved") == "approved":
            result["moderation_status"] = "pending"
            result["moderation_reason"] = (
                " · ".join(reasons) + " — cần biên tập viên xác nhận trước khi xuất bản."
            )
        # Tự gán category_id ngay khi NLP xác định category cuối cùng — chỉ set khi khớp được
        # (không set None đè lên category_id đã có sẵn nếu nhãn không khớp, tránh xoá nhầm 1 giá
        # trị category_id đã được biên tập viên gán tay từ trước).
        resolved_category_id = self.resolve_category_id(category)
        if resolved_category_id:
            result["category_id"] = resolved_category_id

        # BTV đã xem qua/sửa qua tóm tắt lúc soạn bài (nút "AI hỗ trợ", summary_status đã 'done'
        # ngay lúc lưu — xem routes/admin.js) — không âm thầm ghi đè, trừ khi chủ động chạy
        # --reprocess (force_resummarize=True mặc định để không đổi hành vi ở mọi nơi gọi khác).
        already_reviewed = (
            not force_resummarize
            and article.get("summary_status") == "done"
            and (article.get("ai_summary") or "").strip()
        )
        if already_reviewed:
            # Giữ nguyên các field tóm tắt hiện có trong response — caller (vd. main() bên dưới)
            # đọc update["summary_model"] vô điều kiện ngay sau process_article().
            result.update({
                "ai_summary": article.get("ai_summary"),
                "summary_model": article.get("summary_model", "editor_reviewed"),
                "summary_style": article.get("summary_style", self.summary_style),
                "summary_status": "done",
                "summary_generated_at": article.get("summary_generated_at", datetime.utcnow()),
            })
            result.update(self.build_embeddings(article, summary_text=article.get("ai_summary")))
            return result

        summary, summary_model = self.summarize(article)
        result.update({
            "ai_summary": summary,
            "summary_model": summary_model,
            "summary_style": self.summary_style,
            "summary_status": "done" if summary else "failed",
            "summary_generated_at": datetime.utcnow(),
        })
        result.update(self.build_embeddings(article, summary_text=summary))
        return result


def build_query(reprocess: bool) -> Dict:
    crawl_filter = {
        "$or": [
            {"crawl_status": {"$in": ["success", "partial"]}},
            {"crawl_status": {"$exists": False}},
            {"crawl_status": None},
        ]
    }

    if reprocess:
        return {
            "$and": [
                crawl_filter,
                {"content": {"$exists": True, "$ne": ""}},
            ]
        }

    return {
        "$and": [
            crawl_filter,
            {"content": {"$exists": True, "$ne": ""}},
            {
                "$or": [
                    {"nlp_status": {"$exists": False}},
                    {"nlp_status": "pending"},
                    {"nlp_status": None},
                    {"summary_status": "pending"},
                    {"ai_summary": {"$exists": False}},
                    {"ai_summary": None},
                    {"ai_summary": ""},
                ]
            },
        ]
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Process pending NLP jobs for news articles.")
    parser.add_argument("--limit", type=int, default=0,
                        help="Max articles to process (0 = no limit, process all)")
    parser.add_argument("--reprocess", action="store_true",
                        help="Reprocess all articles (including already-done), not just pending")
    parser.add_argument("--dry-run", action="store_true",
                        help="Print results without writing to MongoDB")
    parser.add_argument("--model", type=str, default=None,
                        help="Override VIT5_MODEL env variable (e.g. VietAI/vit5-base-vietnews-summarization)")
    parser.add_argument("--category-bi-encoder", type=str, default=None,
                        help="Override CATEGORY_BI_ENCODER_MODEL env variable")
    parser.add_argument("--phobert-category-model", type=str, default=None,
                        help="Override PHOBERT_CATEGORY_MODEL env variable")
    parser.add_argument("--summary-style", type=str, default=None,
                        choices=["paragraph", "bullets", "extractive_bullets"],
                        help="Summary output style. Default: SUMMARY_STYLE env or bullets")
    args = parser.parse_args()

    load_env_file()

    if args.model:
        os.environ["VIT5_MODEL"] = args.model
    if args.category_bi_encoder:
        os.environ["CATEGORY_BI_ENCODER_MODEL"] = args.category_bi_encoder
    if args.phobert_category_model:
        os.environ["PHOBERT_CATEGORY_MODEL"] = args.phobert_category_model
    if args.summary_style:
        os.environ["SUMMARY_STYLE"] = args.summary_style

    mongo_uri = os.getenv("MONGODB_URI")
    database_name = os.getenv("MONGODB_DATABASE", "news_database")

    if not mongo_uri:
        raise RuntimeError("MONGODB_URI is required. Set it in .env or environment.")

    def make_client():
        return MongoClient(
            mongo_uri,
            serverSelectionTimeoutMS=30000,
            connectTimeoutMS=30000,
            socketTimeoutMS=60000,
        )

    client = make_client()
    collection = client[database_name]["news_articles"]
    worker = NlpWorker(
        categories_collection=client[database_name]["categories"],
        settings_collection=client[database_name]["systemsettings"],
    )

    vit5_active = worker.model is not None
    phobert_active = worker.category_pipe is not None
    bi_encoder_active = worker.bi_encoder_classifier is not None
    embedding_active = worker.embedding_model is not None
    embedding_aiteamvn_active = worker.embedding_model_aiteamvn is not None
    print(f"[NLP] ViT5={'ON' if vit5_active else 'OFF (fallback)'}  "
          f"PhoBERT={'ON' if phobert_active else 'OFF (fallback)'}  "
          f"BiEncoder={'ON' if bi_encoder_active else 'OFF'}")
    print(f"[NLP] Embedding(bkai)={'ON' if embedding_active else 'OFF'}  "
          f"Embedding(AITeamVN)={'ON' if embedding_aiteamvn_active else 'OFF'}")
    print(f"[NLP] device={worker.device}")
    print(f"[NLP] summary_style={worker.summary_style}")

    query = build_query(args.reprocess)
    total_pending = collection.count_documents(query)
    limit = args.limit
    display_limit = f"{limit}" if limit > 0 else "all"
    print(f"[NLP] Articles matched: {total_pending}, processing: {display_limit}")
    if args.dry_run:
        print("[NLP] DRY RUN — not writing to DB")

    # Fetch IDs upfront so cursor doesn't time out during slow inference
    cursor = collection.find(query, {"_id": 1}).sort("crawl_timestamp", -1)
    if limit > 0:
        cursor = cursor.limit(limit)
    article_ids = [doc["_id"] for doc in cursor]

    processed = 0
    vit5_count = 0
    fallback_count = 0
    start = datetime.utcnow()

    for article_id in article_ids:
        article = collection.find_one({"_id": article_id})
        if not article:
            continue

        update = worker.process_article(article, force_resummarize=args.reprocess)
        processed += 1
        used_vit5 = update["summary_model"] not in (
            "fallback_first_sentences",
            "fallback_existing_summary",
            "fallback_bullets",
            "extractive_bullets",
            "extractive_key_points:v2",
        )
        if used_vit5:
            vit5_count += 1
        else:
            fallback_count += 1

        elapsed = (datetime.utcnow() - start).total_seconds()
        avg = elapsed / processed

        print(
            f"[{processed}/{len(article_ids)}] {str(article_id)[:8]}... "
            f"cat={update['category']} ({update['classification_confidence']:.2f}, {update['category_model']}) | "
            f"summary={'ViT5' if used_vit5 else 'fallback'} "
            f"({len(update.get('ai_summary',''))} chars) | "
            f"{avg:.1f}s/article"
        )
        if not args.dry_run:
            for attempt in range(3):
                try:
                    collection.update_one({"_id": article_id}, {"$set": update})
                    break
                except Exception as exc:
                    if attempt == 2:
                        print(f"[NLP] Write failed after 3 attempts: {exc}")
                        break
                    print(f"[NLP] Write error (retry {attempt + 1}/3): {exc}")
                    import time
                    time.sleep(2 ** attempt)
                    # Reconnect
                    try:
                        client.close()
                    except Exception:
                        pass
                    client = make_client()
                    collection = client[database_name]["news_articles"]

    total_time = (datetime.utcnow() - start).total_seconds()
    print(f"\n[NLP] Done: {processed} articles in {total_time:.1f}s")
    print(f"       ViT5 summaries: {vit5_count} | fallback: {fallback_count}")
    client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
