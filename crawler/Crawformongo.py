#crawler/Crawformongo.py 
import requests
from bs4 import BeautifulSoup
import json
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import urljoin, urlparse
import logging
import re
from typing import List, Dict, Optional
import hashlib
import random
from pymongo import MongoClient, UpdateOne
from pymongo.errors import ConnectionFailure, DuplicateKeyError, BulkWriteError
from bson import ObjectId
import os
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import wraps
from collections import deque
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime



try:
    from underthesea import sent_tokenize, word_tokenize
    UNDERTHESEA_AVAILABLE = True
except ImportError:
    UNDERTHESEA_AVAILABLE = False

try:
    import numpy as np
    from sentence_transformers import SentenceTransformer
    SENTENCE_TRANSFORMERS_AVAILABLE = True
except ImportError:
    SENTENCE_TRANSFORMERS_AVAILABLE = False

# Thiết lập logging
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)

def env_float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, default))
    except (TypeError, ValueError):
        return default


# ============================================================================
# RATE LIMITER
# ============================================================================

class RateLimiter:
    """
    Token bucket rate limiter để kiểm soát số request/giây
    """
    def __init__(self, max_calls: int = 10, period: float = 1.0):
        """
        Args:
            max_calls: Số lượng request tối đa
            period: Trong khoảng thời gian (giây)
        """
        self.max_calls = max_calls
        self.period = period
        self.calls = deque()

    def __call__(self, func):
        @wraps(func)
        def wrapper(*args, **kwargs):
            now = time.time()

            # Xóa các calls cũ hơn period
            while self.calls and self.calls[0] < now - self.period:
                self.calls.popleft()

            # Nếu đã đạt max_calls, chờ
            if len(self.calls) >= self.max_calls:
                sleep_time = self.period - (now - self.calls[0])
                if sleep_time > 0:
                    logger.debug(f"Rate limit reached, sleeping {sleep_time:.2f}s")
                    time.sleep(sleep_time)
                    self.calls.popleft()

            # Ghi nhận request này
            self.calls.append(time.time())

            return func(*args, **kwargs)
        return wrapper

    def wait_if_needed(self):
        """Chờ nếu cần thiết để tuân thủ rate limit"""
        now = time.time()
        while self.calls and self.calls[0] < now - self.period:
            self.calls.popleft()

        if len(self.calls) >= self.max_calls:
            sleep_time = self.period - (now - self.calls[0])
            if sleep_time > 0:
                time.sleep(sleep_time)
                self.calls.popleft()

        self.calls.append(time.time())






# ============================================================================
# TEXTRANK SUMMARIZER
# ============================================================================

# ============================================================================
# DUPLICATE DETECTOR
# ============================================================================

class DuplicateDetector:
    """
    Phát hiện bài báo trùng lặp
    """
    
    def __init__(self, collection, event_collection=None):
        self.collection = collection
        self.event_collection = event_collection

    def _normalize_tokens(self, text: str) -> List[str]:
        text = (text or "").lower()
        text = re.sub(r'[^\w\sÀ-ỹ]', ' ', text)
        tokens = [
            token for token in re.sub(r'\s+', ' ', text).split()
            if len(token) > 2 and token not in {
                'của', 'cho', 'với', 'trong', 'được', 'những', 'các',
                'một', 'này', 'theo', 'sau', 'trước', 'khi', 'tại',
                'người', 'việt', 'nam', 'và', 'là', 'có', 'đã'
            }
        ]
        return tokens

    def _simhash(self, text: str, bits: int = 64) -> str:
        tokens = self._normalize_tokens(text)
        if not tokens:
            return ""

        vector = [0] * bits
        for token in tokens:
            digest = int(hashlib.md5(token.encode('utf-8')).hexdigest(), 16)
            for bit in range(bits):
                vector[bit] += 1 if digest & (1 << bit) else -1

        value = 0
        for bit, weight in enumerate(vector):
            if weight >= 0:
                value |= (1 << bit)
        return f"{value:016x}"

    def _hamming_distance(self, left_hash: str, right_hash: str) -> int:
        if not left_hash or not right_hash:
            return 64
        try:
            return bin(int(left_hash, 16) ^ int(right_hash, 16)).count("1")
        except Exception:
            return 64

    def _article_signature_text(self, article) -> str:
        return " ".join([
            article.title or "",
            article.summary or "",
            (article.content or "")[:1500],
        ])

    def _parse_article_time(self, article) -> datetime:
        if getattr(article, 'published_at', None):
            return article.published_at
        if article.publish_date:
            try:
                return datetime.fromisoformat(article.publish_date.replace('Z', '+00:00'))
            except Exception:
                pass
        return datetime.now()

    def _candidate_query(self, article, max_time_gap_hours: int = 72) -> Dict:
        article_time = self._parse_article_time(article)
        start = article_time - timedelta(hours=max_time_gap_hours)
        end = article_time + timedelta(hours=max_time_gap_hours)
        category_terms = [term for term in {article.category, getattr(article, 'original_category', '')} if term]
        category_filters = []
        for term in category_terms:
            category_filters.extend([
                {'category': term},
                {'original_category': term},
            ])
        if not category_filters:
            category_filters = [{'source': {'$ne': article.source}}]

        query = {
            'title': {'$exists': True, '$ne': ''},
            'content': {'$exists': True, '$ne': ''},
            'url': {'$ne': article.url},
            '$or': category_filters,
            '$and': [
                {
                    '$or': [
                        {'published_at': {'$gte': start, '$lte': end}},
                        {
                            'published_at': {'$exists': False},
                            'crawl_timestamp': {
                                '$gte': start.strftime('%Y-%m-%d %H:%M:%S'),
                                '$lte': end.strftime('%Y-%m-%d %H:%M:%S'),
                            }
                        }
                    ]
                }
            ]
        }
        return query

    def _candidate_simhash(self, candidate: Dict) -> str:
        stored = candidate.get('near_duplicate_hash') or candidate.get('content_simhash')
        if stored:
            return stored
        text = " ".join([
            candidate.get('title') or "",
            candidate.get('summary') or "",
            (candidate.get('content') or "")[:1500],
        ])
        return self._simhash(text)

    def assign_event_cluster(self, article, similar_article: Dict, method: str, score: float) -> Optional[str]:
        if self.event_collection is None or not similar_article:
            return similar_article.get('event_id') if similar_article else None

        now = datetime.now()
        event_id = similar_article.get('event_id') or getattr(article, 'event_id', None)
        if event_id:
            self.event_collection.update_one(
                {'_id': event_id},
                {
                    '$addToSet': {
                        'article_ids': {'$each': [similar_article.get('_id'), article.id]},
                        'sources': {'$each': [similar_article.get('source'), article.source]},
                    },
                    '$set': {
                        'last_updated_at': now,
                        'cluster_method': method,
                        'cluster_score': score,
                    }
                },
                upsert=False
            )
            self.collection.update_one({'_id': similar_article.get('_id')}, {'$set': {'event_id': event_id}})
            return event_id

        event_id = ObjectId()
        self.event_collection.insert_one({
            '_id': event_id,
            'event_title': similar_article.get('title') or article.title,
            'event_summary': similar_article.get('summary') or article.summary,
            'event_keywords': [],
            'article_ids': [similar_article.get('_id'), article.id],
            'sources': list({similar_article.get('source'), article.source}),
            'category': article.category or similar_article.get('category'),
            'cluster_method': method,
            'cluster_score': score,
            'first_seen_at': now,
            'last_updated_at': now,
        })
        self.collection.update_one({'_id': similar_article.get('_id')}, {'$set': {'event_id': event_id}})
        return event_id
    
    def is_duplicate(self, article, similarity_threshold: Optional[float] = None) -> Dict:
        """
        Kiểm tra bài viết có trùng lặp không
        
        Returns:
            {
                'is_duplicate': bool,
                'reason': str,
                'similar_article': dict or None
            }
        """
        if similarity_threshold is None:
            similarity_threshold = env_float("DEDUP_SIMILARITY_THRESHOLD", 0.85)

        article.content_hash = self._calculate_content_hash(article.content)
        article.near_duplicate_hash = self._simhash(self._article_signature_text(article))

        # 1. Check exact URL
        if self._check_url_duplicate(article.url):
            return {
                'is_duplicate': True,
                'reason': 'Exact URL match',
                'similar_article': None,
                'method': 'url_exact',
                'score': 1.0
            }
        
        # 2. Check content hash
        hash_duplicate = self._check_hash_duplicate(article.content_hash)
        if hash_duplicate:
            return {
                'is_duplicate': True,
                'reason': 'Exact content match (hash)',
                'similar_article': hash_duplicate,
                'method': 'content_hash_exact',
                'score': 1.0
            }

        # 2.5 Check same-source republish với tiêu đề giống hệt, KHÔNG bị giới hạn bởi cửa sổ 72h
        # của bước 3 bên dưới (vd. đăng lại đáp án đề thi vài ngày sau dưới URL khác).
        same_title_duplicate = self._check_same_source_title_duplicate(article)
        if same_title_duplicate:
            return {
                'is_duplicate': True,
                'reason': f"Same source republish: title exact match, content={same_title_duplicate['score']:.2%}",
                'similar_article': same_title_duplicate['candidate'],
                'method': 'same_source_exact_title',
                'score': same_title_duplicate['score']
            }

        # 3. Check near-duplicate by SimHash and title/content similarity
        from difflib import SequenceMatcher

        candidates = self.collection.find(self._candidate_query(article)).sort('crawl_timestamp', -1).limit(80)
        
        for candidate in candidates:
            title_sim = SequenceMatcher(None, 
                                       article.title.lower(), 
                                       candidate.get('title', '').lower()).ratio()
            content_sim = SequenceMatcher(
                None,
                article.content[:1000].lower(),
                candidate.get('content', '')[:1000].lower()
            ).ratio()
            simhash_distance = self._hamming_distance(
                article.near_duplicate_hash,
                self._candidate_simhash(candidate)
            )
            same_source = article.source == candidate.get('source')
            score = max(title_sim, content_sim, 1 - (simhash_distance / 64))

            is_strict_duplicate = (
                (
                    simhash_distance <= (5 if same_source else 4)
                    and (content_sim >= (0.45 if same_source else 0.55) or title_sim >= 0.65)
                )
                or content_sim >= (0.90 if same_source else 0.92)
                or (title_sim >= (0.92 if same_source else 0.88) and content_sim >= 0.70)
            )
            if is_strict_duplicate:
                return {
                    'is_duplicate': True,
                    'reason': f'Near duplicate: title={title_sim:.2%}, content={content_sim:.2%}, simhash_distance={simhash_distance}',
                    'similar_article': candidate,
                    'method': 'simhash_title_content_duplicate',
                    'score': score
                }
            
            is_same_event = (
                (title_sim >= 0.72 and content_sim >= 0.35)
                or (title_sim >= 0.62 and simhash_distance <= 12)
                or content_sim >= similarity_threshold
                or (not same_source and title_sim >= 0.68)
            )
            if is_same_event:
                event_id = self.assign_event_cluster(
                    article,
                    candidate,
                    method='simhash_title_content',
                    score=score
                )
                article.event_id = event_id
                article.event_match_method = 'simhash_title_content'
                article.event_match_score = score
                return {
                    'is_duplicate': False,
                    'reason': f'Same event: title={title_sim:.2%}, content={content_sim:.2%}, simhash_distance={simhash_distance}',
                    'similar_article': candidate,
                    'event_id': event_id,
                    'same_event': True,
                    'method': 'simhash_title_content',
                    'score': score
                }
        
        return {
            'is_duplicate': False,
            'reason': 'Unique content',
            'similar_article': None,
            'same_event': False,
            'method': 'unique',
            'score': 0.0
        }
    
    def _check_url_duplicate(self, url: str) -> bool:
        existing = self.collection.find_one({'url': url})
        return existing is not None

    def _check_same_source_title_duplicate(self, article) -> Optional[Dict]:
        """
        Bắt trường hợp CÙNG 1 nguồn đăng lại gần như nguyên văn bài cũ dưới URL khác, sau khi đã
        ra ngoài cửa sổ 72h của _candidate_query (vd. đăng lại đề thi/đáp án vài ngày sau, tiêu đề
        giữ nguyên). KHÔNG giới hạn thời gian ở đây vì đây là so trùng trong CÙNG 1 nguồn theo
        tiêu đề giống hệt — khác hẳn việc dò "cùng sự kiện" giữa các nguồn khác nhau (cố ý giới
        hạn 72h, xem event_clustering.py) nên không ảnh hưởng logic cụm sự kiện hiện có.
        """
        if not article.title:
            return None

        from difflib import SequenceMatcher

        candidates = self.collection.find({
            'source': article.source,
            'title': article.title,
            'url': {'$ne': article.url},
        }).sort('crawl_timestamp', -1).limit(5)

        for candidate in candidates:
            content_sim = SequenceMatcher(
                None,
                (article.content or '')[:1000].lower(),
                (candidate.get('content') or '')[:1000].lower()
            ).ratio()
            if content_sim >= 0.65:
                return {'candidate': candidate, 'score': content_sim}
        return None

    def _calculate_content_hash(self, content: str) -> str:
        if not content:
            return ""
        
        normalized = content.lower()
        normalized = re.sub(r'[^\w\sÀ-ỹ]', '', normalized)
        normalized = re.sub(r'\s+', ' ', normalized).strip()
        
        return hashlib.md5(normalized.encode('utf-8')).hexdigest()
    
    def _check_hash_duplicate(self, content_hash: str) -> Optional[Dict]:
        if not content_hash:
            return None
        return self.collection.find_one({'content_hash': content_hash})


# ============================================================================
# CATEGORY CLASSIFIER
# ============================================================================

# 10 category chính
NEWS_CATEGORIES = [
    'Thời sự',
    'Kinh tế',
    'Công nghệ',
    'Thể thao',
    'Giải trí',
    'Sức khỏe',
    'Giáo dục',
    'Pháp luật',
    'Du lịch',
    'Quốc tế',
]

CATEGORY_DESCRIPTIONS = {
    'Thời sự': 'tin thời sự trong nước, chính phủ, quốc hội, chính sách, xã hội, giao thông, đô thị và đời sống công cộng tại Việt Nam',
    'Kinh tế': 'tin kinh tế, kinh doanh, tài chính, ngân hàng, chứng khoán, thị trường, doanh nghiệp, bất động sản và giá cả',
    'Công nghệ': 'tin công nghệ, trí tuệ nhân tạo, phần mềm, internet, điện thoại, thiết bị số, startup, khoa học kỹ thuật và chuyển đổi số',
    'Thể thao': 'tin thể thao, bóng đá, cầu thủ, huấn luyện viên, trận đấu, giải đấu, kết quả thi đấu, tennis, golf và olympic',
    'Giải trí': 'tin giải trí, phim ảnh, âm nhạc, ca sĩ, diễn viên, showbiz, thời trang, hoa hậu, nghệ thuật và văn hóa đại chúng',
    'Sức khỏe': 'tin sức khỏe, y tế, bệnh viện, bác sĩ, bệnh, thuốc, điều trị, vaccine, dinh dưỡng và chăm sóc sức khỏe',
    'Giáo dục': 'tin giáo dục, học sinh, sinh viên, trường học, đại học, tuyển sinh, kỳ thi, điểm thi, giáo viên và học bổng',
    'Pháp luật': 'tin pháp luật, công an, tòa án, điều tra, khởi tố, bắt giữ, xét xử, tội phạm, án tù và vi phạm',
    'Du lịch': 'tin du lịch, điểm đến, khách sạn, resort, tour, visa, hàng không, trải nghiệm du lịch và văn hóa địa phương',
    'Quốc tế': 'tin thế giới, quốc tế, ngoại giao, xung đột, chiến tranh, chính trị nước ngoài, Mỹ, Trung Quốc, Nga và các tổ chức quốc tế',
}


class _KeywordClassifier:
    """
    Keyword-based classifier — dùng làm fallback khi mDeBERTa không khả dụng.
    """

    _KEYWORD_MAP = {
        'Thời sự': [
            'chính phủ', 'quốc hội', 'thủ tướng', 'bộ trưởng', 'chính sách',
            'luật', 'nghị định', 'quyết định', 'tỉnh', 'thành phố', 'hội nghị',
            'họp báo', 'ban hành', 'công bố', 'xã hội',
        ],
        'Kinh tế': [
            'kinh doanh', 'đầu tư', 'chứng khoán', 'ngân hàng', 'tài chính',
            'doanh nghiệp', 'thị trường', 'gdp', 'lạm phát', 'tăng trưởng',
            'xuất khẩu', 'nhập khẩu', 'cổ phiếu', 'bất động sản', 'thuế',
            'lợi nhuận', 'doanh thu',
        ],
        'Công nghệ': [
            'công nghệ', 'điện thoại', 'smartphone', 'laptop', 'máy tính',
            'phần mềm', 'ứng dụng', 'internet', 'ai', 'trí tuệ nhân tạo',
            'blockchain', 'bitcoin', 'iphone', 'samsung', 'google', 'startup',
            'game', 'esports', 'chip',
        ],
        'Thể thao': [
            'bóng đá', 'football', 'world cup', 'sea games', 'olympic',
            'tennis', 'cầu lông', 'võ thuật', 'đội tuyển', 'huấn luyện viên',
            'cầu thủ', 'giải đấu', 'trận đấu', 'tỷ số', 'bàn thắng', 'marathon',
        ],
        'Giải trí': [
            'điện ảnh', 'phim', 'ca sĩ', 'nhạc sĩ', 'nghệ sĩ', 'diễn viên',
            'concert', 'liveshow', 'âm nhạc', 'mv', 'album', 'oscar',
            'showbiz', 'thời trang', 'làm đẹp',
        ],
        'Sức khỏe': [
            'sức khỏe', 'bệnh', 'y tế', 'bác sĩ', 'bệnh viện', 'thuốc',
            'chữa trị', 'phòng ngừa', 'tiêm chủng', 'covid', 'virus',
            'dịch bệnh', 'dinh dưỡng', 'yoga', 'fitness', 'ung thư', 'tim mạch',
        ],
        'Giáo dục': [
            'giáo dục', 'học sinh', 'sinh viên', 'trường học', 'đại học',
            'cao đẳng', 'thi', 'điểm thi', 'tuyển sinh', 'thpt', 'giáo viên',
            'học bổng', 'du học',
        ],
        'Pháp luật': [
            'pháp luật', 'tòa án', 'xét xử', 'bị cáo', 'luật sư', 'công an',
            'cảnh sát', 'bắt giữ', 'truy tố', 'án tù', 'vi phạm', 'tội phạm',
            'tham nhũng', 'buôn lậu', 'ma túy',
        ],
        'Du lịch': [
            'du lịch', 'khách sạn', 'resort', 'điểm đến', 'danh lam',
            'thắng cảnh', 'di tích', 'tour', 'visa', 'máy bay', 'đặt phòng',
            'đà nẵng', 'phú quốc', 'hạ long', 'sapa',
        ],
        'Quốc tế': [
            'quốc tế', 'thế giới', 'nước ngoài', 'mỹ', 'trung quốc',
            'nhật bản', 'hàn quốc', 'nga', 'ukraine', 'eu', 'nato', 'lhq',
            'tổng thống', 'ngoại giao', 'chiến tranh', 'xung đột',
        ],
    }

    # Mapping tên category nguồn → category chuẩn
    _SOURCE_MAPPING = {
        'Xã hội': 'Thời sự', 'Chính trị': 'Thời sự', 'Thời sự': 'Thời sự',
        'Kinh doanh': 'Kinh tế', 'Tài chính': 'Kinh tế', 'Bất động sản': 'Kinh tế', 'Kinh tế': 'Kinh tế',
        'Số hóa': 'Công nghệ', 'Game': 'Công nghệ', 'Khoa học': 'Công nghệ', 'Công nghệ': 'Công nghệ',
        'Bóng đá': 'Thể thao', 'Thể thao': 'Thể thao',
        'Văn hóa': 'Giải trí', 'Âm nhạc': 'Giải trí', 'Điện ảnh': 'Giải trí', 'Giải trí': 'Giải trí',
        'Y tế': 'Sức khỏe', 'Đời sống': 'Sức khỏe', 'Sức khỏe': 'Sức khỏe',
        'Đào tạo': 'Giáo dục', 'Giáo dục': 'Giáo dục',
        'An ninh': 'Pháp luật', 'Tư pháp': 'Pháp luật', 'Pháp luật': 'Pháp luật',
        'Ẩm thực': 'Du lịch', 'Du lịch': 'Du lịch',
        'Thế giới': 'Quốc tế', 'Quốc tế': 'Quốc tế',
    }

    def classify(self, article, use_content: bool = True) -> Dict:
        # Ưu tiên source mapping nếu category nguồn đã rõ
        mapped = self._SOURCE_MAPPING.get(article.category)
        if mapped and not use_content:
            return {'category': mapped, 'confidence': 0.75, 'method': 'keyword_mapping'}

        # Phân tích nội dung
        text = f"{article.title} {article.title} {article.summary or ''} {article.content or ''}"
        text = text.lower()
        scores = {cat: sum(text.count(kw) for kw in kws)
                  for cat, kws in self._KEYWORD_MAP.items()}

        best_cat = max(scores, key=scores.get)
        best_score = scores[best_cat]
        total = sum(scores.values())

        if total == 0:
            # Dùng source mapping làm fallback cuối
            return {
                'category': mapped or 'Thời sự',
                'confidence': 0.3,
                'method': 'keyword_fallback_no_match',
            }

        confidence = 0.45 + (best_score / total) * 0.45

        # Nếu score content quá thấp, ưu tiên source mapping
        if mapped and (best_score / total) < 0.35:
            return {'category': mapped, 'confidence': 0.65, 'method': 'keyword_mapping_preferred'}

        return {'category': best_cat, 'confidence': confidence, 'method': 'keyword_content'}


class VietnameseBiEncoderClassifier:
    """Zero-shot phân loại category bằng Vietnamese bi-encoder embedding."""

    def __init__(self, model_name: str, device: str = None):
        if not SENTENCE_TRANSFORMERS_AVAILABLE:
            raise RuntimeError("sentence-transformers is not installed")

        self.model_name = model_name
        self.device = device or self._detect_device()
        logger.info(f"🔄 Loading category bi-encoder: {model_name} on device={self.device}")
        self.model = SentenceTransformer(model_name, device=self.device)
        self.label_texts = [
            self._prepare_text(f"{category}. {CATEGORY_DESCRIPTIONS[category]}")
            for category in NEWS_CATEGORIES
        ]
        self.label_embeddings = self._normalize(
            self.model.encode(
                self.label_texts,
                convert_to_numpy=True,
                normalize_embeddings=True,
                show_progress_bar=False,
            )
        )
        logger.info("✅ Vietnamese bi-encoder category classifier ready")

    def _detect_device(self) -> str:
        try:
            import torch
            if torch.backends.mps.is_available():
                return "mps"
            if torch.cuda.is_available():
                return "cuda"
        except Exception:
            pass
        return "cpu"

    def _prepare_text(self, text: str) -> str:
        text = re.sub(r'\s+', ' ', (text or '').strip().lower())
        if UNDERTHESEA_AVAILABLE:
            try:
                return word_tokenize(text, format="text")
            except Exception:
                return text
        return text

    @staticmethod
    def _normalize(matrix):
        matrix = np.asarray(matrix, dtype=np.float32)
        norms = np.linalg.norm(matrix, axis=-1, keepdims=True)
        return matrix / np.clip(norms, 1e-12, None)

    def _build_input(self, article, use_content: bool = True) -> str:
        parts = [article.title or "", article.summary or ""]
        if use_content:
            parts.append((article.content or "")[:1600])
        return self._prepare_text(" ".join(parts))

    def classify(self, article, use_content: bool = True) -> Dict:
        text = self._build_input(article, use_content)
        if not text:
            return {'category': 'Thời sự', 'confidence': 0.3, 'method': 'bi_encoder_empty_input'}

        embedding = self.model.encode(
            [text],
            convert_to_numpy=True,
            normalize_embeddings=True,
            show_progress_bar=False,
        )[0]
        embedding = self._normalize(embedding)
        scores = np.dot(self.label_embeddings, embedding)
        best_idx = int(np.argmax(scores))
        best_score = float(scores[best_idx])
        confidence = max(0.35, min(0.98, (best_score + 1.0) / 2.0))

        return {
            'category': NEWS_CATEGORIES[best_idx],
            'confidence': confidence,
            'method': f'bi_encoder:{self.model_name}',
            'all_scores': dict(zip(NEWS_CATEGORIES, [float(s) for s in scores])),
        }















class NewsArticle:
    """Class để lưu thông tin một bài báo"""
    def __init__(self):
        self.id = ""
        self.url = ""
        self.source = ""
        self.title = ""
        self.summary = ""
        self.content = ""
        self.raw_summary = ""
        self.raw_content = ""
        self.author = ""
        self.publish_date = ""
        self.published_at = None
        self.category = ""
        self.tags = []
        self.image_url = ""
        self.view_count = 0  # ✅ Đổi từ "" sang 0 (Number thay vì String)
        self.crawl_timestamp = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        self.discovered_at = datetime.now()
        self.crawl_status = "pending"
        self.quality_score = 0
        self.crawl_error = ""
    # NEW FIELDS
        self.content_hash = ""
        self.original_category = ""
        self.classification_confidence = 0.0
        self.classification_method = ""
        self.category_model = ""
        self.ai_summary = ""
        self.summary_model = ""
        self.summary_status = "pending"
        self.summary_generated_at = None
        self.nlp_status = "pending"
        self.processed_at = None
        self.event_id = None
        self.near_duplicate_hash = ""
        self.duplicate_of = None
        self.duplicate_reason = ""
        self.duplicate_score = 0.0
        self.event_match_method = ""
        self.event_match_score = 0.0

    def calculate_quality_score(self) -> int:
        """Score 0-100 để theo dõi chất lượng crawl và làm metric trong đồ án."""
        score = 0

        if self.title and len(self.title.strip()) >= 20:
            score += 20
        if self.summary and len(self.summary.strip()) >= 50:
            score += 15
        if self.content and len(self.content.strip()) >= 500:
            score += 30
        elif self.content and len(self.content.strip()) >= 200:
            score += 15
        if self.publish_date or self.published_at:
            score += 10
        if self.category:
            score += 10
        if self.image_url:
            score += 5
        if self.author:
            score += 5
        if self.tags:
            score += 5

        self.quality_score = min(score, 100)
        success_min = env_float("CRAWL_SUCCESS_MIN_SCORE", 70)
        partial_min = env_float("CRAWL_PARTIAL_MIN_SCORE", 40)
        if self.quality_score >= success_min:
            self.crawl_status = "success"
        elif self.quality_score >= partial_min:
            self.crawl_status = "partial"
        else:
            self.crawl_status = "failed"

        return self.quality_score

    def to_dict(self) -> Dict:
        """Chuyển đổi object thành dictionary cho MongoDB"""
        doc = {
            "_id": self.id,  # MongoDB sẽ sử dụng field này làm primary key
            "url": self.url,
            "source": self.source,
            "title": self.title,
            "summary": self.summary,
            "content": self.content,
            "raw_summary": self.raw_summary,
            "raw_content": self.raw_content,
            "author": self.author,
            "publish_date": self.publish_date,
            "category": self.category,
            "tags": self.tags,
            "image_url": self.image_url,
            "view_count": self.view_count,
            "crawl_timestamp": self.crawl_timestamp,
            "crawl_status": self.crawl_status,
            "quality_score": self.quality_score,
            "discovered_at": self.discovered_at,
            "published_at": self.published_at,
            "crawl_error": self.crawl_error,
            # NEW FIELDS
            "content_hash": self.content_hash,
            "original_category": self.original_category,
            "classification_confidence": self.classification_confidence,
            "classification_method": self.classification_method,
            "category_model": self.category_model,
            "ai_summary": self.ai_summary,
            "summary_model": self.summary_model,
            "summary_status": self.summary_status,
            "summary_generated_at": self.summary_generated_at,
            "nlp_status": self.nlp_status,
            "processed_at": self.processed_at,
            "event_id": self.event_id,
            "near_duplicate_hash": self.near_duplicate_hash,
            "content_simhash": self.near_duplicate_hash,
            "duplicate_of": self.duplicate_of,
            "duplicate_reason": self.duplicate_reason,
            "duplicate_score": self.duplicate_score,
            "event_match_method": self.event_match_method,
            "event_match_score": self.event_match_score
        }

        return {key: value for key, value in doc.items() if value is not None}

class MongoDBHandler:
    """Class xử lý kết nối và thao tác với MongoDB"""
    
    def __init__(self, connection_string: str, database_name: str = "news_database"):
        self.connection_string = connection_string
        self.database_name = database_name
        self.client = None
        self.db = None
        self.collection = None
        self.queue_collection = None
        self.event_collection = None
        self.connect()
    
    def connect(self):
        """Kết nối đến MongoDB"""
        try:
            self.client = MongoClient(self.connection_string)
            # Test connection
            self.client.admin.command('ping')
            self.db = self.client[self.database_name]
            self.collection = self.db['news_articles']
            self.queue_collection = self.db['crawl_queue']
            self.event_collection = self.db['event_clusters']
            
            # Tạo index cho URL để tránh duplicate
            self.collection.create_index("url", unique=True)
            self.collection.create_index("source")
            self.collection.create_index("category")
            self.collection.create_index("crawl_timestamp")

            self.collection.create_index("content_hash")  # NEW
            self.collection.create_index("near_duplicate_hash")
            self.collection.create_index("content_simhash")
            self.collection.create_index("event_id")
            self.collection.create_index("crawl_status")
            self.collection.create_index("quality_score")
            self.collection.create_index("nlp_status")

            self.queue_collection.create_index("url", unique=True)
            self.queue_collection.create_index([("status", 1), ("first_seen_at", 1)])
            self.queue_collection.create_index([("source", 1), ("category_hint", 1), ("status", 1)])
            
            logger.info(f"✅ Connected to MongoDB database: {self.database_name}")
            
        except ConnectionFailure as e:
            logger.error(f"❌ Failed to connect to MongoDB: {e}")
            raise
        except Exception as e:
            logger.error(f"❌ Error setting up MongoDB: {e}")
            raise
    
    def save_article(self, article: NewsArticle) -> bool:
        """Lưu một bài báo vào MongoDB"""
        try:
            article_dict = article.to_dict()
            self.collection.insert_one(article_dict)
            logger.debug(f"✅ Saved article: {article.title[:50]}...")
            return True
        except DuplicateKeyError:
            logger.debug(f"⚠️ Article already exists: {article.url}")
            self.update_existing_article_assets(article)
            return False
        except Exception as e:
            logger.error(f"❌ Error saving article: {e}")
            return False

    def update_existing_article_assets(self, article: NewsArticle) -> int:
        """Bổ sung metadata thiếu cho bài đã có, đặc biệt ảnh crawl lại từ nguồn."""
        if not article or not article.url:
            return 0

        set_fields = {}
        if article.image_url:
            set_fields["image_url"] = article.image_url
        if article.raw_summary:
            set_fields["raw_summary"] = article.raw_summary
        if article.summary:
            set_fields["summary"] = article.summary
        if article.published_at:
            set_fields["published_at"] = article.published_at
        if article.publish_date:
            set_fields["publish_date"] = article.publish_date

        if not set_fields:
            return 0

        try:
            result = self.collection.update_one(
                {
                    "url": article.url,
                    "$or": [
                        {"image_url": {"$exists": False}},
                        {"image_url": ""},
                        {"image_url": None},
                    ],
                },
                {"$set": set_fields}
            )
            if result.modified_count:
                logger.info(f"  ✓ Updated missing assets for existing article: {article.url}")
            return result.modified_count
        except Exception as e:
            logger.warning(f"  ⚠ Could not update existing article assets: {e}")
            return 0

    def enqueue_discovered_urls(
        self,
        urls: List[str],
        source: str,
        category_hint: str = "",
        discovered_from: str = "category"
    ) -> Dict[str, int]:
        """Ghi URL phát hiện được vào crawl_queue để đo coverage và retry sau này."""
        if not urls or self.queue_collection is None:
            return {"queued": 0, "existing": 0, "errors": 0}

        now = datetime.now()
        operations = [
            UpdateOne(
                {"url": url},
                {
                    "$setOnInsert": {
                        "url": url,
                        "source": source,
                        "category_hint": category_hint,
                        "discovered_from": discovered_from,
                        "status": "pending",
                        "retry_count": 0,
                        "first_seen_at": now,
                        "createdAt": now,
                    },
                    "$set": {
                        "updatedAt": now,
                    }
                },
                upsert=True
            )
            for url in urls
        ]

        try:
            result = self.queue_collection.bulk_write(operations, ordered=False)
            queued = result.upserted_count
            existing = len(urls) - queued
            logger.info(f"📥 Queue {source}/{category_hint}: {queued} new, {existing} existing")
            return {"queued": queued, "existing": existing, "errors": 0}
        except Exception as e:
            logger.error(f"❌ Error enqueueing URLs: {e}")
            return {"queued": 0, "existing": 0, "errors": len(urls)}

    def mark_queue_item(self, url: str, status: str, article_id: str = None, error: str = None) -> None:
        if not url or self.queue_collection is None:
            return

        now = datetime.now()
        update = {
            "$set": {
                "status": status,
                "last_attempt_at": now,
                "updatedAt": now,
            }
        }

        if status in {"success", "partial", "duplicate"}:
            update["$set"]["completed_at"] = now
        if article_id:
            update["$set"]["article_id"] = article_id
        if error:
            update["$set"]["last_error"] = error[:1000]
            update["$inc"] = {"retry_count": 1}

        try:
            self.queue_collection.update_one({"url": url}, update, upsert=False)
        except Exception as e:
            logger.debug(f"Failed to update queue item for {url}: {e}")
    
    def save_articles_batch(self, articles: List[NewsArticle]) -> Dict[str, int]:
        """Lưu nhiều bài báo cùng lúc (batch insert)"""
        if not articles:
            return {"saved": 0, "duplicates": 0, "errors": 0}
        
        articles_dict = [article.to_dict() for article in articles]
        saved_count = 0
        duplicate_count = 0
        error_count = 0
        
        try:
            # Thử insert từng batch nhỏ để xử lý duplicate tốt hơn
            batch_size = 50
            for i in range(0, len(articles_dict), batch_size):
                batch = articles_dict[i:i + batch_size]
                try:
                    result = self.collection.insert_many(batch, ordered=False)
                    saved_count += len(result.inserted_ids)
                    logger.info(f"✅ Batch {i//batch_size + 1}: Saved {len(result.inserted_ids)} articles")
                except BulkWriteError as bwe:
                    # Xử lý các lỗi trong batch
                    saved_count += bwe.details['nInserted']
                    for error in bwe.details['writeErrors']:
                        if error['code'] == 11000:  # Duplicate key error
                            duplicate_count += 1
                        else:
                            error_count += 1
                            logger.warning(f"Write error: {error}")
                    
                    logger.info(f"⚠️ Batch {i//batch_size + 1}: {bwe.details['nInserted']} saved, some duplicates/errors")
                
        except Exception as e:
            logger.error(f"❌ Error in batch save: {e}")
            error_count += len(articles_dict)
        
        logger.info(f"📊 Batch save summary - Saved: {saved_count}, Duplicates: {duplicate_count}, Errors: {error_count}")
        return {"saved": saved_count, "duplicates": duplicate_count, "errors": error_count}
    
    def get_articles_count(self, source: str = None, category: str = None) -> int:
        """Đếm số bài báo trong database"""
        query = {}
        if source:
            query["source"] = source
        if category:
            query["category"] = category
        
        return self.collection.count_documents(query)
    
    def get_latest_articles(self, limit: int = 10, source: str = None) -> List[Dict]:
        """Lấy các bài báo mới nhất"""
        query = {}
        if source:
            query["source"] = source
        
        cursor = self.collection.find(query).sort("crawl_timestamp", -1).limit(limit)
        return list(cursor)
    
    def get_articles_by_category(self, category: str, limit: int = 50) -> List[Dict]:
        """Lấy bài báo theo chuyên mục"""
        cursor = self.collection.find({"category": category}).limit(limit)
        return list(cursor)
    
    def search_articles(self, keyword: str, limit: int = 20) -> List[Dict]:
        """Tìm kiếm bài báo theo từ khóa"""
        query = {
            "$or": [
                {"title": {"$regex": keyword, "$options": "i"}},
                {"summary": {"$regex": keyword, "$options": "i"}},
                {"content": {"$regex": keyword, "$options": "i"}}
            ]
        }
        cursor = self.collection.find(query).limit(limit)
        return list(cursor)
    
    def get_statistics(self) -> Dict:
        """Lấy thống kê tổng quan"""
        pipeline = [
            {"$group": {
                "_id": "$source",
                "count": {"$sum": 1},
                "categories": {"$addToSet": "$category"}
            }}
        ]
        
        source_stats = list(self.collection.aggregate(pipeline))
        
        # Thống kê theo category
        category_pipeline = [
            {"$group": {
                "_id": {"source": "$source", "category": "$category"},
                "count": {"$sum": 1}
            }}
        ]
        
        category_stats = list(self.collection.aggregate(category_pipeline))
        
        total_articles = self.collection.count_documents({})
        
        return {
            "total_articles": total_articles,
            "by_source": source_stats,
            "by_category": category_stats
        }
    
    def cleanup_old_articles(self, days: int = 30) -> int:
        """Xóa các bài báo cũ hơn số ngày specified"""
        from datetime import timedelta
        cutoff_date = (datetime.now() - timedelta(days=days)).strftime('%Y-%m-%d %H:%M:%S')
        
        result = self.collection.delete_many({
            "crawl_timestamp": {"$lt": cutoff_date}
        })
        
        deleted_count = result.deleted_count
        logger.info(f"🧹 Cleaned up {deleted_count} articles older than {days} days")
        return deleted_count
    
    def close_connection(self):
        """Đóng kết nối MongoDB"""
        if self.client:
            self.client.close()
            logger.info("🔒 MongoDB connection closed")

class NewsScraper:
    """Base class cho các scraper"""
    def __init__(self):
        self.session = requests.Session()
        self.session.headers.update({
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        })
        # Rate limiter: Tối đa 10 requests trong 1 giây
        self.rate_limiter = RateLimiter(max_calls=10, period=1.0)

    def _normalize_url(self, url: str) -> str:
        """Normalize article URLs so duplicate tracking is stable."""
        if not url:
            return ""

        parsed = urlparse(url.strip())
        # Strip query/fragment because news sites often add tracking params.
        return parsed._replace(query="", fragment="").geturl()

    def _add_unique_url(self, ordered_urls: List[str], seen_urls: set, url: str) -> bool:
        normalized = self._normalize_url(url)
        if not normalized or normalized in seen_urls:
            return False

        if self.is_valid_article_url(normalized):
            seen_urls.add(normalized)
            ordered_urls.append(normalized)
            return True

        return False

    def _extract_links_from_rss(self, feed_url: str, limit: int = 100) -> List[str]:
        """
        Extract article links from RSS/Atom feeds.
        RSS is usually the most reliable source for newly published articles,
        so feed URLs should be crawled before category HTML pages.
        """
        try:
            self.rate_limiter.wait_if_needed()
            response = self.session.get(feed_url, timeout=15)
            response.raise_for_status()
        except Exception as e:
            logger.debug(f"RSS fetch failed for {feed_url}: {e}")
            return []

        ordered_urls = []
        seen_urls = set()

        try:
            root = ET.fromstring(response.content)

            # RSS 2.0: <item><link>...</link></item>
            for item in root.findall(".//item"):
                link = item.findtext("link")
                if link:
                    self._add_unique_url(ordered_urls, seen_urls, link)
                    if len(ordered_urls) >= limit:
                        return ordered_urls

            # Atom: <entry><link href="..."/></entry>
            for entry in root.findall(".//{*}entry"):
                for link_elem in entry.findall("{*}link"):
                    href = link_elem.get("href")
                    if href and self._add_unique_url(ordered_urls, seen_urls, href):
                        if len(ordered_urls) >= limit:
                            return ordered_urls

        except ET.ParseError as e:
            logger.debug(f"RSS parse failed for {feed_url}: {e}")

        return ordered_urls

    def _merge_urls(self, ordered_urls: List[str], seen_urls: set, urls: List[str], limit: int = None) -> None:
        for url in urls:
            self._add_unique_url(ordered_urls, seen_urls, url)
            if limit and len(ordered_urls) >= limit:
                break
    
    def get_page(self, url: str) -> Optional[BeautifulSoup]:
        """Lấy nội dung trang web với retry và rate limiting"""
        max_retries = 3
        for attempt in range(max_retries):
            try:
                # Sử dụng rate limiter thay vì random sleep
                self.rate_limiter.wait_if_needed()

                response = self.session.get(url, timeout=15)
                response.raise_for_status()
                return BeautifulSoup(response.content, 'html.parser')
            except requests.exceptions.Timeout:
                logger.warning(f"Timeout on attempt {attempt + 1}/{max_retries} for {url}")
                if attempt < max_retries - 1:
                    time.sleep(random.uniform(2, 5))
            except requests.exceptions.HTTPError as e:
                if e.response.status_code == 429:  # Too Many Requests
                    logger.warning(f"Rate limited (429), backing off...")
                    time.sleep(random.uniform(10, 20))
                else:
                    logger.warning(f"HTTP error {e.response.status_code} for {url}")
                if attempt >= max_retries - 1:
                    logger.error(f"Failed to fetch {url} after {max_retries} attempts")
            except Exception as e:
                logger.warning(f"Attempt {attempt + 1}/{max_retries} failed for {url}: {e}")
                if attempt < max_retries - 1:
                    time.sleep(random.uniform(2, 5))
                else:
                    logger.error(f"Failed to fetch {url} after {max_retries} attempts")
        return None
    
    def clean_text(self, text: str) -> str:
        """Làm sạch văn bản"""
        if not text:
            return ""
        # Loại bỏ khoảng trắng thừa
        text = re.sub(r'\s+', ' ', text.strip())
        # Loại bỏ các ký tự đặc biệt
        text = re.sub(r'[\r\n\t]', ' ', text)
        return text

    def get_meta_content(self, soup: BeautifulSoup, names: List[str]) -> str:
        """Lấy content từ meta name/property theo danh sách ưu tiên."""
        for name in names:
            meta = (
                soup.find('meta', {'property': name}) or
                soup.find('meta', {'name': name}) or
                soup.find('meta', {'itemprop': name})
            )
            if meta and meta.get('content'):
                return self.clean_text(meta.get('content'))
        return ""

    def parse_datetime(self, value: str):
        """Parse datetime phổ biến từ meta/RSS. Fallback None nếu không chắc."""
        if not value:
            return None

        text = self.clean_text(value)
        vi_date_match = re.search(r'(\d{1,2})/(\d{1,2})/(\d{4})\D+(\d{1,2}):(\d{2})', text)
        if vi_date_match:
            day, month, year, hour, minute = map(int, vi_date_match.groups())
            try:
                # Toàn bộ nguồn crawl đều là báo tiếng Việt, giờ hiển thị luôn là giờ VN (UTC+7).
                # Trước đây trả về datetime "naive" (không gắn múi giờ) mang đúng giờ địa phương,
                # rồi bị Mongo lưu thẳng như thể đã là UTC (không trừ 7 tiếng) — sai lệch ~7h so
                # với thời điểm đăng thật. Gắn tzinfo để driver tự quy đổi đúng sang UTC, khớp
                # hành vi nhánh ISO-with-offset (fromisoformat) bên dưới đang làm đúng.
                return datetime(year, month, day, hour, minute, tzinfo=timezone(timedelta(hours=7)))
            except Exception:
                pass

        candidates = [
            text,
            text.replace(' ', 'T'),
            text.replace(' GMT+7', '+07:00').replace(' GMT+07:00', '+07:00'),
        ]

        for candidate in candidates:
            try:
                return datetime.fromisoformat(candidate.replace('Z', '+00:00'))
            except Exception:
                pass

        try:
            return parsedate_to_datetime(text)
        except Exception:
            return None

    def set_article_time_from_meta(self, article: NewsArticle, soup: BeautifulSoup) -> None:
        """Ưu tiên ngày đăng thật từ meta chuẩn thay vì crawl_timestamp."""
        time_value = self.get_meta_content(soup, [
            'article:published_time',
            'article:modified_time',
            'datePublished',
            'dateModified',
            'pubdate',
            'publishdate',
            'timestamp',
        ])

        if not time_value:
            time_elem = soup.select_one('time[datetime], [datetime]')
            if time_elem:
                time_value = time_elem.get('datetime') or time_elem.get_text()

        if time_value:
            article.publish_date = article.publish_date or self.clean_text(time_value)
            parsed = self.parse_datetime(time_value)
            if parsed:
                article.published_at = parsed

    def extract_image_url(self, soup: BeautifulSoup, base_url: str, content_elem=None) -> str:
        """Lấy ảnh đại diện thật, tránh logo/icon/base64/lazy placeholder."""
        def pick_from_srcset(value: str) -> str:
            if not value:
                return ""
            # srcset có thể là: "url 1x, url2 2x" hoặc "url 320w, url2 640w".
            # Ưu tiên candidate cuối vì thường là ảnh lớn hơn.
            candidates = [part.strip() for part in value.split(",") if part.strip()]
            chosen = candidates[-1] if candidates else value.strip()
            return chosen.split(" ")[0].strip()

        def is_valid_image(value: str) -> bool:
            if not value:
                return False
            lower = value.lower()
            if lower.startswith("data:"):
                return False
            excluded = ["logo", "icon", "avatar", "placeholder", ".svg", "google-news", "1x1"]
            return not any(item in lower for item in excluded)

        def image_from_json_ld(data) -> str:
            if isinstance(data, list):
                for item in data:
                    found = image_from_json_ld(item)
                    if found:
                        return found
                return ""
            if not isinstance(data, dict):
                return ""

            image = data.get("image") or data.get("thumbnailUrl") or data.get("url")
            if isinstance(image, str) and is_valid_image(image):
                return image
            if isinstance(image, list):
                for item in image:
                    if isinstance(item, str) and is_valid_image(item):
                        return item
                    if isinstance(item, dict):
                        found = image_from_json_ld(item)
                        if found:
                            return found
            if isinstance(image, dict):
                found = image.get("url") or image.get("contentUrl")
                if is_valid_image(found):
                    return found

            for key in ("@graph", "mainEntity", "mainEntityOfPage"):
                found = image_from_json_ld(data.get(key))
                if found:
                    return found
            return ""

        image_url = self.get_meta_content(soup, [
            "og:image",
            "og:image:url",
            "og:image:secure_url",
            "twitter:image",
            "twitter:image:src",
            "image",
            "thumbnail",
            "thumbnailUrl",
        ])
        if is_valid_image(image_url):
            return urljoin(base_url, image_url)

        for script in soup.find_all("script", type="application/ld+json"):
            try:
                data = json.loads(script.string or "{}")
                image_url = image_from_json_ld(data)
                if is_valid_image(image_url):
                    return urljoin(base_url, image_url)
            except Exception:
                continue

        selectors = []
        if content_elem:
            selectors.extend([
                "figure img",
                "picture source",
                "picture img",
                "img",
            ])

        for selector in selectors:
            for elem in content_elem.select(selector):
                image_url = (
                    elem.get("data-original") or
                    elem.get("data-original-src") or
                    elem.get("data-thumb") or
                    elem.get("data-thumbnail") or
                    elem.get("data-lazy-src") or
                    elem.get("data-src") or
                    elem.get("data-zoom-src") or
                    pick_from_srcset(elem.get("data-srcset")) or
                    pick_from_srcset(elem.get("srcset")) or
                    elem.get("src") or
                    ""
                )
                if is_valid_image(image_url):
                    return urljoin(base_url, image_url)

        for elem in soup.select("figure img, picture source, picture img, img"):
            image_url = (
                elem.get("data-original") or
                elem.get("data-original-src") or
                elem.get("data-thumb") or
                elem.get("data-thumbnail") or
                elem.get("data-lazy-src") or
                elem.get("data-src") or
                elem.get("data-zoom-src") or
                pick_from_srcset(elem.get("data-srcset")) or
                pick_from_srcset(elem.get("srcset")) or
                elem.get("src") or
                ""
            )
            if is_valid_image(image_url):
                return urljoin(base_url, image_url)

        return ""
    
    def generate_id(self, url: str) -> str:
        """Tạo ID duy nhất cho bài báo"""
        return hashlib.md5(url.encode()).hexdigest()

class DantriScraper(NewsScraper):
    """Scraper cho báo Dân Trí - """
    
    def __init__(self):
        super().__init__()
        self.base_url = "https://dantri.com.vn"
        self.categories = {
            "xa-hoi": "Xã hội",
            "the-gioi": "Thế giới", 
            "kinh-doanh": "Kinh doanh",
            "the-thao": "Thể thao",
            "giai-tri": "Giải trí",
            "suc-khoe": "Sức khỏe",
            "giao-duc": "Giáo dục",
            "du-lich": "Du lịch",
            "oto-xe-may": "Ô tô xe máy",
            "nha-dat": "Nhà đất",
            "phap-luat": "Pháp luật",
            "an-ninh": "An ninh",
            "lao-dong-viec-lam": "Lao động - Việc làm",
            "van-hoa": "Văn hóa",
            "tam-su": "Tâm sự",
            "o-to-xe-may": "Ô tô xe máy"
        }
    
    def get_category_articles(self, category: str, limit: int = 50) -> List[str]:
        """Lấy nhiều bài báo từ một chuyên mục - Cải tiến toàn diện"""
        urls = []
        seen_urls = set()

        rss_candidates = [
            f"{self.base_url}/rss/{category}.rss",
            f"{self.base_url}/{category}.rss",
        ]

        for rss_url in rss_candidates:
            logger.info(f"Fetching Dantri RSS: {rss_url}")
            self._merge_urls(
                urls,
                seen_urls,
                self._extract_links_from_rss(rss_url, limit=limit * 2),
                limit=limit * 3
            )
        
        # Lấy từ trang chính của chuyên mục
        category_url = f"{self.base_url}/{category}.htm"
        logger.info(f"Fetching from main category page: {category_url}")
        self._merge_urls(urls, seen_urls, self._extract_links_from_page(category_url), limit=limit * 3)
        
        # Lấy từ các trang phân trang (trang 2, 3, 4...)
        max_pages = max(5, min(12, (limit // 10) + 5))
        for page in range(2, max_pages + 1):
            paginated_url = f"{self.base_url}/{category}/trang-{page}.htm"
            logger.info(f"Fetching from paginated page: {paginated_url}")
            page_links = self._extract_links_from_page(paginated_url)
            self._merge_urls(urls, seen_urls, page_links, limit=limit * 3)
            
            # Nếu trang không có link nào thì dừng
            if not page_links:
                break

            if len(urls) >= limit * 3:
                break
            
            time.sleep(0.5)  # Delay giữa các trang
        
        # Thử các URL pattern khác cho chuyên mục
        alternative_patterns = [
            f"{self.base_url}/{category}/",
            f"{self.base_url}/{category}/moi-nhat.htm",
            f"{self.base_url}/{category}/noi-bat.htm"
        ]
        
        for alt_url in alternative_patterns:
            logger.info(f"Trying alternative URL: {alt_url}")
            alt_links = self._extract_links_from_page(alt_url)
            self._merge_urls(urls, seen_urls, alt_links, limit=limit * 3)

        if len(urls) < limit:
            latest_rss_url = f"{self.base_url}/rss.htm"
            logger.info(f"Fetching Dantri fallback RSS: {latest_rss_url}")
            self._merge_urls(
                urls,
                seen_urls,
                self._extract_links_from_rss(latest_rss_url, limit=limit),
                limit=limit * 3
            )
        
        logger.info(f"Total unique URLs found for {category}: {len(urls)}")
        return urls[:limit]
    
    def _extract_links_from_page(self, url: str) -> List[str]:
        """Trích xuất tất cả link bài báo từ một trang"""
        soup = self.get_page(url)
        if not soup:
            return []
        
        found_links = []
        seen_links = set()
        
        # Nhiều selector khác nhau để tìm link bài báo
        selectors = [
            # Selector cho tiêu đề bài báo
            'h1 a[href*=".htm"]',
            'h2 a[href*=".htm"]', 
            'h3 a[href*=".htm"]',
            'h4 a[href*=".htm"]',
            
            # Selector cho các class phổ biến
            '.article-title a',
            '.news-item-title a',
            '.dt-news__title a',
            '.item-news h3 a',
            '.news-item h3 a',
            '.article-item h3 a',
            '.story h3 a',
            '.news-title a',
            
            # Selector cho layout mới của Dantri
            '[data-role="article-title"] a',
            '.dt-list-news .dt-news__title a',
            '.dt-news-timeline .dt-news__title a',
            '.dt-news-featured .dt-news__title a',
            
            # Selector chung cho tất cả link có .htm
            'a[href*=".htm"]'
        ]
        
        # Thử từng selector
        for selector in selectors:
            try:
                links = soup.select(selector)
                for link in links:
                    href = link.get('href', '').strip()
                    title = link.get_text().strip()
                    
                    if href and title and len(title) > 15:  # Tiêu đề phải đủ dài
                        if href.startswith('/'):
                            full_url = urljoin(self.base_url, href)
                        elif href.startswith('http') and 'dantri.com.vn' in href:
                            full_url = href
                        else:
                            continue
                        
                        self._add_unique_url(found_links, seen_links, full_url)
                    
            except Exception as e:
                logger.warning(f"Error with selector {selector}: {e}")
                continue
        
        # Nếu vẫn ít link, thử tìm tất cả link trong trang
        if len(found_links) < 10:
            logger.info("Using fallback method to find more links...")
            all_links = soup.find_all('a', href=True)
            
            for link in all_links:
                href = link.get('href', '').strip()
                title = link.get_text().strip()
                
                # Kiểm tra kỹ hơn
                if (href and title and 
                    len(title) > 20 and len(title) < 200 and  # Tiêu đề hợp lý
                    not title.lower().startswith(('xem thêm', 'đọc tiếp', 'chi tiết', 'video', 'ảnh')) and
                    self.is_valid_article_url(href)):
                    
                    if href.startswith('/'):
                        full_url = urljoin(self.base_url, href)
                    elif href.startswith('http') and 'dantri.com.vn' in href:
                        full_url = href
                    else:
                        continue
                    
                    self._add_unique_url(found_links, seen_links, full_url)
        
        return found_links
    
    def is_valid_article_url(self, url: str) -> bool:
        """Kiểm tra URL có phải là bài báo hợp lệ không - Nâng cấp"""
        if not url or not isinstance(url, str):
            return False
        
        # URL phải có .htm
        if '.htm' not in url.lower():
            return False
        
        # Loại trừ các URL không phải bài báo
        excluded_patterns = [
            '/tag/', '/tim-kiem/', '/page/', '/ajax/', '/api/',
            'javascript:', 'mailto:', '#', '/rss', '/amp',
            '/search', '/category', '/archive', '/sitemap',
            '/video-', '/photo-', '/infographic-', '/live-',
            '/tags/', '/author/', '/topic/', '/event/',
            'facebook.com', 'twitter.com', 'youtube.com'
        ]
        
        url_lower = url.lower()
        if any(pattern in url_lower for pattern in excluded_patterns):
            return False
        
        # URL hợp lệ phải có cấu trúc phù hợp
        if not re.match(r'^https?://[^/]+/[^/]+/.*\.htm', url):
            return False
        
        # Kiểm tra độ dài URL hợp lý
        if len(url) < 30 or len(url) > 200:
            return False
        
        return True
    
    def scrape_article(self, url: str) -> Optional[NewsArticle]:
        """Scrape một bài báo cụ thể - Phiên bản mạnh mẽ nhất"""
        logger.info(f"Scraping Dantri article: {url}")
        soup = self.get_page(url)
        if not soup:
            return None
        
        article = NewsArticle()
        article.url = url
        article.source = "dantri"
        article.id = self.generate_id(url)
        
        try:
            # Tiêu đề - Mở rộng nhiều selector hơn
            title_selectors = [
                'h1.title-page',
                'h1.dt-details__title', 
                'h1.article-title',
                'h1.post-title',
                '.dt-news__title h1',
                '.article-header h1',
                '.post-header h1',
                'h1[data-role="article-title"]',
                '.entry-title h1',
                '.content-title h1',
                'h1',  # Fallback cuối cùng
            ]
            
            for selector in title_selectors:
                title_elem = soup.select_one(selector)
                if title_elem and title_elem.get_text().strip():
                    article.title = self.clean_text(title_elem.get_text())
                    break
            
            # Mô tả ngắn (sapo)
            sapo_selectors = [
                'h2.singular-sapo',
                '.dt-details__sapo',
                '.article-sapo',
                '.post-sapo',
                '.sapo',
                '.lead',
                '.summary', 
                '.description',
                '.excerpt',
                '[class*="sapo"]',
                '[class*="lead"]',
                'p.lead'
            ]
            
            for selector in sapo_selectors:
                sapo_elem = soup.select_one(selector)
                if sapo_elem and sapo_elem.get_text().strip():
                    article.summary = self.clean_text(sapo_elem.get_text())
                    break
            
            # Nội dung chính - Cải tiến mạnh mẽ
            content_selectors = [
                'div.singular-content',
                '.dt-details__content',
                '.article-content',
                '.post-content',
                '.content',
                '.entry-content',
                '.article-body',
                '.post-body',
                '[class*="content"]',
                '.detail-content',
                '[data-role="article-content"]'
            ]
            
            content_text = ""
            for selector in content_selectors:
                content_elem = soup.select_one(selector)
                if content_elem:
                    # Loại bỏ các thẻ không cần thiết
                    for unwanted in content_elem(["script", "style", "iframe", "noscript"]):
                        unwanted.decompose()
                    
                    # Loại bỏ các div quảng cáo
                    for ad in content_elem.select('[class*="ads"], [class*="advertisement"], [id*="ads"]'):
                        ad.decompose()
                    
                    # Ưu tiên lấy nội dung từ các thẻ p
                    paragraphs = content_elem.find_all('p')
                    if paragraphs and len(paragraphs) > 1:
                        content_text = ' '.join([
                            p.get_text().strip() 
                            for p in paragraphs 
                            if p.get_text().strip() and len(p.get_text().strip()) > 20
                        ])
                    else:
                        # Fallback: lấy toàn bộ text
                        content_text = content_elem.get_text()
                    
                    if content_text.strip() and len(content_text.strip()) > 100:
                        article.content = self.clean_text(content_text)
                        break
            
            # Nếu không có nội dung, thử lấy từ các thẻ p trực tiếp
            if not article.content:
                main_ps = soup.select('body p')
                if len(main_ps) > 5:  # Có đủ đoạn văn
                    content_text = ' '.join([
                        p.get_text().strip() 
                        for p in main_ps 
                        if p.get_text().strip() and len(p.get_text().strip()) > 30
                    ])
                    if len(content_text) > 200:
                        article.content = self.clean_text(content_text)
            
            # Tác giả — Dantri dùng a[rel="author"] với img[alt] chứa tên
            author_links = soup.select('a[rel="author"]')
            if author_links:
                names = []
                for a in author_links:
                    img = a.find('img')
                    name = (img.get('alt') if img else None) or a.get_text().strip()
                    if name and len(name) < 80:
                        names.append(name)
                if names:
                    article.author = ' và '.join(dict.fromkeys(names))

            # Thời gian đăng — ưu tiên JSON-LD datePublished
            if not article.publish_date:
                for script in soup.find_all('script', type='application/ld+json'):
                    try:
                        import json as _json
                        data = _json.loads(script.string or '{}')
                        if isinstance(data, list):
                            data = data[0]
                        date_val = data.get('datePublished') or data.get('dateModified', '')
                        if date_val:
                            article.publish_date = date_val
                            try:
                                from datetime import timezone
                                article.published_at = datetime.fromisoformat(date_val)
                            except Exception:
                                pass
                            break
                    except Exception:
                        pass

            if not article.publish_date:
                for selector in ['time[datetime]', 'time', '[class*="date"]', '[class*="time"]']:
                    time_elem = soup.select_one(selector)
                    if time_elem:
                        time_text = time_elem.get('datetime') or time_elem.get_text().strip()
                        if time_text and len(time_text) > 4:
                            article.publish_date = self.clean_text(time_text)
                            break
            
            # Hình ảnh - SỬA LỖI: Tránh lấy logo, ưu tiên ảnh trong nội dung bài viết
            # 1. Ưu tiên lấy ảnh trong class "image align-center" (ảnh chính của bài)
            img_elem = soup.select_one('.image.align-center img, .image.aligncenter img')
            if not img_elem:
                # 2. Tìm ảnh trong nội dung bài (không phải header/footer)
                content_section = soup.select_one('div.singular-content, .dt-details__content, .article-content')
                if content_section:
                    # Lấy ảnh đầu tiên trong nội dung, thường xen giữa các thẻ <p>
                    img_elem = content_section.select_one('img')
            
            if not img_elem:
                # 3. Fallback: thử các selector khác (nhưng loại trừ header)
                img_selectors = [
                    '.dt-details__image img',
                    '.article-image img',
                    '.singular-image img',
                    'figure img',
                    '.post-image img',
                    '.featured-image img',
                    '.main-image img'
                ]
                
                for selector in img_selectors:
                    img_elem = soup.select_one(selector)
                    if img_elem:
                        # Kiểm tra không phải ảnh trong header
                        parent_classes = []
                        parent = img_elem.parent
                        for _ in range(5):  # Check 5 cấp cha
                            if parent and parent.get('class'):
                                parent_classes.extend(parent.get('class'))
                            if parent:
                                parent = parent.parent
                            else:
                                break
                        
                        # Loại trừ ảnh trong header, nav, footer
                        if not any(cls in str(parent_classes).lower() for cls in ['header', 'nav', 'menu', 'footer', 'logo']):
                            break
                        else:
                            img_elem = None
            
            # Xử lý URL ảnh
            if img_elem:
                img_url = (img_elem.get('data-src') or 
                         img_elem.get('src') or 
                         img_elem.get('data-lazy-src') or 
                         img_elem.get('data-original') or '')
                
                if img_url and not img_url.startswith('data:'):
                    # Loại trừ các ảnh logo/icon nhỏ
                    if not any(exclude in img_url.lower() for exclude in ['logo', 'icon', 'avatar', 'placeholder']):
                        if img_url.startswith('/'):
                            article.image_url = urljoin(self.base_url, img_url)
                        else:
                            article.image_url = img_url
            
            # SỬA LỖI CATEGORY - Cải thiện cách lấy category cho Dantri
            # 1. Thử lấy từ breadcrumb trước
            try:
                breadcrumb = soup.select('.breadcrumb a, .dt-breadcrumb a, ul.breadcrumb a, nav a[href*="dantri.com"]')
                if breadcrumb and len(breadcrumb) > 1:
                    # Lấy mục thứ 2 trong breadcrumb (mục đầu là trang chủ)
                    category_link = breadcrumb[1]
                    category_text = self.clean_text(category_link.get_text())
                    # Kiểm tra không phải là các từ chung chung
                    if category_text and category_text not in ['Trang chủ', 'Home', 'Dân trí']:
                        article.category = category_text
            except:
                pass
            
            # 2. Nếu không có từ breadcrumb, lấy từ URL (cách cũ)
            if not article.category:
                for cat_key, cat_name in self.categories.items():
                    if cat_key in url:
                        article.category = cat_name
                        break
            
            # 3. Thử lấy từ meta tag
            if not article.category:
                try:
                    meta_category = soup.find('meta', {'name': 'category'}) or soup.find('meta', {'property': 'article:section'})
                    if meta_category:
                        category_content = meta_category.get('content', '')
                        if category_content:
                            article.category = self.clean_text(category_content)
                except:
                    pass
            
            # Tags - SỬA LỖI: Lấy tags thông minh hơn, loại bỏ các tag không liên quan
            try:
                valid_tags = []
                
                # 1. Lấy từ breadcrumb (nhưng lọc kỹ)
                breadcrumb_elements = soup.select('.breadcrumb a, .dt-breadcrumb a, ul.breadcrumb a')
                if breadcrumb_elements and len(breadcrumb_elements) > 1:
                    # Bỏ qua link đầu tiên (trang chủ) và link thứ 2 (category chính đã có rồi)
                    for tag in breadcrumb_elements[2:]:
                        tag_text = self.clean_text(tag.get_text())
                        tag_href = tag.get('href', '')
                        
                        # Danh sách từ cần loại bỏ
                        excluded_words = ['trang chủ', 'home', 'xem thêm', 'đọc thêm', 'chi tiết',
                                        'tin mới', 'tin nóng', 'video', 'ảnh', 'infographic']
                        excluded_patterns = ['/page/', '/search', '/author', '/tag/', 
                                           'javascript:', 'mailto:', 'facebook', 'twitter', 
                                           '#', 'ads', 'advertisement']
                        
                        # Kiểm tra tag hợp lệ
                        is_valid = (
                            tag_text and 
                            len(tag_text) > 2 and 
                            len(tag_text) < 50 and
                            tag_text.lower() not in excluded_words and
                            not any(pattern in tag_href.lower() for pattern in excluded_patterns)
                        )
                        
                        if is_valid:
                            valid_tags.append(tag_text)
                
                # 2. Nếu không có từ breadcrumb hoặc ít hơn 2 tags, thử lấy từ meta keywords
                if len(valid_tags) < 2:
                    meta_keywords = soup.find('meta', {'name': 'keywords'})
                    if meta_keywords:
                        keywords = meta_keywords.get('content', '')
                        if keywords:
                            # Lấy keywords và lọc
                            meta_tags = [tag.strip() for tag in keywords.split(',') if tag.strip()]
                            # Chỉ lấy tối đa 5 keywords đầu tiên (thường là chính xác nhất)
                            valid_tags.extend(meta_tags[:5])
                
                # 3. Nếu vẫn không có, thử lấy từ các thẻ tag chuyên dụng
                if not valid_tags:
                    tag_elements = soup.select('.article-tags a, .tags-list a, .dt-tags a')
                    for tag_elem in tag_elements[:5]:  # Chỉ lấy tối đa 5 tags
                        tag_text = self.clean_text(tag_elem.get_text())
                        if tag_text and len(tag_text) > 2 and len(tag_text) < 50:
                            valid_tags.append(tag_text)
                
                # Loại bỏ duplicate và giới hạn 8 tags
                article.tags = list(dict.fromkeys(valid_tags))[:8]
                
            except Exception as e:
                logger.debug(f"Error extracting tags: {e}")
                pass
            
            # Kiểm tra chất lượng bài báo
            is_valid = (
                article.title and len(article.title) > 10 and
                (article.content and len(article.content) > 100) or
                (article.summary and len(article.summary) > 50)
            )
            
            if is_valid:
                logger.info(f"✓ Successfully scraped: {article.title[:50]}...")
                return article
            else:
                logger.warning(f"✗ Article quality insufficient - Title: {bool(article.title)}, Content: {len(article.content) if article.content else 0}, Summary: {len(article.summary) if article.summary else 0}")
                return None
                
        except Exception as e:
            logger.error(f"Error scraping Dantri article {url}: {e}")
            return None

class VnExpressScraper(NewsScraper):
    """Scraper cho báo VnExpress - Nâng cấp để lấy nhiều dữ liệu hơn"""
    
    def __init__(self):
        super().__init__()
        self.base_url = "https://vnexpress.net"
        self.categories = {
            "thoi-su": "Thời sự",
            "goc-nhin": "Góc nhìn", 
            "the-gioi": "Thế giới",
            "kinh-doanh": "Kinh doanh",
            "bat-dong-san": "Bất động sản",
            "khoa-hoc": "Khoa học",
            "giai-tri": "Giải trí",
            "the-thao": "Thể thao",
            "phap-luat": "Pháp luật",
            "giao-duc": "Giáo dục",
            "suc-khoe": "Sức khỏe",
            "doi-song": "Đời sống",
            "du-lich": "Du lịch",
            "so-hoa": "Số hóa",
            "oto-xe-may": "Ô tô - Xe máy",
            "startup": "Startup",
            "y-kien": "Ý kiến",
            "tam-su": "Tâm sự"
        }
    
    def get_category_articles(self, category: str, limit: int = 50) -> List[str]:
        """Lấy nhiều bài báo từ một chuyên mục VnExpress"""
        urls = []
        seen_urls = set()

        rss_candidates = [
            f"{self.base_url}/rss/{category}.rss",
        ]

        for rss_url in rss_candidates:
            logger.info(f"Fetching VnExpress RSS: {rss_url}")
            self._merge_urls(
                urls,
                seen_urls,
                self._extract_links_from_rss(rss_url, limit=limit * 2),
                limit=limit * 3
            )
        
        # Trang chính của chuyên mục
        category_url = f"{self.base_url}/{category}"
        logger.info(f"Fetching VnExpress category: {category_url}")
        self._merge_urls(urls, seen_urls, self._extract_vnexpress_links(category_url), limit=limit * 3)
        
        # Thử các trang phân trang
        max_pages = max(5, min(12, (limit // 10) + 5))
        for page in range(2, max_pages + 1):
            paginated_url = f"{self.base_url}/{category}-p{page}"
            page_links = self._extract_vnexpress_links(paginated_url)
            self._merge_urls(urls, seen_urls, page_links, limit=limit * 3)
            
            if not page_links:
                break

            if len(urls) >= limit * 3:
                break

            time.sleep(0.5)

        if len(urls) < limit:
            for rss_url in [
                "https://vnexpress.net/rss/tin-moi-nhat.rss",
                "https://vnexpress.net/rss/tin-noi-bat.rss",
            ]:
                logger.info(f"Fetching VnExpress fallback RSS: {rss_url}")
                self._merge_urls(
                    urls,
                    seen_urls,
                    self._extract_links_from_rss(rss_url, limit=limit),
                    limit=limit * 3
                )
        
        logger.info(f"Total VnExpress URLs for {category}: {len(urls)}")
        return urls[:limit]
    
    def _extract_vnexpress_links(self, url: str) -> List[str]:
        """Trích xuất link từ trang VnExpress"""
        soup = self.get_page(url)
        if not soup:
            return []
        
        found_links = []
        seen_links = set()
        
        # VnExpress có cấu trúc khá ổn định
        selectors = [
            'h1.title-news a',
            'h2.title-news a',
            'h3.title-news a',
            '.item-news h3 a',
            '.item-news-common h3 a',
            '.title-folder a',
            'a[href*=".html"]'
        ]
        
        for selector in selectors:
            try:
                links = soup.select(selector)
                for link in links:
                    href = link.get('href', '').strip()
                    title = link.get_text().strip()
                    
                    if href and title and len(title) > 15:
                        if href.startswith('/'):
                            full_url = urljoin(self.base_url, href)
                        elif href.startswith('http') and 'vnexpress.net' in href:
                            full_url = href
                        else:
                            continue
                        
                        self._add_unique_url(found_links, seen_links, full_url)
            except Exception as e:
                logger.warning(f"Error with VnExpress selector {selector}: {e}")
        
        return found_links
    
    def is_valid_article_url(self, url: str) -> bool:
        """Kiểm tra URL VnExpress hợp lệ"""
        if not url or '.html' not in url:
            return False
        
        excluded_patterns = ['/tag/', '/search/', '/page/', '/video/', '/photo/', 
                           '/infographic/', '/live/', '/topic/', '/author/']
        return not any(pattern in url for pattern in excluded_patterns)
    
    def scrape_article(self, url: str) -> Optional[NewsArticle]:
        """Scrape bài báo VnExpress - """
        soup = self.get_page(url)
        if not soup:
            return None
        
        article = NewsArticle()
        article.url = url
        article.source = "vnexpress"
        article.id = self.generate_id(url)
        
        try:
            # Tiêu đề
            title_elem = soup.find('h1', class_='title-detail') or soup.find('h1')
            if title_elem:
                article.title = self.clean_text(title_elem.get_text())
            
            # Mô tả ngắn
            description_elem = soup.find('p', class_='description') or soup.find('div', class_='description')
            if description_elem:
                article.summary = self.clean_text(description_elem.get_text())
            
            # Nội dung chính
            content_elem = soup.find('article', class_='fck_detail') or soup.find('div', class_='fck_detail')
            if content_elem:
                # Loại bỏ các thẻ không cần thiết
                for unwanted in content_elem(["script", "style", "table", "div"]):
                    if unwanted.get('class') and 'ads' in str(unwanted.get('class')):
                        unwanted.decompose()
                
                paragraphs = content_elem.find_all('p')
                content_text = ' '.join([p.get_text() for p in paragraphs])
                article.content = self.clean_text(content_text)
            
            # Tác giả
            author_elem = soup.find('p', class_='author_mail') or soup.find('strong')
            if author_elem:
                article.author = self.clean_text(author_elem.get_text())
            
            # Thời gian
            time_elem = soup.find('span', class_='date') or soup.find('time')
            if time_elem:
                time_text = self.clean_text(time_elem.get_text())
                article.publish_date = time_text
                # Trước đây chỉ gán publish_date (text thô) mà không set published_at — khiến
                # 100% bài VnExpress thiếu field "chân lý" đã chuẩn hoá. Gọi parse_datetime()
                # giống các scraper khác đang làm qua set_article_time_from_meta().
                parsed = self.parse_datetime(time_text)
                if parsed:
                    article.published_at = parsed
            
            # Hình ảnh
            img_elem = soup.find('img', class_='lazy') or soup.find('picture')
            if img_elem:
                if img_elem.name == 'img':
                    article.image_url = img_elem.get('data-src') or img_elem.get('src', '')
                else:
                    img_tag = img_elem.find('img')
                    if img_tag:
                        article.image_url = img_tag.get('data-src') or img_tag.get('src', '')
            
            # SỬA LỖI CATEGORY - Cải thiện cách lấy category
            # 1. Thử lấy từ breadcrumb
            breadcrumb = soup.select('ul.breadcrumb li a, .breadcrumb a')
            if breadcrumb and len(breadcrumb) > 1:
                # Lấy mục thứ 2 trong breadcrumb (mục đầu là trang chủ)
                category_link = breadcrumb[1]
                category_text = self.clean_text(category_link.get_text())
                if category_text:
                    article.category = category_text
            
            # 2. Nếu không có từ breadcrumb, lấy từ URL
            if not article.category:
                for cat_key, cat_name in self.categories.items():
                    if cat_key in url:
                        article.category = cat_name
                        break
            
            # 3. Thử lấy từ meta tag
            if not article.category:
                meta_category = soup.find('meta', {'name': 'category'}) or soup.find('meta', {'property': 'article:section'})
                if meta_category:
                    category_content = meta_category.get('content', '')
                    if category_content:
                        article.category = self.clean_text(category_content)
            
            # SỬA LỖI TAGS - Lấy tags từ nhiều nguồn
            try:
                # 1. Lấy từ breadcrumb (bỏ qua 2 mục đầu: trang chủ và category chính)
                if breadcrumb and len(breadcrumb) > 2:
                    tags_from_breadcrumb = [
                        self.clean_text(link.get_text()) 
                        for link in breadcrumb[2:] 
                        if link.get_text().strip()
                    ]
                    article.tags.extend(tags_from_breadcrumb)
                
                # 2. Lấy từ các thẻ tag trong trang
                tag_elements = soup.select('.tags-container a, .tags a, [class*="tag-"] a')
                if tag_elements:
                    tags_from_page = [
                        self.clean_text(tag.get_text()) 
                        for tag in tag_elements 
                        if tag.get_text().strip() and len(tag.get_text().strip()) > 2
                    ]
                    article.tags.extend(tags_from_page)
                
                # 3. Lấy từ meta keywords
                if not article.tags:
                    meta_keywords = soup.find('meta', {'name': 'keywords'}) or soup.find('meta', {'property': 'article:tag'})
                    if meta_keywords:
                        keywords = meta_keywords.get('content', '')
                        if keywords:
                            article.tags = [tag.strip() for tag in keywords.split(',') if tag.strip()]
                
                # Loại bỏ duplicate và giới hạn số lượng tags
                article.tags = list(dict.fromkeys(article.tags))[:10]  # Loại bỏ duplicate, giữ tối đa 10 tags
                
            except:
                pass
            
            # SỬA LỖI VIEW_COUNT - Thêm logic lấy số lượt xem
            try:
                # Tìm số lượt xem từ các selector khác nhau
                view_count_selectors = [
                    '.count_comment',
                    '.count_view',
                    '[class*="view"]',
                    '[class*="count"]',
                    '.total_view',
                    '.view-count'
                ]
                
                for selector in view_count_selectors:
                    view_elem = soup.select_one(selector)
                    if view_elem:
                        view_text = view_elem.get_text()
                        # Tìm số trong text (ví dụ: "1.234 lượt xem" -> "1234")
                        numbers = re.findall(r'[\d.]+', view_text)
                        if numbers:
                            article.view_count = numbers[0].replace('.', '')
                            break
                
                # Nếu không tìm thấy, thử tìm trong data attributes
                if not article.view_count:
                    for elem in soup.select('[data-view], [data-count], [data-views]'):
                        view_data = elem.get('data-view') or elem.get('data-count') or elem.get('data-views')
                        if view_data and view_data.isdigit():
                            article.view_count = view_data
                            break
            except:
                pass
            
            if article.title and (article.content or article.summary):
                logger.info(f"✓ VnExpress: {article.title[:50]}...")
                return article
            return None
            
        except Exception as e:
            logger.error(f"Error scraping VnExpress article {url}: {e}")
            return None


class VietnamnetScraper(NewsScraper):
    """Scraper cho báo Vietnamnet."""

    def __init__(self):
        super().__init__()
        self.base_url = "https://vietnamnet.vn"
        self.categories = {
            "thoi-su": "Thời sự",
            "the-gioi": "Thế giới",
            "kinh-doanh": "Kinh doanh",
            "cong-nghe": "Công nghệ",
            "the-thao": "Thể thao",
            "giai-tri": "Giải trí",
            "suc-khoe": "Sức khỏe",
            "giao-duc": "Giáo dục",
            "phap-luat": "Pháp luật",
            "du-lich": "Du lịch",
            "doi-song": "Đời sống",
            "bat-dong-san": "Bất động sản",
        }

    def get_category_articles(self, category: str, limit: int = 50) -> List[str]:
        urls = []
        seen_urls = set()

        rss_candidates = [
            f"{self.base_url}/rss/{category}.rss",
            f"{self.base_url}/{category}.rss",
            f"{self.base_url}/rss/tin-moi-nhat.rss",
        ]

        for rss_url in rss_candidates:
            logger.info(f"Fetching Vietnamnet RSS: {rss_url}")
            self._merge_urls(
                urls,
                seen_urls,
                self._extract_links_from_rss(rss_url, limit=limit * 2),
                limit=limit * 3
            )

        category_url = f"{self.base_url}/{category}"
        logger.info(f"Fetching Vietnamnet category: {category_url}")
        self._merge_urls(urls, seen_urls, self._extract_links_from_page(category_url), limit=limit * 3)

        max_pages = max(3, min(8, (limit // 10) + 4))
        for page in range(2, max_pages + 1):
            for pattern in [
                f"{self.base_url}/{category}-page{page}",
                f"{self.base_url}/{category}/trang{page}",
                f"{self.base_url}/{category}/trang-{page}",
            ]:
                page_links = self._extract_links_from_page(pattern)
                self._merge_urls(urls, seen_urls, page_links, limit=limit * 3)
                if len(urls) >= limit * 3:
                    break
            if len(urls) >= limit * 3:
                break
            time.sleep(0.5)

        logger.info(f"Total Vietnamnet URLs for {category}: {len(urls)}")
        return urls[:limit]

    def _extract_links_from_page(self, url: str) -> List[str]:
        soup = self.get_page(url)
        if not soup:
            return []

        found_links = []
        seen_links = set()
        selectors = [
            'h2 a[href]',
            'h3 a[href]',
            '.horizontalPost__main-title a',
            '.verticalPost__main-title a',
            '.topStory-15nd a',
            '.feature-box a',
            '.newsFeature__main a',
            'a[href*=".html"]',
        ]

        for selector in selectors:
            for link in soup.select(selector):
                href = link.get('href', '').strip()
                title = self.clean_text(link.get_text())
                if not href or (title and len(title) < 10):
                    continue
                full_url = urljoin(self.base_url, href) if href.startswith('/') else href
                if 'vietnamnet.vn' in full_url:
                    self._add_unique_url(found_links, seen_links, full_url)

        return found_links

    def is_valid_article_url(self, url: str) -> bool:
        if not url or 'vietnamnet.vn' not in url:
            return False

        url_lower = url.lower()
        excluded_patterns = [
            '/video/', '/podcast/', '/multimedia/', '/tin-moi-nhat',
            '/tag/', '/tim-kiem', '/rss', '/sitemap', '/login',
            'javascript:', 'mailto:', '#'
        ]
        if any(pattern in url_lower for pattern in excluded_patterns):
            return False

        return bool(re.search(r'-\d{5,}\.html$', url_lower) or url_lower.endswith('.html'))

    def scrape_article(self, url: str) -> Optional[NewsArticle]:
        logger.info(f"Scraping Vietnamnet article: {url}")
        soup = self.get_page(url)
        if not soup:
            return None

        article = NewsArticle()
        article.url = url
        article.source = "vietnamnet"
        article.id = self.generate_id(url)

        try:
            title = self.get_meta_content(soup, ['og:title', 'twitter:title'])
            if not title:
                title_elem = soup.select_one('h1')
                if title_elem:
                    title = self.clean_text(title_elem.get_text())
            article.title = title

            article.summary = self.get_meta_content(soup, [
                'og:description',
                'description',
                'twitter:description',
            ])
            if not article.summary:
                summary_elem = soup.select_one('.maincontent .bold, .content-detail .bold, .article-detail .bold, .summary, .sapo')
                if summary_elem:
                    article.summary = self.clean_text(summary_elem.get_text())

            content_elem = None
            for selector in [
                '#maincontent',
                '.maincontent',
                '.content-detail',
                '.article-detail',
                '.ArticleContent',
                'article',
            ]:
                content_elem = soup.select_one(selector)
                if content_elem:
                    break

            if content_elem:
                for unwanted in content_elem(["script", "style", "iframe", "noscript", "table"]):
                    unwanted.decompose()
                for ad in content_elem.select('[class*="ads"], [id*="ads"], [class*="banner"], [class*="related"]'):
                    ad.decompose()
                paragraphs = [
                    self.clean_text(p.get_text())
                    for p in content_elem.find_all('p')
                    if len(self.clean_text(p.get_text())) > 25
                ]
                article.content = self.clean_text(' '.join(paragraphs))

            if not article.content:
                paragraphs = [
                    self.clean_text(p.get_text())
                    for p in soup.select('body p')
                    if len(self.clean_text(p.get_text())) > 35
                ]
                article.content = self.clean_text(' '.join(paragraphs))

            author_elem = soup.select_one('.article-author, .author, .name, p strong')
            if author_elem:
                author_text = self.clean_text(author_elem.get_text())
                author_text = re.sub(r'^(Theo|Nguồn|Tác giả)[:.\s]*', '', author_text, flags=re.IGNORECASE)
                if len(author_text) < 80:
                    article.author = author_text

            self.set_article_time_from_meta(article, soup)
            if not article.publish_date:
                time_elem = None
                for selector in ['.publish-date', '.article-date', 'time[datetime]', '.bread-crumb-detail__time']:
                    time_elem = soup.select_one(selector)
                    if time_elem:
                        break
                if time_elem:
                    article.publish_date = self.clean_text(time_elem.get_text())
                    parsed = self.parse_datetime(article.publish_date)
                    if parsed:
                        article.published_at = parsed

            article.image_url = self.extract_image_url(soup, self.base_url, content_elem)

            breadcrumb = soup.select('.breadcrumb a, .bread-crumb a, nav a')
            if breadcrumb and len(breadcrumb) > 1:
                article.category = self.clean_text(breadcrumb[1].get_text())
            if not article.category:
                section = self.get_meta_content(soup, ['article:section', 'section', 'category'])
                if section:
                    article.category = section
            if not article.category:
                for cat_key, cat_name in self.categories.items():
                    if f"/{cat_key}" in url:
                        article.category = cat_name
                        break

            tags = []
            keywords = self.get_meta_content(soup, ['keywords', 'news_keywords', 'article:tag'])
            if keywords:
                tags.extend([self.clean_text(tag) for tag in keywords.split(',') if self.clean_text(tag)])
            # CHỈ lấy từ khối "Xem thêm về:" thật của bài (class 'tag-cotnent' — đúng chính tả lỗi
            # trên vietnamnet.vn). KHÔNG dùng selector rộng '[class*="tag"] a' — nó vô tình khớp cả
            # '.header__hashtag-item a' (widget "hashtag xu hướng" lặp lại y hệt ở MỌI trang, hoàn
            # toàn không liên quan bài viết, vd. "# Điểm chuẩn ĐH-CĐ", "# ASEAN CUP 2026"), khiến
            # bài nào cũng bị dính thêm 2 tag rác không đổi.
            for tag_elem in soup.select('.tag-cotnent a, .tag-content a'):
                tag_text = self.clean_text(tag_elem.get_text())
                if 2 < len(tag_text) < 50 and not tag_text.startswith('#'):
                    tags.append(tag_text)
            article.tags = list(dict.fromkeys(tags))[:10]

            if article.title and (article.content or article.summary):
                logger.info(f"✓ Vietnamnet: {article.title[:50]}...")
                return article

            logger.warning(
                f"✗ Vietnamnet article insufficient - Title: {bool(article.title)}, "
                f"Content: {len(article.content) if article.content else 0}, "
                f"Summary: {len(article.summary) if article.summary else 0}"
            )
            return None
        except Exception as e:
            logger.error(f"Error scraping Vietnamnet article {url}: {e}")
            return None


class RssHtmlNewsScraper(NewsScraper):
    """Base scraper cho các báo có RSS và cấu trúc detail HTML tương đối chuẩn."""

    source_key = ""
    display_name = ""
    base_url = ""
    categories = {}
    latest_rss_paths = []
    category_suffix = ".htm"
    excluded_patterns = [
        '/video/', '/podcast/', '/photo/', '/multimedia/', '/tag/', '/tags/',
        '/tim-kiem', '/search', '/rss', '/sitemap', '/login', '/profile',
        'javascript:', 'mailto:', '#'
    ]
    article_url_pattern = r'\.html?$'
    summary_selectors = [
        '.detail-sapo',
        '.sapo',
        '.article-sapo',
        '.summary',
        '.lead',
        'h2',
    ]
    content_selectors = [
        '.detail-content',
        '.fck_detail',
        '.maincontent',
        '.article-content',
        '.content-detail',
        '.article-detail',
        'article',
    ]
    author_selectors = [
        '.author',
        '.detail-author',
        '.author-info',
        '.name',
        'p strong',
    ]
    time_selectors = [
        '.detail-time',
        '.date-time',
        '.publish-date',
        '.time',
        '.date',
        'time[datetime]',
    ]
    link_selectors = [
        'h1 a[href]',
        'h2 a[href]',
        'h3 a[href]',
        '.title a[href]',
        '.box-title a[href]',
        '.news-item a[href]',
        'a[href*=".htm"]',
        'a[href*=".html"]',
    ]

    def get_category_articles(self, category: str, limit: int = 50) -> List[str]:
        urls = []
        seen_urls = set()

        rss_candidates = [
            f"{self.base_url}/rss/{category}.rss",
            f"{self.base_url}/{category}.rss",
            *[urljoin(self.base_url, path) for path in self.latest_rss_paths],
        ]

        for rss_url in rss_candidates:
            logger.info(f"Fetching {self.display_name} RSS: {rss_url}")
            self._merge_urls(
                urls,
                seen_urls,
                self._extract_links_from_rss(rss_url, limit=limit * 2),
                limit=limit * 3
            )

        category_urls = [
            f"{self.base_url}/{category}{self.category_suffix}",
            f"{self.base_url}/{category}",
        ]
        for category_url in category_urls:
            logger.info(f"Fetching {self.display_name} category: {category_url}")
            self._merge_urls(urls, seen_urls, self._extract_links_from_page(category_url), limit=limit * 3)
            if len(urls) >= limit * 3:
                break

        max_pages = max(2, min(6, (limit // 10) + 3))
        for page in range(2, max_pages + 1):
            page_patterns = [
                f"{self.base_url}/{category}/trang-{page}.htm",
                f"{self.base_url}/{category}/trang-{page}.html",
                f"{self.base_url}/{category}/p{page}.htm",
                f"{self.base_url}/{category}-{page}.htm",
            ]
            for page_url in page_patterns:
                page_links = self._extract_links_from_page(page_url)
                self._merge_urls(urls, seen_urls, page_links, limit=limit * 3)
                if len(urls) >= limit * 3:
                    break
            if len(urls) >= limit * 3:
                break
            time.sleep(0.5)

        logger.info(f"Total {self.display_name} URLs for {category}: {len(urls)}")
        return urls[:limit]

    def _extract_links_from_page(self, url: str) -> List[str]:
        soup = self.get_page(url)
        if not soup:
            return []

        found_links = []
        seen_links = set()

        for selector in self.link_selectors:
            for link in soup.select(selector):
                href = link.get('href', '').strip()
                title = self.clean_text(link.get_text())
                if not href or (title and len(title) < 10):
                    continue
                full_url = urljoin(self.base_url, href) if href.startswith('/') else href
                if self.base_url.replace('https://', '').replace('http://', '') in full_url:
                    self._add_unique_url(found_links, seen_links, full_url)

        return found_links

    def is_valid_article_url(self, url: str) -> bool:
        if not url or self.base_url.replace('https://', '').replace('http://', '') not in url:
            return False

        url_lower = url.lower()
        if any(pattern in url_lower for pattern in self.excluded_patterns):
            return False

        return bool(re.search(self.article_url_pattern, url_lower))

    def scrape_article(self, url: str) -> Optional[NewsArticle]:
        logger.info(f"Scraping {self.display_name} article: {url}")
        soup = self.get_page(url)
        if not soup:
            return None

        article = NewsArticle()
        article.url = url
        article.source = self.source_key
        article.id = self.generate_id(url)

        try:
            article.title = self.get_meta_content(soup, ['og:title', 'twitter:title'])
            if not article.title:
                title_elem = soup.select_one('h1')
                if title_elem:
                    article.title = self.clean_text(title_elem.get_text())

            article.summary = self.get_meta_content(soup, ['og:description', 'description', 'twitter:description'])
            if not article.summary:
                for selector in self.summary_selectors:
                    summary_elem = soup.select_one(selector)
                    if summary_elem:
                        article.summary = self.clean_text(summary_elem.get_text())
                        if article.summary:
                            break

            content_elem = None
            for selector in self.content_selectors:
                content_elem = soup.select_one(selector)
                if content_elem:
                    break

            if content_elem:
                for unwanted in content_elem(["script", "style", "iframe", "noscript", "table"]):
                    unwanted.decompose()
                for unwanted in content_elem.select('[class*="ads"], [id*="ads"], [class*="banner"], [class*="related"], [class*="share"], [class*="comment"]'):
                    unwanted.decompose()
                paragraphs = [
                    self.clean_text(p.get_text())
                    for p in content_elem.find_all('p')
                    if len(self.clean_text(p.get_text())) > 25
                ]
                article.content = self.clean_text(' '.join(paragraphs))

            if not article.content:
                paragraphs = [
                    self.clean_text(p.get_text())
                    for p in soup.select('body p')
                    if len(self.clean_text(p.get_text())) > 35
                ]
                article.content = self.clean_text(' '.join(paragraphs))

            for selector in self.author_selectors:
                author_elem = soup.select_one(selector)
                if author_elem:
                    author_text = self.clean_text(author_elem.get_text())
                    author_text = re.sub(r'^(Theo|Nguồn|Tác giả|Author)[:.\s]*', '', author_text, flags=re.IGNORECASE)
                    if 2 < len(author_text) < 80:
                        article.author = author_text
                        break

            self.set_article_time_from_meta(article, soup)
            if not article.publish_date:
                for selector in self.time_selectors:
                    time_elem = soup.select_one(selector)
                    if time_elem:
                        article.publish_date = self.clean_text(time_elem.get('datetime') or time_elem.get_text())
                        parsed = self.parse_datetime(article.publish_date)
                        if parsed:
                            article.published_at = parsed
                        break

            article.image_url = self.extract_image_url(soup, self.base_url, content_elem)

            breadcrumb = soup.select('.breadcrumb a, .bread-crumb a, .detail-cate a, nav a')
            if breadcrumb and len(breadcrumb) > 1:
                article.category = self.clean_text(breadcrumb[1].get_text())
            if not article.category:
                section = self.get_meta_content(soup, ['article:section', 'section', 'category'])
                if section:
                    article.category = section
            if not article.category:
                for cat_key, cat_name in self.categories.items():
                    if f"/{cat_key}" in url:
                        article.category = cat_name
                        break

            tags = []
            keywords = self.get_meta_content(soup, ['keywords', 'news_keywords', 'article:tag'])
            if keywords:
                tags.extend([self.clean_text(tag) for tag in keywords.split(',') if self.clean_text(tag)])
            for tag_elem in soup.select('.tag a, .tags a, [class*="tag"] a'):
                tag_text = self.clean_text(tag_elem.get_text())
                # '#'-prefix = mục "hashtag xu hướng" thuộc widget chung của trang (như đã gặp ở
                # VietnamnetScraper), không phải tag riêng của bài — loại luôn cho an toàn.
                if 2 < len(tag_text) < 50 and not tag_text.startswith('#'):
                    tags.append(tag_text)
            article.tags = list(dict.fromkeys(tags))[:10]

            if article.title and (article.content or article.summary):
                logger.info(f"✓ {self.display_name}: {article.title[:50]}...")
                return article

            logger.warning(
                f"✗ {self.display_name} article insufficient - Title: {bool(article.title)}, "
                f"Content: {len(article.content) if article.content else 0}, "
                f"Summary: {len(article.summary) if article.summary else 0}"
            )
            return None
        except Exception as e:
            logger.error(f"Error scraping {self.display_name} article {url}: {e}")
            return None


class TuoiTreScraper(RssHtmlNewsScraper):
    """Scraper cho báo Tuổi Trẻ."""

    def __init__(self):
        super().__init__()
        self.source_key = "tuoitre"
        self.display_name = "Tuổi Trẻ"
        self.base_url = "https://tuoitre.vn"
        self.latest_rss_paths = ["/rss/tin-moi-nhat.rss"]
        self.categories = {
            "thoi-su": "Thời sự",
            "the-gioi": "Thế giới",
            "kinh-doanh": "Kinh doanh",
            "cong-nghe": "Công nghệ",
            "the-thao": "Thể thao",
            "giai-tri": "Giải trí",
            "suc-khoe": "Sức khỏe",
            "giao-duc": "Giáo dục",
            "phap-luat": "Pháp luật",
            "du-lich": "Du lịch",
            "nhip-song-tre": "Đời sống",
            "bat-dong-san": "Bất động sản",
        }


class ThanhNienScraper(RssHtmlNewsScraper):
    """Scraper cho báo Thanh Niên."""

    def __init__(self):
        super().__init__()
        self.source_key = "thanhnien"
        self.display_name = "Thanh Niên"
        self.base_url = "https://thanhnien.vn"
        self.latest_rss_paths = ["/rss/home.rss"]
        self.categories = {
            "thoi-su": "Thời sự",
            "the-gioi": "Thế giới",
            "kinh-te": "Kinh tế",
            "cong-nghe": "Công nghệ",
            "the-thao": "Thể thao",
            "giai-tri": "Giải trí",
            "suc-khoe": "Sức khỏe",
            "giao-duc": "Giáo dục",
            "phap-luat": "Pháp luật",
            "du-lich": "Du lịch",
            "doi-song": "Đời sống",
            "dia-oc": "Bất động sản",
        }

class NewsCrawler:
    """Main crawler class với tích hợp MongoDB"""
    
    def __init__(self, mongodb_connection_string: str):
        self.dantri_scraper = DantriScraper()
        self.vnexpress_scraper = VnExpressScraper()
        self.vietnamnet_scraper = VietnamnetScraper()
        self.tuoitre_scraper = TuoiTreScraper()
        self.thanhnien_scraper = ThanhNienScraper()
        self.source_scrapers = {
            "dantri": self.dantri_scraper,
            "vnexpress": self.vnexpress_scraper,
            "vietnamnet": self.vietnamnet_scraper,
            "tuoitre": self.tuoitre_scraper,
            "thanhnien": self.thanhnien_scraper,
        }
        self.mongodb_handler = MongoDBHandler(mongodb_connection_string)
        self.articles = []

        # NEW: Initialize enhanced features
        self.duplicate_detector = DuplicateDetector(
            self.mongodb_handler.collection,
            self.mongodb_handler.event_collection
        )
        bi_encoder_path = os.getenv("CATEGORY_BI_ENCODER_MODEL", "").strip()
        if bi_encoder_path and SENTENCE_TRANSFORMERS_AVAILABLE:
            try:
                self.category_classifier = VietnameseBiEncoderClassifier(bi_encoder_path)
            except Exception as _e:
                logger.warning(f"BiEncoder load failed: {_e} — using keyword fallback")
                self.category_classifier = _KeywordClassifier()
        else:
            self.category_classifier = _KeywordClassifier()
        
        self.stats = {
            'total_processed': 0,
            'duplicates_found': 0,
            'categories_changed': 0,
            'summaries_generated': 0,
            'saved': 0,
            'rejected': 0
        }

    def _scrape_and_process_article(self, url: str, scraper, save_to_db: bool = True) -> Optional[NewsArticle]:
        """
        Helper method để scrape và process một article (dùng cho parallel processing)
        """
        try:
            # Scrape article
            article = scraper.scrape_article(url)

            if not article or not article.title:
                return None

            # Process và save nếu cần
            if save_to_db:
                result = self.process_article_enhanced(article)
                if result['success']:
                    logger.info(f"  ✓ Saved: {article.title[:50]}...")
                    self.mongodb_handler.mark_queue_item(url, article.crawl_status, article.id)
                    return article
                else:
                    logger.warning(f"  ✗ Rejected: {result['action']}")
                    queue_status = "duplicate" if result['action'] in {"rejected_duplicate", "rejected_save_failed"} else "failed"
                    self.mongodb_handler.mark_queue_item(url, queue_status, error=result['action'])
                    return None
            else:
                return article

        except Exception as e:
            logger.error(f"Error processing {url}: {e}")
            self.mongodb_handler.mark_queue_item(url, "failed", error=str(e))
            return None

    def process_article_enhanced(self, article: NewsArticle) -> Dict:
        """
        XỬ LÝ ARTICLE VỚI 3 TÍNH NĂNG MỚI
        """
        self.stats['total_processed'] += 1
        
        logger.info(f"\n{'='*70}")
        logger.info(f"Processing: {article.title[:60]}...")
        logger.info(f"Source: {article.source} | Category: {article.category}")
        logger.info(f"{'='*70}")

        # Giữ lại nội dung gốc để nlp_worker xử lý sau
        article.raw_summary = article.raw_summary or article.summary
        article.raw_content = article.raw_content or article.content
        article.summary_status = "pending"
        article.nlp_status = "pending"
        logger.info(f"[STEP 1/5] Raw content preserved: {len(article.content) if article.content else 0} chars")
        
        # 2. DUPLICATE DETECTION
        logger.info("[STEP 2/5] Duplicate detection...")
        try:
            dup_result = self.duplicate_detector.is_duplicate(article)
            
            if dup_result['is_duplicate']:
                self.stats['duplicates_found'] += 1
                self.stats['rejected'] += 1
                article.duplicate_reason = dup_result.get('reason', '')
                article.duplicate_score = float(dup_result.get('score', 0.0) or 0.0)
                similar_article = dup_result.get('similar_article') or {}
                article.duplicate_of = similar_article.get('_id')
                logger.warning(f"  ⚠️ DUPLICATE: {dup_result['reason']}")
                self.mongodb_handler.update_existing_article_assets(article)
                
                return {
                    'success': False,
                    'action': 'rejected_duplicate',
                    'details': dup_result
                }
            elif dup_result.get('same_event'):
                logger.info(f"  ✓ Same event clustered: {dup_result.get('event_id')} ({dup_result.get('reason')})")
            else:
                logger.info("  ✓ Unique content")
        except Exception as e:
            logger.error(f"  ✗ Duplicate detection error: {e}")
        
        # 3. CATEGORY CLASSIFICATION
        logger.info("[STEP 3/5] Category classification...")
        original_category = article.category
        
        try:
            classification = self.category_classifier.classify(article, use_content=True)
            
            article.category = classification['category']
            article.classification_confidence = classification['confidence']
            article.classification_method = classification['method']
            article.category_model = classification['method']
            article.original_category = original_category
            
            if original_category != article.category:
                self.stats['categories_changed'] += 1
                logger.info(f"  ✓ Category changed: {original_category} → {article.category} ({classification['confidence']:.1%})")
            else:
                logger.info(f"  ✓ Category unchanged: {article.category} ({classification['confidence']:.1%})")
        except Exception as e:
            logger.error(f"  ✗ Classification error: {e}")
            article.nlp_status = "failed"
        
        # 4. CONTENT HASH
        logger.info("[STEP 4/5] Content hash...")
        try:
            article.content_hash = self.duplicate_detector._calculate_content_hash(article.content)
            logger.info(f"  ✓ Hash: {article.content_hash[:16]}...")
        except Exception as e:
            logger.error(f"  ✗ Hash error: {e}")

        article.calculate_quality_score()
        article.processed_at = datetime.now()
        if article.nlp_status != "failed":
            # Crawler chỉ giữ raw content và category sơ bộ; nlp_worker mới là bước
            # hoàn tất NLP thật sự (ViT5 summary + bi-encoder/PhoBERT category).
            article.nlp_status = "pending"
        logger.info(f"  ✓ Quality score: {article.quality_score}/100 ({article.crawl_status})")
        
        # 5. SAVE TO DB
        logger.info("[STEP 5/5] Saving to database...")
        try:
            success = self.mongodb_handler.save_article(article)
            
            if success:
                self.stats['saved'] += 1
                logger.info("  ✓ Saved successfully")
                return {'success': True, 'action': 'saved'}
            else:
                self.stats['rejected'] += 1
                logger.warning("  ✗ Save failed (duplicate URL)")
                return {'success': False, 'action': 'rejected_save_failed'}
        except Exception as e:
            self.stats['rejected'] += 1
            logger.error(f"  ✗ Database error: {e}")
            return {'success': False, 'action': 'error', 'details': str(e)}
    # ⭐ ĐẶT HÀM NÀY Ở ĐÂY - NGAY SAU __init__()
    # def process_article_enhanced(self, article: NewsArticle) -> Dict:
    #     """
    #     XỬ LÝ ARTICLE VỚI 3 TÍNH NĂNG MỚI
    #     """
    #     self.stats['total_processed'] += 1
        
    #     logger.info(f"\n{'='*70}")
    #     logger.info(f"Processing: {article.title[:60]}...")
    #     logger.info(f"Source: {article.source} | Category: {article.category}")
    #     logger.info(f"{'='*70}")
        
    #     # 1. SUMMARIZATION
    #     logger.info("[STEP 1/5] Summarization...")
    #     if not article.summary or len(article.summary) < 50:
    #         if article.content and len(article.content) > 200:
    #             try:
    #                 article.summary = self.summarizer.summarize(
    #                     article.content,
    #                     max_sentences=2,
    #                     max_length=300
    #                 )
    #                 if article.summary:
    #                     self.stats['summaries_generated'] += 1
    #                     logger.info(f"  ✓ Summary generated ({len(article.summary)} chars)")
    #                 else:
    #                     logger.warning("  ✗ Summary generation failed")
    #             except Exception as e:
    #                 logger.error(f"  ✗ Summarization error: {e}")
    #         else:
    #             logger.info("  → Content too short, skipping")
    #     else:
    #         logger.info(f"  ✓ Already has summary ({len(article.summary)} chars)")
        
    #     # 2. DUPLICATE DETECTION
    #     logger.info("[STEP 2/5] Duplicate detection...")
    #     try:
    #         dup_result = self.duplicate_detector.is_duplicate(article)
            
    #         if dup_result['is_duplicate']:
    #             self.stats['duplicates_found'] += 1
    #             self.stats['rejected'] += 1
    #             logger.warning(f"  ⚠️ DUPLICATE: {dup_result['reason']}")
                
    #             return {
    #                 'success': False,
    #                 'action': 'rejected_duplicate',
    #                 'details': dup_result
    #             }
    #         else:
    #             logger.info("  ✓ Unique content")
    #     except Exception as e:
    #         logger.error(f"  ✗ Duplicate detection error: {e}")
        
    #     # 3. CATEGORY CLASSIFICATION
    #     logger.info("[STEP 3/5] Category classification...")
    #     original_category = article.category
        
    #     try:
    #         classification = self.category_classifier.classify(article, use_content=True)
            
    #         article.category = classification['category']
    #         article.classification_confidence = classification['confidence']
    #         article.classification_method = classification['method']
    #         article.original_category = original_category
            
    #         if original_category != article.category:
    #             self.stats['categories_changed'] += 1
    #             logger.info(f"  ✓ Category changed: {original_category} → {article.category} ({classification['confidence']:.1%})")
    #         else:
    #             logger.info(f"  ✓ Category unchanged: {article.category} ({classification['confidence']:.1%})")
    #     except Exception as e:
    #         logger.error(f"  ✗ Classification error: {e}")
        
    #     # 4. CONTENT HASH
    #     logger.info("[STEP 4/5] Content hash...")
    #     try:
    #         article.content_hash = self.duplicate_detector._calculate_content_hash(article.content)
    #         logger.info(f"  ✓ Hash: {article.content_hash[:16]}...")
    #     except Exception as e:
    #         logger.error(f"  ✗ Hash error: {e}")
        
    #     # 5. SAVE TO DB
    #     logger.info("[STEP 5/5] Saving to database...")
    #     try:
    #         success = self.mongodb_handler.save_article(article)
            
    #         if success:
    #             self.stats['saved'] += 1
    #             logger.info("  ✓ Saved successfully")
    #             return {'success': True, 'action': 'saved'}
    #         else:
    #             self.stats['rejected'] += 1
    #             logger.warning("  ✗ Save failed (duplicate URL)")
    #             return {'success': False, 'action': 'rejected_save_failed'}
    #     except Exception as e:
    #         self.stats['rejected'] += 1
    #         logger.error(f"  ✗ Database error: {e}")
    #         return {'success': False, 'action': 'error', 'details': str(e)}
    
    # ⭐ THÊM HÀM NÀY NGAY SAU process_article_enhanced()
    def print_enhanced_statistics(self):
        """In thống kê enhanced features"""
        total = self.stats['total_processed']
        
        if total == 0:
            logger.info("No articles processed yet")
            return
        
        print("\n" + "="*80)
        print("📊 ENHANCED CRAWLER STATISTICS")
        print("="*80)
        print(f"Total processed:       {total}")
        print(f"Successfully saved:    {self.stats['saved']} ({self.stats['saved']/total*100:.1f}%)")
        print(f"Rejected:              {self.stats['rejected']}")
        print()
        print(f"Summaries generated:   {self.stats['summaries_generated']} ({self.stats['summaries_generated']/total*100:.1f}%)")
        print(f"Duplicates found:      {self.stats['duplicates_found']} ({self.stats['duplicates_found']/total*100:.1f}%)")
        print(f"Categories changed:    {self.stats['categories_changed']} ({self.stats['categories_changed']/total*100:.1f}%)")
        print("="*80)

    # ------------------------------------------------------------------ #
    #  RETRY FAILED QUEUE ITEMS                                           #
    # ------------------------------------------------------------------ #

    def retry_failed_urls(
        self,
        max_retry: int = 3,
        min_age_minutes: int = 30,
        batch_size: int = 50,
        max_workers: int = 4,
    ) -> Dict[str, int]:
        """
        Đọc crawl_queue tìm các URL status='failed' chưa vượt quá max_retry,
        đã chờ ít nhất min_age_minutes phút, rồi re-crawl lại bằng parallel workers.

        Returns dict: {attempted, saved, duplicates, still_failed}
        """
        if self.mongodb_handler.queue_collection is None:
            logger.warning("crawl_queue collection không khả dụng, bỏ qua retry.")
            return {}

        cutoff = datetime.now() - timedelta(minutes=min_age_minutes)

        query = {
            "status": "failed",
            "retry_count": {"$lt": max_retry},
            "$or": [
                {"last_attempt_at": {"$lt": cutoff}},
                {"last_attempt_at": {"$exists": False}},
            ],
        }

        items = list(
            self.mongodb_handler.queue_collection
            .find(query, {"url": 1, "source": 1})
            .sort("retry_count", 1)
            .limit(batch_size)
        )

        if not items:
            logger.info("✅ Không có URL nào cần retry.")
            return {"attempted": 0, "saved": 0, "duplicates": 0, "still_failed": 0}

        logger.info(f"🔄 Retry {len(items)} URL(s) (max_retry={max_retry}, min_age={min_age_minutes}m)...")

        stats = {"attempted": 0, "saved": 0, "duplicates": 0, "still_failed": 0}

        def _pick_scraper(url: str, source: str):
            s = (source or "").lower()
            if s in self.source_scrapers:
                return self.source_scrapers[s]
            for scraper in self.source_scrapers.values():
                domain = scraper.base_url.replace("https://", "").replace("http://", "")
                if domain in url:
                    return scraper
            return None

        def _retry_one(item):
            url = item["url"]
            scraper = _pick_scraper(url, item.get("source", ""))
            if scraper is None:
                logger.warning(f"  ⚠ Không nhận ra nguồn cho {url}, bỏ qua.")
                self.mongodb_handler.mark_queue_item(url, "failed", error="unknown_source")
                return "still_failed"

            article = self._scrape_and_process_article(url, scraper, save_to_db=True)
            if article:
                return "saved"
            # _scrape_and_process_article đã gọi mark_queue_item bên trong
            return "still_failed"

        from concurrent.futures import ThreadPoolExecutor, as_completed

        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            futures = {executor.submit(_retry_one, item): item["url"] for item in items}
            for future in as_completed(futures):
                stats["attempted"] += 1
                outcome = future.result()
                if outcome in stats:
                    stats[outcome] += 1
                else:
                    stats["still_failed"] += 1

        logger.info(
            f"🔄 Retry xong — attempted={stats['attempted']} "
            f"saved={stats['saved']} duplicates={stats['duplicates']} "
            f"still_failed={stats['still_failed']}"
        )
        return stats

    def crawl_dantri_parallel(self, categories: List[str] = None, limit_per_category: int = 20,
                             save_to_db: bool = True, max_workers: int = 5) -> List[NewsArticle]:
        """
        Crawl tin tức từ Dân Trí với PARALLEL PROCESSING để tăng tốc độ

        Args:
            categories: Danh sách chuyên mục cần crawl
            limit_per_category: Số bài tối đa mỗi chuyên mục
            save_to_db: Có lưu vào database không
            max_workers: Số threads xử lý đồng thời (mặc định 5)
        """
        if categories is None:
            categories = list(self.dantri_scraper.categories.keys())

        articles = []
        total_categories = len(categories)

        for i, category in enumerate(categories, 1):
            logger.info(f"[{i}/{total_categories}] Crawling Dantri category: {category} (parallel mode)")

            try:
                # Lấy danh sách URLs
                urls = self.dantri_scraper.get_category_articles(category, limit_per_category * 5)
                logger.info(f"Found {len(urls)} URLs for category {category}")
                self.mongodb_handler.enqueue_discovered_urls(urls, "dantri", category, "category_rss")

                # Process URLs in parallel
                successful_articles = []
                with ThreadPoolExecutor(max_workers=max_workers) as executor:
                    # Submit all tasks
                    future_to_url = {
                        executor.submit(self._scrape_and_process_article, url, self.dantri_scraper, save_to_db): url
                        for url in urls
                    }

                    # Collect results as they complete
                    for future in as_completed(future_to_url):
                        url = future_to_url[future]
                        try:
                            article = future.result()
                            if article:
                                successful_articles.append(article)

                                # Dừng khi đã đủ
                                if len(successful_articles) >= limit_per_category:
                                    # Cancel remaining tasks
                                    for f in future_to_url:
                                        f.cancel()
                                    break
                        except Exception as e:
                            logger.error(f"Error processing {url}: {e}")

                articles.extend(successful_articles)
                logger.info(f"✓ Category {category}: {len(successful_articles)} articles successfully processed")

            except Exception as e:
                logger.error(f"Error processing category {category}: {e}")
                continue

        logger.info(f"Dantri parallel crawling completed: {len(articles)} total articles")
        return articles

    def crawl_vnexpress_parallel(self, categories: List[str] = None, limit_per_category: int = 20,
                                save_to_db: bool = True, max_workers: int = 5) -> List[NewsArticle]:
        """
        Crawl tin tức từ VnExpress với PARALLEL PROCESSING
        """
        if categories is None:
            categories = list(self.vnexpress_scraper.categories.keys())

        articles = []
        total_categories = len(categories)

        for i, category in enumerate(categories, 1):
            logger.info(f"[{i}/{total_categories}] Crawling VnExpress category: {category} (parallel mode)")

            try:
                urls = self.vnexpress_scraper.get_category_articles(category, limit_per_category * 5)
                logger.info(f"Found {len(urls)} URLs for category {category}")
                self.mongodb_handler.enqueue_discovered_urls(urls, "vnexpress", category, "category_rss")

                successful_articles = []
                with ThreadPoolExecutor(max_workers=max_workers) as executor:
                    future_to_url = {
                        executor.submit(self._scrape_and_process_article, url, self.vnexpress_scraper, save_to_db): url
                        for url in urls
                    }

                    for future in as_completed(future_to_url):
                        url = future_to_url[future]
                        try:
                            article = future.result()
                            if article:
                                successful_articles.append(article)

                                if len(successful_articles) >= limit_per_category:
                                    for f in future_to_url:
                                        f.cancel()
                                    break
                        except Exception as e:
                            logger.error(f"Error processing {url}: {e}")

                articles.extend(successful_articles)
                logger.info(f"✓ Category {category}: {len(successful_articles)} articles successfully processed")

            except Exception as e:
                logger.error(f"Error processing VnExpress category {category}: {e}")
                continue

        logger.info(f"VnExpress parallel crawling completed: {len(articles)} total articles")
        return articles

    def crawl_vietnamnet_parallel(self, categories: List[str] = None, limit_per_category: int = 20,
                                  save_to_db: bool = True, max_workers: int = 5) -> List[NewsArticle]:
        """
        Crawl tin tức từ Vietnamnet với PARALLEL PROCESSING
        """
        if categories is None:
            categories = list(self.vietnamnet_scraper.categories.keys())

        articles = []
        total_categories = len(categories)

        for i, category in enumerate(categories, 1):
            logger.info(f"[{i}/{total_categories}] Crawling Vietnamnet category: {category} (parallel mode)")

            try:
                urls = self.vietnamnet_scraper.get_category_articles(category, limit_per_category * 5)
                logger.info(f"Found {len(urls)} URLs for category {category}")
                self.mongodb_handler.enqueue_discovered_urls(urls, "vietnamnet", category, "category_rss")

                successful_articles = []
                with ThreadPoolExecutor(max_workers=max_workers) as executor:
                    future_to_url = {
                        executor.submit(self._scrape_and_process_article, url, self.vietnamnet_scraper, save_to_db): url
                        for url in urls
                    }

                    for future in as_completed(future_to_url):
                        url = future_to_url[future]
                        try:
                            article = future.result()
                            if article:
                                successful_articles.append(article)

                                if len(successful_articles) >= limit_per_category:
                                    for f in future_to_url:
                                        f.cancel()
                                    break
                        except Exception as e:
                            logger.error(f"Error processing {url}: {e}")

                articles.extend(successful_articles)
                logger.info(f"✓ Category {category}: {len(successful_articles)} articles successfully processed")

            except Exception as e:
                logger.error(f"Error processing Vietnamnet category {category}: {e}")
                continue

        logger.info(f"Vietnamnet parallel crawling completed: {len(articles)} total articles")
        return articles

    def crawl_dantri(self, categories: List[str] = None, limit_per_category: int = 20,
                     save_to_db: bool = True) -> List[NewsArticle]:
        """Crawl tin tức từ Dân Trí và lưu vào MongoDB"""
        if categories is None:
            categories = list(self.dantri_scraper.categories.keys())  # Lấy TẤT CẢ chuyên mục
        
        articles = []
        total_categories = len(categories)
        
        for i, category in enumerate(categories, 1):
            logger.info(f"[{i}/{total_categories}] Crawling Dantri category: {category}")
            
            try:
                urls = self.dantri_scraper.get_category_articles(category, limit_per_category * 5)  # Lấy nhiều URL hơn để bù duplicate/reject
                logger.info(f"Found {len(urls)} URLs for category {category}")
                self.mongodb_handler.enqueue_discovered_urls(urls, "dantri", category, "category_rss")
                
                successful_articles = 0
                category_articles = []
                
                for j, url in enumerate(urls, 1):
                    logger.info(f"  [{j}/{len(urls)}] Processing: {url}")
                    
                    article = self.dantri_scraper.scrape_article(url)
                    # if article and article.title:
                    #     articles.append(article)
                    #     category_articles.append(article)
                    #     successful_articles += 1
                    #     logger.info(f"  ✓ Added: {article.title[:50]}...")
                        
                    #     # Dừng khi đã đủ số lượng bài báo cho chuyên mục này
                    #     if successful_articles >= limit_per_category:
                    #         break
                    # else:
                    #     logger.warning(f"  ✗ Failed to scrape: {url}")

                    if article and article.title:
                    # ⭐ SỬA: Dùng process_article_enhanced() thay vì lưu trực tiếp
                        if save_to_db:
                            result = self.process_article_enhanced(article)
                        
                            if result['success']:
                                articles.append(article)
                                successful_articles += 1
                                self.mongodb_handler.mark_queue_item(url, article.crawl_status, article.id)
                                logger.info(f"  ✓ Processed and saved: {article.title[:50]}...")
                            else:
                                queue_status = "duplicate" if result['action'] in {"rejected_duplicate", "rejected_save_failed"} else "failed"
                                self.mongodb_handler.mark_queue_item(url, queue_status, error=result['action'])
                                logger.warning(f"  ✗ Rejected: {result['action']}")
                        else:
                            # Không save, chỉ thêm vào list
                            articles.append(article)
                            successful_articles += 1
                        
                        # Dừng khi đủ
                        if successful_articles >= limit_per_category:
                            break
                    else:
                        self.mongodb_handler.mark_queue_item(url, "failed", error="scrape_failed")
                        logger.warning(f"  ✗ Failed to scrape: {url}")
                    
                    # Delay ngẫu nhiên để tránh quá tải
                    time.sleep(random.uniform(1, 3))
                
                # Lưu batch articles của category này vào MongoDB
                if save_to_db and category_articles:
                    save_result = self.mongodb_handler.save_articles_batch(category_articles)
                    logger.info(f"MongoDB save result for {category}: {save_result}")
                
                logger.info(f"✓ Category {category}: {successful_articles}/{len(urls)} articles successfully scraped")
                
            except Exception as e:
                logger.error(f"Error processing category {category}: {e}")
                continue
        
        logger.info(f"Dantri crawling completed: {len(articles)} total articles")
        return articles
    
    def crawl_vnexpress(self, categories: List[str] = None, limit_per_category: int = 20,
                       save_to_db: bool = True) -> List[NewsArticle]:
        """Crawl tin tức từ VnExpress và lưu vào MongoDB"""
        if categories is None:
            categories = list(self.vnexpress_scraper.categories.keys())  # Lấy TẤT CẢ chuyên mục
        
        articles = []
        total_categories = len(categories)
        
        for i, category in enumerate(categories, 1):
            logger.info(f"[{i}/{total_categories}] Crawling VnExpress category: {category}")
            
            try:
                urls = self.vnexpress_scraper.get_category_articles(category, limit_per_category * 5)
                logger.info(f"Found {len(urls)} URLs for category {category}")
                self.mongodb_handler.enqueue_discovered_urls(urls, "vnexpress", category, "category_rss")
                
                successful_articles = 0
                category_articles = []
                
                for j, url in enumerate(urls, 1):
                    logger.info(f"  [{j}/{len(urls)}] Processing: {url}")
                    
                    article = self.vnexpress_scraper.scrape_article(url)
                    # if article and article.title:
                    #     articles.append(article)
                    #     category_articles.append(article)
                    #     successful_articles += 1
                    #     logger.info(f"  ✓ Added: {article.title[:50]}...")
                        
                    #     if successful_articles >= limit_per_category:
                    #         break
                    # else:
                    #     logger.warning(f"  ✗ Failed to scrape: {url}")

                    if article and article.title:
                    # ⭐ SỬA: Dùng process_article_enhanced()
                        if save_to_db:
                            result = self.process_article_enhanced(article)
                            
                            if result['success']:
                                articles.append(article)
                                successful_articles += 1
                                self.mongodb_handler.mark_queue_item(url, article.crawl_status, article.id)
                                logger.info(f"  ✓ Processed and saved: {article.title[:50]}...")
                            else:
                                queue_status = "duplicate" if result['action'] in {"rejected_duplicate", "rejected_save_failed"} else "failed"
                                self.mongodb_handler.mark_queue_item(url, queue_status, error=result['action'])
                                logger.warning(f"  ✗ Rejected: {result['action']}")
                        else:
                            articles.append(article)
                            successful_articles += 1
                        
                        if successful_articles >= limit_per_category:
                            break
                    else:
                        self.mongodb_handler.mark_queue_item(url, "failed", error="scrape_failed")
                        logger.warning(f"  ✗ Failed to scrape: {url}")
                    
                    time.sleep(random.uniform(0.5, 2))
                
                # Lưu batch articles của category này vào MongoDB
                if save_to_db and category_articles:
                    save_result = self.mongodb_handler.save_articles_batch(category_articles)
                    logger.info(f"MongoDB save result for {category}: {save_result}")
                
                logger.info(f"✓ Category {category}: {successful_articles}/{len(urls)} articles successfully scraped")
                
            except Exception as e:
                logger.error(f"Error processing VnExpress category {category}: {e}")
                continue
        
        logger.info(f"VnExpress crawling completed: {len(articles)} total articles")
        return articles

    def crawl_vietnamnet(self, categories: List[str] = None, limit_per_category: int = 20,
                         save_to_db: bool = True) -> List[NewsArticle]:
        """Crawl tin tức từ Vietnamnet và lưu vào MongoDB"""
        if categories is None:
            categories = list(self.vietnamnet_scraper.categories.keys())

        articles = []
        total_categories = len(categories)

        for i, category in enumerate(categories, 1):
            logger.info(f"[{i}/{total_categories}] Crawling Vietnamnet category: {category}")

            try:
                urls = self.vietnamnet_scraper.get_category_articles(category, limit_per_category * 5)
                logger.info(f"Found {len(urls)} URLs for category {category}")
                self.mongodb_handler.enqueue_discovered_urls(urls, "vietnamnet", category, "category_rss")

                successful_articles = 0

                for j, url in enumerate(urls, 1):
                    logger.info(f"  [{j}/{len(urls)}] Processing: {url}")

                    article = self.vietnamnet_scraper.scrape_article(url)

                    if article and article.title:
                        if save_to_db:
                            result = self.process_article_enhanced(article)

                            if result['success']:
                                articles.append(article)
                                successful_articles += 1
                                self.mongodb_handler.mark_queue_item(url, article.crawl_status, article.id)
                                logger.info(f"  ✓ Processed and saved: {article.title[:50]}...")
                            else:
                                queue_status = "duplicate" if result['action'] in {"rejected_duplicate", "rejected_save_failed"} else "failed"
                                self.mongodb_handler.mark_queue_item(url, queue_status, error=result['action'])
                                logger.warning(f"  ✗ Rejected: {result['action']}")
                        else:
                            articles.append(article)
                            successful_articles += 1

                        if successful_articles >= limit_per_category:
                            break
                    else:
                        self.mongodb_handler.mark_queue_item(url, "failed", error="scrape_failed")
                        logger.warning(f"  ✗ Failed to scrape: {url}")

                    time.sleep(random.uniform(0.5, 2))

                logger.info(f"✓ Category {category}: {successful_articles}/{len(urls)} articles successfully scraped")

            except Exception as e:
                logger.error(f"Error processing Vietnamnet category {category}: {e}")
                continue

        logger.info(f"Vietnamnet crawling completed: {len(articles)} total articles")
        return articles

    def crawl_source_parallel(self, source_key: str, categories: List[str] = None,
                              limit_per_category: int = 20, save_to_db: bool = True,
                              max_workers: int = 5) -> List[NewsArticle]:
        """Crawl một source bất kỳ trong source_scrapers bằng parallel workers."""
        scraper = self.source_scrapers.get(source_key)
        if scraper is None:
            logger.warning(f"Unknown source: {source_key}")
            return []

        if categories is None:
            categories = list(scraper.categories.keys())

        articles = []
        total_categories = len(categories)

        for i, category in enumerate(categories, 1):
            logger.info(f"[{i}/{total_categories}] Crawling {scraper.display_name if hasattr(scraper, 'display_name') else source_key} category: {category} (parallel mode)")

            try:
                urls = scraper.get_category_articles(category, limit_per_category * 5)
                logger.info(f"Found {len(urls)} URLs for category {category}")
                self.mongodb_handler.enqueue_discovered_urls(urls, source_key, category, "category_rss")

                successful_articles = []
                with ThreadPoolExecutor(max_workers=max_workers) as executor:
                    future_to_url = {
                        executor.submit(self._scrape_and_process_article, url, scraper, save_to_db): url
                        for url in urls
                    }

                    for future in as_completed(future_to_url):
                        url = future_to_url[future]
                        try:
                            article = future.result()
                            if article:
                                successful_articles.append(article)
                                if len(successful_articles) >= limit_per_category:
                                    for f in future_to_url:
                                        f.cancel()
                                    break
                        except Exception as e:
                            logger.error(f"Error processing {url}: {e}")

                articles.extend(successful_articles)
                logger.info(f"✓ Category {category}: {len(successful_articles)} articles successfully processed")

            except Exception as e:
                logger.error(f"Error processing {source_key} category {category}: {e}")
                continue

        logger.info(f"{source_key} parallel crawling completed: {len(articles)} total articles")
        return articles

    def crawl_source(self, source_key: str, categories: List[str] = None,
                     limit_per_category: int = 20, save_to_db: bool = True) -> List[NewsArticle]:
        """Crawl tuần tự một source bất kỳ trong source_scrapers."""
        scraper = self.source_scrapers.get(source_key)
        if scraper is None:
            logger.warning(f"Unknown source: {source_key}")
            return []

        if categories is None:
            categories = list(scraper.categories.keys())

        articles = []
        total_categories = len(categories)

        for i, category in enumerate(categories, 1):
            logger.info(f"[{i}/{total_categories}] Crawling {scraper.display_name if hasattr(scraper, 'display_name') else source_key} category: {category}")

            try:
                urls = scraper.get_category_articles(category, limit_per_category * 5)
                logger.info(f"Found {len(urls)} URLs for category {category}")
                self.mongodb_handler.enqueue_discovered_urls(urls, source_key, category, "category_rss")

                successful_articles = 0
                for j, url in enumerate(urls, 1):
                    logger.info(f"  [{j}/{len(urls)}] Processing: {url}")
                    article = scraper.scrape_article(url)

                    if article and article.title:
                        if save_to_db:
                            result = self.process_article_enhanced(article)
                            if result['success']:
                                articles.append(article)
                                successful_articles += 1
                                self.mongodb_handler.mark_queue_item(url, article.crawl_status, article.id)
                                logger.info(f"  ✓ Processed and saved: {article.title[:50]}...")
                            else:
                                queue_status = "duplicate" if result['action'] in {"rejected_duplicate", "rejected_save_failed"} else "failed"
                                self.mongodb_handler.mark_queue_item(url, queue_status, error=result['action'])
                                logger.warning(f"  ✗ Rejected: {result['action']}")
                        else:
                            articles.append(article)
                            successful_articles += 1

                        if successful_articles >= limit_per_category:
                            break
                    else:
                        self.mongodb_handler.mark_queue_item(url, "failed", error="scrape_failed")
                        logger.warning(f"  ✗ Failed to scrape: {url}")

                    time.sleep(random.uniform(0.5, 2))

                logger.info(f"✓ Category {category}: {successful_articles}/{len(urls)} articles successfully scraped")

            except Exception as e:
                logger.error(f"Error processing {source_key} category {category}: {e}")
                continue

        logger.info(f"{source_key} crawling completed: {len(articles)} total articles")
        return articles

    def _categories_for_mode(self, source_key: str, mode: str) -> Optional[List[str]]:
        if mode in {"3", "9"}:
            return None

        test_categories = {
            "dantri": ["xa-hoi", "kinh-doanh", "the-thao"],
            "vnexpress": ["thoi-su", "kinh-doanh", "the-thao"],
            "vietnamnet": ["thoi-su", "kinh-doanh", "the-thao"],
            "tuoitre": ["thoi-su", "kinh-doanh", "the-thao"],
            "thanhnien": ["thoi-su", "kinh-te", "the-thao"],
        }
        medium_categories = {
            "dantri": ["xa-hoi", "kinh-doanh", "the-gioi", "the-thao", "giai-tri", "suc-khoe", "giao-duc", "phap-luat"],
            "vnexpress": ["thoi-su", "kinh-doanh", "the-gioi", "the-thao", "giai-tri", "suc-khoe", "giao-duc", "phap-luat"],
            "vietnamnet": ["thoi-su", "kinh-doanh", "the-gioi", "the-thao", "giai-tri", "suc-khoe", "giao-duc", "phap-luat"],
            "tuoitre": ["thoi-su", "kinh-doanh", "the-gioi", "the-thao", "giai-tri", "suc-khoe", "giao-duc", "phap-luat"],
            "thanhnien": ["thoi-su", "kinh-te", "the-gioi", "the-thao", "giai-tri", "suc-khoe", "giao-duc", "phap-luat"],
        }

        if mode in {"1", "7"}:
            return test_categories.get(source_key)
        return medium_categories.get(source_key)

    def crawl_selected_source(self, source_key: str, mode: str = "8",
                              save_to_db: bool = True) -> List[NewsArticle]:
        """Crawl đúng một nguồn do admin chọn từ CrawlerSource."""
        source_key = (source_key or "").strip().lower()
        if source_key not in self.source_scrapers:
            logger.warning(f"Unknown or unsupported selected source: {source_key}")
            return []

        is_parallel = mode not in {"1", "2", "3"}
        limit_per_category = 5 if mode in {"1", "7"} else 15 if mode in {"3", "9"} else 10
        categories = self._categories_for_mode(source_key, mode)

        logger.info("=" * 80)
        logger.info(f"ADMIN SELECTED SOURCE: {source_key}")
        logger.info(f"Mode={mode} parallel={is_parallel} limit_per_category={limit_per_category}")
        logger.info("=" * 80)

        if source_key == "dantri":
            return self.crawl_dantri_parallel(categories, limit_per_category, save_to_db, 5) if is_parallel else self.crawl_dantri(categories, limit_per_category, save_to_db)
        if source_key == "vnexpress":
            return self.crawl_vnexpress_parallel(categories, limit_per_category, save_to_db, 5) if is_parallel else self.crawl_vnexpress(categories, limit_per_category, save_to_db)
        if source_key == "vietnamnet":
            return self.crawl_vietnamnet_parallel(categories, limit_per_category, save_to_db, 5) if is_parallel else self.crawl_vietnamnet(categories, limit_per_category, save_to_db)

        return self.crawl_source_parallel(source_key, categories, limit_per_category, save_to_db, 5) if is_parallel else self.crawl_source(source_key, categories, limit_per_category, save_to_db)
    
    def crawl_all_comprehensive(self, dantri_categories: List[str] = None, vnexpress_categories: List[str] = None,
                               vietnamnet_categories: List[str] = None, tuoitre_categories: List[str] = None,
                               thanhnien_categories: List[str] = None, limit_per_category: int = 15,
                               save_to_db: bool = True) -> List[NewsArticle]:
        """Crawl toàn diện từ nhiều nguồn với tất cả chuyên mục và lưu vào MongoDB"""
        logger.info("=== STARTING COMPREHENSIVE NEWS CRAWLING WITH MONGODB ===")
        
        all_articles = []
        
        # Nếu không chỉ định categories thì lấy tất cả
        if dantri_categories is None:
            dantri_categories = list(self.dantri_scraper.categories.keys())
        if vnexpress_categories is None:
            vnexpress_categories = list(self.vnexpress_scraper.categories.keys())
        if vietnamnet_categories is None:
            vietnamnet_categories = list(self.vietnamnet_scraper.categories.keys())
        if tuoitre_categories is None:
            tuoitre_categories = list(self.tuoitre_scraper.categories.keys())
        if thanhnien_categories is None:
            thanhnien_categories = list(self.thanhnien_scraper.categories.keys())
        
        logger.info(f"Dantri categories to crawl: {len(dantri_categories)} - {dantri_categories}")
        logger.info(f"VnExpress categories to crawl: {len(vnexpress_categories)} - {vnexpress_categories}")
        logger.info(f"Vietnamnet categories to crawl: {len(vietnamnet_categories)} - {vietnamnet_categories}")
        logger.info(f"Tuổi Trẻ categories to crawl: {len(tuoitre_categories)} - {tuoitre_categories}")
        logger.info(f"Thanh Niên categories to crawl: {len(thanhnien_categories)} - {thanhnien_categories}")
        
        # Crawl Dantri
        logger.info("\n🔍 Starting Dantri crawling...")
        dantri_articles = self.crawl_dantri(dantri_categories, limit_per_category, save_to_db)
        all_articles.extend(dantri_articles)
        
        # Nghỉ giữa hai website
        logger.info("⏱️ Resting between websites...")
        time.sleep(5)
        
        # Crawl VnExpress
        logger.info("\n🔍 Starting VnExpress crawling...")
        vnexpress_articles = self.crawl_vnexpress(vnexpress_categories, limit_per_category, save_to_db)
        all_articles.extend(vnexpress_articles)

        logger.info("⏱️ Resting between websites...")
        time.sleep(5)

        # Crawl Vietnamnet
        logger.info("\n🔍 Starting Vietnamnet crawling...")
        vietnamnet_articles = self.crawl_vietnamnet(vietnamnet_categories, limit_per_category, save_to_db)
        all_articles.extend(vietnamnet_articles)

        logger.info("⏱️ Resting between websites...")
        time.sleep(5)

        logger.info("\n🔍 Starting Tuổi Trẻ crawling...")
        tuoitre_articles = self.crawl_source("tuoitre", tuoitre_categories, limit_per_category, save_to_db)
        all_articles.extend(tuoitre_articles)

        logger.info("⏱️ Resting between websites...")
        time.sleep(5)

        logger.info("\n🔍 Starting Thanh Niên crawling...")
        thanhnien_articles = self.crawl_source("thanhnien", thanhnien_categories, limit_per_category, save_to_db)
        all_articles.extend(thanhnien_articles)
        
        # Thống kê kết quả
        self._print_crawling_statistics(all_articles)
        
        # In thống kê MongoDB
        if save_to_db:
            self._print_mongodb_statistics()

        return all_articles

    def crawl_all_parallel(self, dantri_categories: List[str] = None, vnexpress_categories: List[str] = None,
                          vietnamnet_categories: List[str] = None, tuoitre_categories: List[str] = None,
                          thanhnien_categories: List[str] = None, limit_per_category: int = 15,
                          save_to_db: bool = True, max_workers: int = 5) -> List[NewsArticle]:
        """
        Crawl toàn diện từ cả hai nguồn với PARALLEL PROCESSING - TỐI ƯU HÓA TỐC ĐỘ

        Args:
            dantri_categories: Danh sách chuyên mục Dân Trí
            vnexpress_categories: Danh sách chuyên mục VnExpress
            vietnamnet_categories: Danh sách chuyên mục Vietnamnet
            tuoitre_categories: Danh sách chuyên mục Tuổi Trẻ
            thanhnien_categories: Danh sách chuyên mục Thanh Niên
            limit_per_category: Số bài tối đa mỗi chuyên mục
            save_to_db: Có lưu vào database không
            max_workers: Số threads xử lý đồng thời (mặc định 5)

        Returns:
            List các NewsArticle đã crawl

        Performance:
            - 3-5x nhanh hơn crawl_all_comprehensive() tuần tự
            - Sử dụng ThreadPoolExecutor để xử lý song song
            - Rate limiting tự động để tránh bị chặn
        """
        logger.info("=== STARTING PARALLEL COMPREHENSIVE NEWS CRAWLING ===")
        logger.info(f"⚡ Parallel mode with {max_workers} workers")

        all_articles = []

        # Nếu không chỉ định categories thì lấy tất cả
        if dantri_categories is None:
            dantri_categories = list(self.dantri_scraper.categories.keys())
        if vnexpress_categories is None:
            vnexpress_categories = list(self.vnexpress_scraper.categories.keys())
        if vietnamnet_categories is None:
            vietnamnet_categories = list(self.vietnamnet_scraper.categories.keys())
        if tuoitre_categories is None:
            tuoitre_categories = list(self.tuoitre_scraper.categories.keys())
        if thanhnien_categories is None:
            thanhnien_categories = list(self.thanhnien_scraper.categories.keys())

        logger.info(f"Dantri categories to crawl: {len(dantri_categories)} - {dantri_categories}")
        logger.info(f"VnExpress categories to crawl: {len(vnexpress_categories)} - {vnexpress_categories}")
        logger.info(f"Vietnamnet categories to crawl: {len(vietnamnet_categories)} - {vietnamnet_categories}")
        logger.info(f"Tuổi Trẻ categories to crawl: {len(tuoitre_categories)} - {tuoitre_categories}")
        logger.info(f"Thanh Niên categories to crawl: {len(thanhnien_categories)} - {thanhnien_categories}")

        # Crawl Dantri với parallel processing
        logger.info("\n🔍 Starting Dantri parallel crawling...")
        dantri_articles = self.crawl_dantri_parallel(dantri_categories, limit_per_category, save_to_db, max_workers)
        all_articles.extend(dantri_articles)

        # Nghỉ giữa hai website
        logger.info("⏱️ Resting between websites...")
        time.sleep(3)

        # Crawl VnExpress với parallel processing
        logger.info("\n🔍 Starting VnExpress parallel crawling...")
        vnexpress_articles = self.crawl_vnexpress_parallel(vnexpress_categories, limit_per_category, save_to_db, max_workers)
        all_articles.extend(vnexpress_articles)

        logger.info("⏱️ Resting between websites...")
        time.sleep(3)

        # Crawl Vietnamnet với parallel processing
        logger.info("\n🔍 Starting Vietnamnet parallel crawling...")
        vietnamnet_articles = self.crawl_vietnamnet_parallel(vietnamnet_categories, limit_per_category, save_to_db, max_workers)
        all_articles.extend(vietnamnet_articles)

        logger.info("⏱️ Resting between websites...")
        time.sleep(3)

        logger.info("\n🔍 Starting Tuổi Trẻ parallel crawling...")
        tuoitre_articles = self.crawl_source_parallel("tuoitre", tuoitre_categories, limit_per_category, save_to_db, max_workers)
        all_articles.extend(tuoitre_articles)

        logger.info("⏱️ Resting between websites...")
        time.sleep(3)

        logger.info("\n🔍 Starting Thanh Niên parallel crawling...")
        thanhnien_articles = self.crawl_source_parallel("thanhnien", thanhnien_categories, limit_per_category, save_to_db, max_workers)
        all_articles.extend(thanhnien_articles)

        # Thống kê kết quả
        self._print_crawling_statistics(all_articles)

        # In thống kê MongoDB
        if save_to_db:
            self._print_mongodb_statistics()

        # In thống kê enhanced features
        self.print_enhanced_statistics()

        return all_articles

    def _print_crawling_statistics(self, articles: List[NewsArticle]):
        """In thống kê chi tiết về kết quả crawling"""
        logger.info("\n" + "="*80)
        logger.info("📊 CRAWLING STATISTICS")
        logger.info("="*80)
        
        total = len(articles)
        source_counts = {}
        for article in articles:
            source_counts[article.source] = source_counts.get(article.source, 0) + 1
        
        logger.info(f"Total articles crawled: {total}")
        for source, count in sorted(source_counts.items()):
            logger.info(f"📰 {source} articles: {count}")

        if total == 0:
            logger.info("No articles crawled.")
            logger.info("="*80)
            return
        
        # Thống kê theo chuyên mục
        category_stats = {}
        for article in articles:
            cat = article.category or "Unknown"
            source = article.source
            key = f"{source}: {cat}"
            category_stats[key] = category_stats.get(key, 0) + 1
        
        logger.info("\n📋 Articles by category and source:")
        for cat, count in sorted(category_stats.items()):
            logger.info(f"  {cat}: {count} articles")
        
        # Thống kê chất lượng
        articles_with_content = len([a for a in articles if a.content and len(a.content) > 100])
        articles_with_summary = len([a for a in articles if a.summary])
        articles_with_author = len([a for a in articles if a.author])
        articles_with_image = len([a for a in articles if a.image_url])
        
        logger.info(f"\n📈 Content quality statistics:")
        logger.info(f"  Articles with full content: {articles_with_content}/{total} ({articles_with_content/total*100:.1f}%)")
        logger.info(f"  Articles with summary: {articles_with_summary}/{total} ({articles_with_summary/total*100:.1f}%)")
        logger.info(f"  Articles with author: {articles_with_author}/{total} ({articles_with_author/total*100:.1f}%)")
        logger.info(f"  Articles with image: {articles_with_image}/{total} ({articles_with_image/total*100:.1f}%)")
        
        logger.info("="*80)

        """In thống kê enhanced features"""
        total = self.stats['total_processed']
        
        if total == 0:
            logger.info("No articles processed yet")
            return
        
        print("\n" + "="*80)
        print("📊 ENHANCED CRAWLER STATISTICS")
        print("="*80)
        print(f"Total processed:       {total}")
        print(f"Successfully saved:    {self.stats['saved']} ({self.stats['saved']/total*100:.1f}%)")
        print(f"Rejected:              {self.stats['rejected']}")
        print()
        print(f"Summaries generated:   {self.stats['summaries_generated']} ({self.stats['summaries_generated']/total*100:.1f}%)")
        print(f"Duplicates found:      {self.stats['duplicates_found']} ({self.stats['duplicates_found']/total*100:.1f}%)")
        print(f"Categories changed:    {self.stats['categories_changed']} ({self.stats['categories_changed']/total*100:.1f}%)")
        print("="*80)
    
    def _print_mongodb_statistics(self):
        """In thống kê MongoDB"""
        try:
            stats = self.mongodb_handler.get_statistics()
            logger.info("\n" + "="*50)
            logger.info("🗄️  MONGODB STATISTICS")
            logger.info("="*50)
            logger.info(f"Total articles in database: {stats['total_articles']}")
            
            logger.info("\nBy source:")
            for source_stat in stats['by_source']:
                source = source_stat['_id']
                count = source_stat['count']
                categories = len(source_stat['categories'])
                logger.info(f"  {source}: {count} articles, {categories} categories")
            
            logger.info("\nBy category and source:")
            for cat_stat in stats['by_category']:
                source = cat_stat['_id']['source']
                category = cat_stat['_id']['category']
                count = cat_stat['count']
                logger.info(f"  {source} - {category}: {count} articles")
            
            logger.info("="*50)
        except Exception as e:
            logger.error(f"Error getting MongoDB statistics: {e}")
    
    def save_to_json_backup(self, articles: List[NewsArticle], filename: str = None):
        """Lưu dữ liệu backup vào file JSON (ngoài MongoDB)"""
        if filename is None:
            timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
            filename = f"news_backup_{timestamp}.json"

        def json_default(value):
            if isinstance(value, datetime):
                return value.isoformat()
            return str(value)
        
        # Tạo metadata
        metadata = {
            "backup_info": {
                "timestamp": datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
                "total_articles": len(articles),
                "sources": {
                    source: len([a for a in articles if a.source == source])
                    for source in sorted(set([a.source for a in articles if a.source]))
                },
                "categories": list(set([a.category for a in articles if a.category]))
            },
            "articles": [article.to_dict() for article in articles]
        }
        
        with open(filename, 'w', encoding='utf-8') as f:
            json.dump(metadata, f, ensure_ascii=False, indent=2, default=json_default)
        
        logger.info(f"💾 Saved backup {len(articles)} articles to {filename}")
        return filename
    
    def get_recent_articles_from_db(self, limit: int = 10, source: str = None) -> List[Dict]:
        """Lấy các bài báo mới nhất từ MongoDB"""
        return self.mongodb_handler.get_latest_articles(limit, source)
    
    def search_articles_in_db(self, keyword: str, limit: int = 20) -> List[Dict]:
        """Tìm kiếm bài báo trong MongoDB"""
        return self.mongodb_handler.search_articles(keyword, limit)
    
    def cleanup_old_articles(self, days: int = 30) -> int:
        """Xóa các bài báo cũ"""
        return self.mongodb_handler.cleanup_old_articles(days)
    
    def close_db_connection(self):
        """Đóng kết nối MongoDB"""
        self.mongodb_handler.close_connection()

def load_env_file(path: str = ".env") -> None:
    """Đọc .env thủ công — script này chạy độc lập (spawn từ crawlerManager.js hoặc chạy tay
    trực tiếp), không có sẵn python-dotenv nạp tự động như phía Node."""
    if not os.path.exists(path):
        return
    with open(path, "r", encoding="utf-8") as file:
        for raw_line in file:
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


# Example usage với MongoDB
if __name__ == "__main__":
    print("🚀 Starting Vietnamese News Crawler with MongoDB")
    print("="*60)

    # Chuỗi kết nối MongoDB — đọc từ biến môi trường MONGODB_URI (giống toàn bộ phần còn lại của
    # hệ thống), KHÔNG hardcode credential thật trong mã nguồn. crawlerManager.js đã tiêm sẵn
    # MONGODB_URI vào env của tiến trình con này; load_env_file() là lưới an toàn khi ai đó chạy
    # trực tiếp `python Crawformongo.py` từ terminal mà chưa export biến môi trường thủ công.
    load_env_file()
    MONGODB_CONNECTION = os.getenv("MONGODB_URI")
    if not MONGODB_CONNECTION:
        raise RuntimeError(
            "Thiếu MONGODB_URI — đặt trong file .env (cùng thư mục my-api/) hoặc export trước "
            "khi chạy script này."
        )
    try:
        # Tạo crawler với MongoDB
        crawler = NewsCrawler(MONGODB_CONNECTION)
        
        # Lựa chọn mode crawling
        print("\n📋 Choose crawling mode:")
        print("=" * 60)
        print("SEQUENTIAL MODES (slower, safer):")
        print("1. Test mode (few categories, 5 articles each)")
        print("2. Medium mode (more categories, 10 articles each)")
        print("3. Full comprehensive mode (all categories, 15 articles each)")
        print()
        print("⚡ PARALLEL MODES (3-5x faster):")
        print("7. Test mode PARALLEL (few categories, 5 articles each)")
        print("8. Medium mode PARALLEL (more categories, 10 articles each)")
        print("9. Full comprehensive mode PARALLEL (all categories, 15 articles each)")
        print()
        print("DATABASE OPERATIONS:")
        print("4. View database statistics only")
        print("5. Search articles in database")
        print("6. Get latest articles from database")
        print()
        print("MAINTENANCE:")
        print("r. Retry failed URLs in crawl_queue (max 3 attempts, wait 30m)")
        print("=" * 60)

        mode = input("\nEnter mode (1-9, r) [default: 8]: ").strip() or "8"
        
        if mode == "4":
            # Chỉ xem thống kê
            crawler._print_mongodb_statistics()
            
        elif mode == "5":
            # Tìm kiếm
            keyword = input("Enter search keyword: ").strip()
            if keyword:
                results = crawler.search_articles_in_db(keyword, 10)
                print(f"\n🔍 Found {len(results)} articles for '{keyword}':")
                for i, article in enumerate(results, 1):
                    print(f"\n--- Result {i} ---")
                    print(f"Source: {article['source']}")
                    print(f"Title: {article['title']}")
                    print(f"Category: {article.get('category', 'Unknown')}")
                    print(f"Date: {article.get('publish_date', 'Unknown')}")
                    print(f"URL: {article['url']}")
                    
        elif mode == "6":
            # Xem bài mới nhất
            count = int(input("How many latest articles? [default: 10]: ").strip() or "10")
            results = crawler.get_recent_articles_from_db(count)
            print(f"\n📰 Latest {len(results)} articles:")
            for i, article in enumerate(results, 1):
                print(f"\n--- Article {i} ---")
                print(f"Source: {article['source']}")
                print(f"Title: {article['title']}")
                print(f"Category: {article.get('category', 'Unknown')}")
                print(f"Crawl time: {article['crawl_timestamp']}")

        elif mode == "r":
            # Retry failed URLs
            print("\n🔄 Scanning crawl_queue for failed URLs...")
            retry_stats = crawler.retry_failed_urls(
                max_retry=3,
                min_age_minutes=30,
                batch_size=50,
                max_workers=4,
            )
            if retry_stats:
                print(f"\n📊 Retry results:")
                print(f"  Attempted  : {retry_stats.get('attempted', 0)}")
                print(f"  Saved      : {retry_stats.get('saved', 0)}")
                print(f"  Duplicates : {retry_stats.get('duplicates', 0)}")
                print(f"  Still failed: {retry_stats.get('still_failed', 0)}")

        else:
            selected_source_key = os.getenv("CRAWLER_SOURCE_KEY", "").strip().lower()
            if selected_source_key:
                articles = crawler.crawl_selected_source(
                    selected_source_key,
                    mode=mode,
                    save_to_db=True
                )
            # if mode == "1":
            #     # Test mode
            #     articles = crawler.crawl_all_comprehensive(
            #         dantri_categories=["xa-hoi", "kinh-doanh", "the-thao"], 
            #         vnexpress_categories=["thoi-su", "kinh-doanh", "the-thao"],
            #         limit_per_category=5,
            #         save_to_db=True
            #     )
            # elif mode == "3":
            #     # Full comprehensive mode
            #     articles = crawler.crawl_all_comprehensive(
            #         limit_per_category=15,
            #         save_to_db=True
            #     )
            # else:
            #     # Medium mode (default)
            #     popular_categories_dantri = [
            #         "xa-hoi", "kinh-doanh", "the-gioi", "the-thao", 
            #         "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
            #     ]
            #     popular_categories_vnexpress = [
            #         "thoi-su", "kinh-doanh", "the-gioi", "the-thao",
            #         "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
            #     ]
                
            #     articles = crawler.crawl_all_comprehensive(
            #         dantri_categories=popular_categories_dantri,
            #         vnexpress_categories=popular_categories_vnexpress,
            #         limit_per_category=10,
            #         save_to_db=True
            #     )
            

             # Crawling modes
            # SEQUENTIAL MODES (1-3)
            elif mode == "1":
                articles = crawler.crawl_all_comprehensive(
                    dantri_categories=["xa-hoi", "kinh-doanh", "the-thao"],
                    vnexpress_categories=["thoi-su", "kinh-doanh", "the-thao"],
                    vietnamnet_categories=["thoi-su", "kinh-doanh", "the-thao"],
                    tuoitre_categories=["thoi-su", "kinh-doanh", "the-thao"],
                    thanhnien_categories=["thoi-su", "kinh-te", "the-thao"],
                    limit_per_category=5,
                    save_to_db=True
                )
            elif mode == "3":
                articles = crawler.crawl_all_comprehensive(
                    limit_per_category=15,
                    save_to_db=True
                )
            elif mode == "2":
                # Medium mode (default)
                popular_categories_dantri = [
                    "xa-hoi", "kinh-doanh", "the-gioi", "the-thao",
                    "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
                ]
                popular_categories_vnexpress = [
                    "thoi-su", "kinh-doanh", "the-gioi", "the-thao",
                    "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
                ]
                popular_categories_vietnamnet = [
                    "thoi-su", "kinh-doanh", "the-gioi", "the-thao",
                    "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
                ]
                popular_categories_tuoitre = [
                    "thoi-su", "kinh-doanh", "the-gioi", "the-thao",
                    "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
                ]
                popular_categories_thanhnien = [
                    "thoi-su", "kinh-te", "the-gioi", "the-thao",
                    "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
                ]

                articles = crawler.crawl_all_comprehensive(
                    dantri_categories=popular_categories_dantri,
                    vnexpress_categories=popular_categories_vnexpress,
                    vietnamnet_categories=popular_categories_vietnamnet,
                    tuoitre_categories=popular_categories_tuoitre,
                    thanhnien_categories=popular_categories_thanhnien,
                    limit_per_category=10,
                    save_to_db=True
                )

            # ⚡ PARALLEL MODES (7-9) - 3-5x FASTER
            elif mode == "7":
                # Test mode PARALLEL
                articles = crawler.crawl_all_parallel(
                    dantri_categories=["xa-hoi", "kinh-doanh", "the-thao"],
                    vnexpress_categories=["thoi-su", "kinh-doanh", "the-thao"],
                    vietnamnet_categories=["thoi-su", "kinh-doanh", "the-thao"],
                    tuoitre_categories=["thoi-su", "kinh-doanh", "the-thao"],
                    thanhnien_categories=["thoi-su", "kinh-te", "the-thao"],
                    limit_per_category=5,
                    save_to_db=True,
                    max_workers=5
                )
            elif mode == "9":
                # Full comprehensive mode PARALLEL
                articles = crawler.crawl_all_parallel(
                    limit_per_category=15,
                    save_to_db=True,
                    max_workers=5
                )
            else:
                # Mode 8 - Medium mode PARALLEL (default)
                popular_categories_dantri = [
                    "xa-hoi", "kinh-doanh", "the-gioi", "the-thao",
                    "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
                ]
                popular_categories_vnexpress = [
                    "thoi-su", "kinh-doanh", "the-gioi", "the-thao",
                    "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
                ]
                popular_categories_vietnamnet = [
                    "thoi-su", "kinh-doanh", "the-gioi", "the-thao",
                    "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
                ]
                popular_categories_tuoitre = [
                    "thoi-su", "kinh-doanh", "the-gioi", "the-thao",
                    "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
                ]
                popular_categories_thanhnien = [
                    "thoi-su", "kinh-te", "the-gioi", "the-thao",
                    "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
                ]

                articles = crawler.crawl_all_parallel(
                    dantri_categories=popular_categories_dantri,
                    vnexpress_categories=popular_categories_vnexpress,
                    vietnamnet_categories=popular_categories_vietnamnet,
                    tuoitre_categories=popular_categories_tuoitre,
                    thanhnien_categories=popular_categories_thanhnien,
                    limit_per_category=10,
                    save_to_db=True,
                    max_workers=5
                )
            
            # ⭐ THÊM: Print enhanced statistics
            crawler.print_enhanced_statistics()
            
            # Tạo file backup JSON
            backup_file = crawler.save_to_json_backup(articles)
            
            print(f"\n✅ Crawling completed successfully!")
            print(f"📊 Total articles crawled: {len(articles)}")
            print(f"🗄️  Articles saved to MongoDB")
            print(f"💾 Backup saved to: {backup_file}")
            
            # Hiển thị một vài mẫu
            if articles:
                print(f"\n📰 Sample articles:")
                for i, article in enumerate(articles[:3], 1):
                    print(f"\n--- Sample {i} ---")
                    print(f"Source: {article.source}")
                    print(f"Category: {article.category}")
                    print(f"Title: {article.title}")
                    print(f"Summary: {article.summary[:100] + '...' if article.summary else 'No summary'}")
                    print(f"Content length: {len(article.content) if article.content else 0} characters")
                    print(f"Author: {article.author or 'Unknown'}")
                    print(f"Date: {article.publish_date or 'Unknown'}")
        
        # # Hiển thị thống kê MongoDB cuối cùng
        # print(f"\n📊 Final MongoDB Statistics:")
        # crawler._print_mongodb_statistics()
        # ⭐ THÊM: Print statistics ở cuối
        print(f"\n📊 Final Statistics:")
        crawler.print_enhanced_statistics()
        crawler._print_mongodb_statistics()
        
    except Exception as e:
        logger.error(f"❌ Main execution error: {e}")
        print(f"Error: {e}")
        
    finally:
        # Đóng kết nối database
        try:
            crawler.close_db_connection()
        except:
            pass
        
    print(f"\n🎉 Program completed!")
