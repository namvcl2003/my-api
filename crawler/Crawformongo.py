#crawler/Crawformongo.py 
import requests
from bs4 import BeautifulSoup
import json
import time
from datetime import datetime
from urllib.parse import urljoin, urlparse
import logging
import re
from typing import List, Dict, Optional
import hashlib
import random
from pymongo import MongoClient
from pymongo.errors import ConnectionFailure, DuplicateKeyError, BulkWriteError
import os
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import wraps
from collections import deque



# Thư viện cho summarization
import numpy as np
import networkx as nx
from sklearn.metrics.pairwise import cosine_similarity
from sklearn.feature_extraction.text import TfidfVectorizer

try:
    from underthesea import sent_tokenize, word_tokenize
    UNDERTHESEA_AVAILABLE = True
except ImportError:
    UNDERTHESEA_AVAILABLE = False
    logging.warning("underthesea not installed, using basic tokenization")

# Thiết lập logging
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)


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

class TextRankSummarizer:
    """
    Tóm tắt văn bản tự động bằng TextRank algorithm
    """
    
    def __init__(self):
        self.stopwords = self._load_vietnamese_stopwords()
    
    def summarize(self, text: str, max_sentences: int = 2, max_length: int = 300) -> Optional[str]:
        """
        Tóm tắt văn bản
        
        Args:
            text: Văn bản gốc
            max_sentences: Số câu tối đa trong tóm tắt
            max_length: Độ dài tối đa (chars)
            
        Returns:
            Bản tóm tắt hoặc None
        """
        if not text or len(text) < 100:
            return text
        
        try:
            # 1. Tách câu
            sentences = self._split_sentences(text)
            
            if len(sentences) <= max_sentences:
                return text
            
            # 2. Làm sạch câu
            clean_sentences = [self._clean_text(s) for s in sentences]
            
            # 3. TF-IDF vectorization
            try:
                vectorizer = TfidfVectorizer(
                    max_features=500,
                    ngram_range=(1, 2),
                    min_df=1
                )
                tfidf_matrix = vectorizer.fit_transform(clean_sentences)
            except:
                return self._simple_summarize(text, max_sentences)
            
            # 4. Similarity matrix
            similarity_matrix = cosine_similarity(tfidf_matrix)
            
            # 5. PageRank
            try:
                nx_graph = nx.from_numpy_array(similarity_matrix)
                scores = nx.pagerank(nx_graph, max_iter=100)
            except:
                return self._simple_summarize(text, max_sentences)
            
            # 6. Rank sentences
            ranked = sorted(
                ((scores[i], i, s) for i, s in enumerate(sentences)),
                reverse=True
            )
            
            # 7. Select top N và sort by position
            top_sentences = sorted(ranked[:max_sentences], key=lambda x: x[1])
            
            # 8. Join
            summary = ' '.join([s[2] for s in top_sentences])
            
            # 9. Trim to max_length
            if len(summary) > max_length:
                summary = summary[:max_length] + '...'
            
            return summary
            
        except Exception as e:
            logger.warning(f"TextRank failed: {e}, using fallback")
            return self._simple_summarize(text, max_sentences)
    
    def _simple_summarize(self, text: str, num_sentences: int) -> str:
        """Fallback: Take first N sentences"""
        sentences = self._split_sentences(text)
        
        if len(sentences) <= num_sentences:
            return text
        
        summary = '. '.join(sentences[:num_sentences])
        if not summary.endswith('.'):
            summary += '.'
        
        return summary
    
    def _split_sentences(self, text: str) -> List[str]:
        """Split text into sentences"""
        if UNDERTHESEA_AVAILABLE:
            try:
                sentences = sent_tokenize(text)
                return [s.strip() for s in sentences if len(s.strip()) > 10]
            except:
                pass
        
        # Fallback: regex
        sentences = re.split(r'[.!?]\s+', text)
        return [s.strip() for s in sentences if len(s.strip()) > 10]
    
    def _clean_text(self, text: str) -> str:
        """Clean text for processing"""
        text = text.lower()
        text = re.sub(r'[^\w\sÀ-ỹ]', ' ', text)
        text = re.sub(r'\s+', ' ', text)
        
        if UNDERTHESEA_AVAILABLE:
            try:
                words = word_tokenize(text)
                words = [w for w in words if w not in self.stopwords]
                text = ' '.join(words)
            except:
                pass
        
        return text.strip()
    
    def _load_vietnamese_stopwords(self) -> set:
        """Load Vietnamese stopwords"""
        return {
            'là', 'và', 'của', 'có', 'được', 'đã', 'từ', 'trong', 'cho',
            'với', 'một', 'các', 'này', 'để', 'những', 'hay', 'hoặc',
            'về', 'tại', 'theo', 'như', 'khi', 'nếu', 'thì', 'sẽ', 'đang',
            'bởi', 'vào', 'lại', 'còn', 'cũng', 'đến', 'sau', 'trước',
            'rằng', 'việc', 'người', 'năm', 'ngày', 'lần', 'nơi', 'đây',
            'đó', 'ở', 'nào', 'gì', 'ai', 'đâu', 'sao', 'bao', 'nhiều'
        }


# ============================================================================
# DUPLICATE DETECTOR
# ============================================================================

class DuplicateDetector:
    """
    Phát hiện bài báo trùng lặp
    """
    
    def __init__(self, collection):
        self.collection = collection
    
    def is_duplicate(self, article, similarity_threshold: float = 0.85) -> Dict:
        """
        Kiểm tra bài viết có trùng lặp không
        
        Returns:
            {
                'is_duplicate': bool,
                'reason': str,
                'similar_article': dict or None
            }
        """
        # 1. Check exact URL
        if self._check_url_duplicate(article.url):
            return {
                'is_duplicate': True,
                'reason': 'Exact URL match',
                'similar_article': None
            }
        
        # 2. Check content hash
        content_hash = self._calculate_content_hash(article.content)
        hash_duplicate = self._check_hash_duplicate(content_hash)
        if hash_duplicate:
            return {
                'is_duplicate': True,
                'reason': 'Exact content match (hash)',
                'similar_article': hash_duplicate
            }
        
        # 3. Check title + content similarity (for same event, different sources)
        from difflib import SequenceMatcher
        from datetime import timedelta
        
        try:
            # Parse publish date
            pub_date = datetime.fromisoformat(article.publish_date) if article.publish_date else datetime.now()
        except:
            pub_date = datetime.now()
        
        # Query candidates (same category, same day ±1)
        query = {
            'category': article.category,
            'publish_date': {
                '$gte': (pub_date - timedelta(days=1)).isoformat(),
                '$lte': (pub_date + timedelta(days=1)).isoformat()
            },
            'source': {'$ne': article.source}
        }
        
        candidates = self.collection.find(query).limit(20)
        
        for candidate in candidates:
            title_sim = SequenceMatcher(None, 
                                       article.title.lower(), 
                                       candidate.get('title', '').lower()).ratio()
            
            if title_sim > 0.75:  # High title similarity
                # Verify with content
                content_sim = SequenceMatcher(None,
                                            article.content[:1000].lower(),
                                            candidate.get('content', '')[:1000].lower()).ratio()
                
                if content_sim > similarity_threshold:
                    return {
                        'is_duplicate': True,
                        'reason': f'Similar content: {content_sim:.2%}',
                        'similar_article': candidate
                    }
        
        return {
            'is_duplicate': False,
            'reason': 'Unique content',
            'similar_article': None
        }
    
    def _check_url_duplicate(self, url: str) -> bool:
        existing = self.collection.find_one({'url': url})
        return existing is not None
    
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

class CategoryClassifier:
    """
    Tự động phân loại bài viết vào categories mới
    """
    
    def __init__(self):
        # Định nghĩa categories mới
        self.new_categories = {
            'Thời sự': {
                'keywords': [
                    'chính phủ', 'quốc hội', 'thủ tướng', 'bộ trưởng',
                    'chính sách', 'luật', 'nghị định', 'quyết định',
                    'địa phương', 'tỉnh', 'thành phố', 'hội nghị',
                    'họp báo', 'tuyên bố', 'khai mạc', 'bế mạc',
                    'ban hành', 'công bố'
                ],
                'mapped_from': ['Xã hội', 'Thời sự', 'Chính trị']
            },
            'Kinh tế': {
                'keywords': [
                    'kinh doanh', 'đầu tư', 'chứng khoán', 'ngân hàng',
                    'tài chính', 'doanh nghiệp', 'thị trường', 'GDP',
                    'lạm phát', 'tăng trưởng', 'xuất khẩu', 'nhập khẩu',
                    'giá cả', 'tiền tệ', 'cổ phiếu', 'bất động sản',
                    'thuế', 'lợi nhuận', 'doanh thu'
                ],
                'mapped_from': ['Kinh doanh', 'Kinh tế', 'Tài chính', 'Bất động sản']
            },
            'Công nghệ': {
                'keywords': [
                    'công nghệ', 'điện thoại', 'smartphone', 'laptop',
                    'máy tính', 'phần mềm', 'ứng dụng', 'internet',
                    'AI', 'trí tuệ nhân tạo', 'blockchain', 'bitcoin',
                    'iPhone', 'Samsung', 'Google', 'Facebook', 'startup',
                    'gaming', 'game', 'esports', 'điện tử', 'chip'
                ],
                'mapped_from': ['Công nghệ', 'Số hóa', 'Game', 'Khoa học']
            },
            'Thể thao': {
                'keywords': [
                    'bóng đá', 'football', 'World Cup', 'SEA Games',
                    'Olympic', 'tennis', 'cầu lông', 'võ thuật',
                    'đội tuyển', 'huấn luyện viên', 'cầu thủ',
                    'giải đấu', 'trận đấu', 'tỷ số', 'bàn thắng',
                    'thể hình', 'marathon', 'Quang Hải', 'Văn Toàn'
                ],
                'mapped_from': ['Thể thao', 'Bóng đá']
            },
            'Giải trí': {
                'keywords': [
                    'điện ảnh', 'phim', 'ca sĩ', 'nhạc sĩ', 'nghệ sĩ',
                    'diễn viên', 'show', 'concert', 'liveshow',
                    'âm nhạc', 'MV', 'album', 'giải thưởng',
                    'Hollywood', 'Oscar', 'sao Việt', 'showbiz',
                    'thời trang', 'làm đẹp', 'beauty'
                ],
                'mapped_from': ['Giải trí', 'Văn hóa', 'Âm nhạc', 'Điện ảnh']
            },
            'Sức khỏe': {
                'keywords': [
                    'sức khỏe', 'bệnh', 'y tế', 'bác sĩ', 'bệnh viện',
                    'thuốc', 'chữa trị', 'phòng ngừa', 'tiêm chủng',
                    'covid', 'corona', 'virus', 'dịch bệnh',
                    'dinh dưỡng', 'tập luyện', 'yoga', 'fitness',
                    'ung thư', 'tim mạch', 'tiểu đường'
                ],
                'mapped_from': ['Sức khỏe', 'Y tế', 'Đời sống']
            },
            'Giáo dục': {
                'keywords': [
                    'giáo dục', 'học sinh', 'sinh viên', 'trường học',
                    'đại học', 'cao đẳng', 'thi', 'điểm thi', 'tuyển sinh',
                    'THPT', 'THCS', 'tiểu học', 'mầm non', 'giáo viên',
                    'học bổng', 'du học', 'chương trình đào tạo'
                ],
                'mapped_from': ['Giáo dục', 'Đào tạo']
            },
            'Pháp luật': {
                'keywords': [
                    'pháp luật', 'tòa án', 'kiện', 'xét xử', 'bị cáo',
                    'luật sư', 'công an', 'cảnh sát', 'bắt giữ',
                    'truy tố', 'án tù', 'phạt', 'vi phạm', 'tội phạm',
                    'tham nhũng', 'buôn lậu', 'ma túy', 'trộm cắp'
                ],
                'mapped_from': ['Pháp luật', 'An ninh', 'Tư pháp']
            },
            'Du lịch': {
                'keywords': [
                    'du lịch', 'khách sạn', 'resort', 'điểm đến',
                    'danh lam', 'thắng cảnh', 'di tích', 'tour',
                    'visa', 'hộ chiếu', 'máy bay', 'vé', 'đặt phòng',
                    'Đà Nẵng', 'Phú Quốc', 'Hạ Long', 'Sapa'
                ],
                'mapped_from': ['Du lịch', 'Ẩm thực']
            },
            'Quốc tế': {
                'keywords': [
                    'quốc tế', 'thế giới', 'nước ngoài', 'Mỹ', 'Trung Quốc',
                    'Nhật Bản', 'Hàn Quốc', 'Nga', 'Ukraine', 'EU',
                    'NATO', 'LHQ', 'tổng thống', 'ngoại giao',
                    'chiến tranh', 'xung đột', 'hội nghị quốc tế'
                ],
                'mapped_from': ['Thế giới', 'Quốc tế']
            },
            'Khác': {
                'keywords': [],
                'mapped_from': ['Khác', 'Tổng hợp']
            }
        }
        
        # Build mapping
        self.category_mapping = {}
        for new_cat, config in self.new_categories.items():
            for old_cat in config['mapped_from']:
                self.category_mapping[old_cat] = new_cat
    
    def classify(self, article, use_content: bool = True) -> Dict:
        """
        Phân loại bài viết
        
        Returns:
            {
                'category': str,
                'confidence': float,
                'method': str
            }
        """
        # Method 1: Direct mapping
        if article.category in self.category_mapping:
            mapped_category = self.category_mapping[article.category]
            
            if not use_content:
                return {
                    'category': mapped_category,
                    'confidence': 0.8,
                    'method': 'direct_mapping'
                }
            
            # Verify with content
            content_result = self._analyze_content(article.title, article.content)
            
            if content_result['category'] == mapped_category:
                return {
                    'category': mapped_category,
                    'confidence': 0.95,
                    'method': 'mapping_verified'
                }
            
            if content_result['confidence'] > 0.7:
                return content_result
            
            return {
                'category': mapped_category,
                'confidence': 0.7,
                'method': 'mapping'
            }
        
        # Method 2: Content-based
        if use_content:
            result = self._analyze_content(article.title, article.content)
            if result['confidence'] >= 0.3:
                return result
        
        # Fallback
        return {
            'category': 'Khác',
            'confidence': 0.3,
            'method': 'fallback'
        }
    
    def _analyze_content(self, title: str, content: str) -> Dict:
        """Analyze content to determine category"""
        text = f"{title} {title} {title} {content}"
        text = text.lower()
        
        if UNDERTHESEA_AVAILABLE:
            try:
                tokens = word_tokenize(text)
            except:
                tokens = text.split()
        else:
            tokens = text.split()
        
        scores = {}
        for category, config in self.new_categories.items():
            score = 0
            for keyword in config['keywords']:
                count = tokens.count(keyword.lower())
                if ' ' in keyword:
                    count += text.count(keyword.lower())
                score += count
            scores[category] = score
        
        if not scores or max(scores.values()) == 0:
            return {
                'category': 'Khác',
                'confidence': 0.2,
                'method': 'content_analysis_no_match'
            }
        
        best_category = max(scores, key=scores.get)
        best_score = scores[best_category]
        total_score = sum(scores.values())
        
        confidence = best_score / total_score if total_score > 0 else 0.0
        confidence = 0.5 + (confidence * 0.45)
        
        return {
            'category': best_category,
            'confidence': confidence,
            'method': 'content_analysis'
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
        self.author = ""
        self.publish_date = ""
        self.category = ""
        self.tags = []
        self.image_url = ""
        self.view_count = 0  # ✅ Đổi từ "" sang 0 (Number thay vì String)
        self.crawl_timestamp = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    # NEW FIELDS
        self.content_hash = ""
        self.original_category = ""
        self.classification_confidence = 0.0
        self.classification_method = ""
    def to_dict(self) -> Dict:
        """Chuyển đổi object thành dictionary cho MongoDB"""
        return {
            "_id": self.id,  # MongoDB sẽ sử dụng field này làm primary key
            "url": self.url,
            "source": self.source,
            "title": self.title,
            "summary": self.summary,
            "content": self.content,
            "author": self.author,
            "publish_date": self.publish_date,
            "category": self.category,
            "tags": self.tags,
            "image_url": self.image_url,
            "view_count": self.view_count,
            "crawl_timestamp": self.crawl_timestamp,
            # NEW FIELDS
            "content_hash": self.content_hash,
            "original_category": self.original_category,
            "classification_confidence": self.classification_confidence,
            "classification_method": self.classification_method
        }

class MongoDBHandler:
    """Class xử lý kết nối và thao tác với MongoDB"""
    
    def __init__(self, connection_string: str, database_name: str = "news_database"):
        self.connection_string = connection_string
        self.database_name = database_name
        self.client = None
        self.db = None
        self.collection = None
        self.connect()
    
    def connect(self):
        """Kết nối đến MongoDB"""
        try:
            self.client = MongoClient(self.connection_string)
            # Test connection
            self.client.admin.command('ping')
            self.db = self.client[self.database_name]
            self.collection = self.db['news_articles']
            
            # Tạo index cho URL để tránh duplicate
            self.collection.create_index("url", unique=True)
            self.collection.create_index("source")
            self.collection.create_index("category")
            self.collection.create_index("crawl_timestamp")

            self.collection.create_index("content_hash")  # NEW
            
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
            return False
        except Exception as e:
            logger.error(f"❌ Error saving article: {e}")
            return False
    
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
        urls = set()
        
        # Lấy từ trang chính của chuyên mục
        category_url = f"{self.base_url}/{category}.htm"
        logger.info(f"Fetching from main category page: {category_url}")
        urls.update(self._extract_links_from_page(category_url))
        
        # Lấy từ các trang phân trang (trang 2, 3, 4...)
        for page in range(2, 6):  # Lấy từ trang 2-5
            paginated_url = f"{self.base_url}/{category}/trang-{page}.htm"
            logger.info(f"Fetching from paginated page: {paginated_url}")
            page_links = self._extract_links_from_page(paginated_url)
            urls.update(page_links)
            
            # Nếu trang không có link nào thì dừng
            if not page_links:
                break
            
            time.sleep(1)  # Delay giữa các trang
        
        # Thử các URL pattern khác cho chuyên mục
        alternative_patterns = [
            f"{self.base_url}/{category}/",
            f"{self.base_url}/{category}/moi-nhat.htm",
            f"{self.base_url}/{category}/noi-bat.htm"
        ]
        
        for alt_url in alternative_patterns:
            logger.info(f"Trying alternative URL: {alt_url}")
            alt_links = self._extract_links_from_page(alt_url)
            urls.update(alt_links)
        
        logger.info(f"Total unique URLs found for {category}: {len(urls)}")
        return list(urls)[:limit]
    
    def _extract_links_from_page(self, url: str) -> set:
        """Trích xuất tất cả link bài báo từ một trang"""
        soup = self.get_page(url)
        if not soup:
            return set()
        
        found_links = set()
        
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
                        
                        if self.is_valid_article_url(full_url):
                            found_links.add(full_url)
                
                if len(found_links) > 20:  # Nếu đã tìm được đủ link thì dừng
                    break
                    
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
                    
                    found_links.add(full_url)
        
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
            
            # Tác giả
            author_selectors = [
                '.author-name',
                '.dt-details__author',
                '.article-author',
                '.post-author',
                '.author',
                '.byline',
                '.writer',
                '[class*="author"]',
                '[data-role="author"]'
            ]
            
            for selector in author_selectors:
                author_elem = soup.select_one(selector)
                if author_elem and author_elem.get_text().strip():
                    author_text = self.clean_text(author_elem.get_text())
                    # Loại bỏ các từ không cần thiết
                    author_text = re.sub(r'^(Theo|Nguồn|Tác giả|Author)[:.\s]*', '', author_text, flags=re.IGNORECASE)
                    article.author = author_text
                    break
            
            # Thời gian đăng
            time_selectors = [
                'time',
                '.dt-details__time',
                '.article-time',
                '.post-time',
                '.time',
                '.date',
                '.publish-date',
                '[class*="time"]',
                '[class*="date"]',
                '[datetime]'
            ]
            
            for selector in time_selectors:
                time_elem = soup.select_one(selector)
                if time_elem:
                    time_text = time_elem.get('datetime') or time_elem.get_text().strip()
                    if time_text:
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
        urls = set()
        
        # Trang chính của chuyên mục
        category_url = f"{self.base_url}/{category}"
        logger.info(f"Fetching VnExpress category: {category_url}")
        urls.update(self._extract_vnexpress_links(category_url))
        
        # Thử các trang phân trang
        for page in range(2, 6):
            paginated_url = f"{self.base_url}/{category}-p{page}"
            page_links = self._extract_vnexpress_links(paginated_url)
            urls.update(page_links)
            
            if not page_links:
                break
            time.sleep(1)
        
        logger.info(f"Total VnExpress URLs for {category}: {len(urls)}")
        return list(urls)[:limit]
    
    def _extract_vnexpress_links(self, url: str) -> set:
        """Trích xuất link từ trang VnExpress"""
        soup = self.get_page(url)
        if not soup:
            return set()
        
        found_links = set()
        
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
                        
                        if self.is_valid_article_url(full_url):
                            found_links.add(full_url)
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
                article.publish_date = self.clean_text(time_elem.get_text())
            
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

class NewsCrawler:
    """Main crawler class với tích hợp MongoDB"""
    
    def __init__(self, mongodb_connection_string: str):
        self.dantri_scraper = DantriScraper()
        self.vnexpress_scraper = VnExpressScraper()
        self.mongodb_handler = MongoDBHandler(mongodb_connection_string)
        self.articles = []

        # NEW: Initialize enhanced features
        self.summarizer = TextRankSummarizer()
        self.duplicate_detector = DuplicateDetector(self.mongodb_handler.collection)
        self.category_classifier = CategoryClassifier()
        
        self.stats = {
            'total_processed': 0,
            'summaries_generated': 0,
            'duplicates_found': 0,
            'categories_changed': 0,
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
                    return article
                else:
                    logger.warning(f"  ✗ Rejected: {result['action']}")
                    return None
            else:
                return article

        except Exception as e:
            logger.error(f"Error processing {url}: {e}")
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
        
        # 1. SUMMARIZATION (⭐ SỬA ĐỔI)
        logger.info("[STEP 1/5] Summarization...")
        
        original_content_length = len(article.content) if article.content else 0
        
        if article.content and len(article.content) > 200:
            try:
                # 1a. Generate SHORT summary (cho preview/card)
                # Nếu chưa có summary hoặc summary quá ngắn
                if not article.summary or len(article.summary) < 50:
                    short_summary = self.summarizer.summarize(
                        article.content,
                        max_sentences=2,      # 2 câu
                        max_length=300        # Max 300 chars
                    )
                    
                    if short_summary and len(short_summary) > 50:
                        article.summary = short_summary
                        logger.info(f"  ✓ Summary generated: {len(article.summary)} chars")
                    else:
                        # Fallback: lấy 2 câu đầu
                        sentences = article.content.split('. ')
                        article.summary = '. '.join(sentences[:2]) + '.'
                        logger.info(f"  ✓ Summary (fallback): {len(article.summary)} chars")
                else:
                    logger.info(f"  ✓ Summary already exists: {len(article.summary)} chars")
                
                # 1b. Generate MEDIUM summary (rút gọn content)
                # ⭐ QUAN TRỌNG: Tóm tắt content nhưng vẫn giữ đủ ý chính
                
                # Tính số câu cần giữ lại (30-40% bài gốc)
                sentences_in_original = len([s for s in article.content.split('. ') if s.strip()])
                target_sentences = max(5, int(sentences_in_original * 0.35))  # Giữ 35% số câu
                
                compressed_content = self.summarizer.summarize(
                    article.content,
                    max_sentences=target_sentences,  # Động: 35% số câu gốc
                    max_length=99999  # Không giới hạn độ dài, chỉ giới hạn số câu
                )
                
                if compressed_content and len(compressed_content) > 200:
                    # Thay thế content bằng phiên bản rút gọn
                    article.content = compressed_content
                    
                    self.stats['summaries_generated'] += 1
                    
                    compression_ratio = len(article.content) / original_content_length * 100
                    saved_chars = original_content_length - len(article.content)
                    
                    logger.info(f"  ✓ Content compressed:")
                    logger.info(f"    • Original: {original_content_length} chars, {sentences_in_original} sentences")
                    logger.info(f"    • Compressed: {len(article.content)} chars, {target_sentences} sentences")
                    logger.info(f"    • Compression ratio: {compression_ratio:.1f}%")
                    logger.info(f"    • Storage saved: {saved_chars} chars ({100-compression_ratio:.1f}%)")
                else:
                    logger.warning("  ✗ Content compression failed, keeping original")
                    
            except Exception as e:
                logger.error(f"  ✗ Summarization error: {e}")
                logger.info("  → Keeping original content due to error")
        else:
            logger.info("  → Content too short, no summarization needed")
        
        # 2. DUPLICATE DETECTION
        logger.info("[STEP 2/5] Duplicate detection...")
        try:
            dup_result = self.duplicate_detector.is_duplicate(article)
            
            if dup_result['is_duplicate']:
                self.stats['duplicates_found'] += 1
                self.stats['rejected'] += 1
                logger.warning(f"  ⚠️ DUPLICATE: {dup_result['reason']}")
                
                return {
                    'success': False,
                    'action': 'rejected_duplicate',
                    'details': dup_result
                }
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
            article.original_category = original_category
            
            if original_category != article.category:
                self.stats['categories_changed'] += 1
                logger.info(f"  ✓ Category changed: {original_category} → {article.category} ({classification['confidence']:.1%})")
            else:
                logger.info(f"  ✓ Category unchanged: {article.category} ({classification['confidence']:.1%})")
        except Exception as e:
            logger.error(f"  ✗ Classification error: {e}")
        
        # 4. CONTENT HASH
        logger.info("[STEP 4/5] Content hash...")
        try:
            article.content_hash = self.duplicate_detector._calculate_content_hash(article.content)
            logger.info(f"  ✓ Hash: {article.content_hash[:16]}...")
        except Exception as e:
            logger.error(f"  ✗ Hash error: {e}")
        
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
                urls = self.dantri_scraper.get_category_articles(category, limit_per_category * 2)
                logger.info(f"Found {len(urls)} URLs for category {category}")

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
                urls = self.vnexpress_scraper.get_category_articles(category, limit_per_category * 2)
                logger.info(f"Found {len(urls)} URLs for category {category}")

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
                urls = self.dantri_scraper.get_category_articles(category, limit_per_category * 2)  # Lấy nhiều URL hơn
                logger.info(f"Found {len(urls)} URLs for category {category}")
                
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
                                logger.info(f"  ✓ Processed and saved: {article.title[:50]}...")
                            else:
                                logger.warning(f"  ✗ Rejected: {result['action']}")
                        else:
                            # Không save, chỉ thêm vào list
                            articles.append(article)
                            successful_articles += 1
                        
                        # Dừng khi đủ
                        if successful_articles >= limit_per_category:
                            break
                    else:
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
                urls = self.vnexpress_scraper.get_category_articles(category, limit_per_category * 2)
                logger.info(f"Found {len(urls)} URLs for category {category}")
                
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
                                logger.info(f"  ✓ Processed and saved: {article.title[:50]}...")
                            else:
                                logger.warning(f"  ✗ Rejected: {result['action']}")
                        else:
                            articles.append(article)
                            successful_articles += 1
                        
                        if successful_articles >= limit_per_category:
                            break
                    else:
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
    
    def crawl_all_comprehensive(self, dantri_categories: List[str] = None, vnexpress_categories: List[str] = None, 
                               limit_per_category: int = 15, save_to_db: bool = True) -> List[NewsArticle]:
        """Crawl toàn diện từ cả hai nguồn với tất cả chuyên mục và lưu vào MongoDB"""
        logger.info("=== STARTING COMPREHENSIVE NEWS CRAWLING WITH MONGODB ===")
        
        all_articles = []
        
        # Nếu không chỉ định categories thì lấy tất cả
        if dantri_categories is None:
            dantri_categories = list(self.dantri_scraper.categories.keys())
        if vnexpress_categories is None:
            vnexpress_categories = list(self.vnexpress_scraper.categories.keys())
        
        logger.info(f"Dantri categories to crawl: {len(dantri_categories)} - {dantri_categories}")
        logger.info(f"VnExpress categories to crawl: {len(vnexpress_categories)} - {vnexpress_categories}")
        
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
        
        # Thống kê kết quả
        self._print_crawling_statistics(all_articles)
        
        # In thống kê MongoDB
        if save_to_db:
            self._print_mongodb_statistics()

        return all_articles

    def crawl_all_parallel(self, dantri_categories: List[str] = None, vnexpress_categories: List[str] = None,
                          limit_per_category: int = 15, save_to_db: bool = True, max_workers: int = 5) -> List[NewsArticle]:
        """
        Crawl toàn diện từ cả hai nguồn với PARALLEL PROCESSING - TỐI ƯU HÓA TỐC ĐỘ

        Args:
            dantri_categories: Danh sách chuyên mục Dân Trí
            vnexpress_categories: Danh sách chuyên mục VnExpress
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

        logger.info(f"Dantri categories to crawl: {len(dantri_categories)} - {dantri_categories}")
        logger.info(f"VnExpress categories to crawl: {len(vnexpress_categories)} - {vnexpress_categories}")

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
        dantri_count = len([a for a in articles if a.source == "dantri"])
        vnexpress_count = len([a for a in articles if a.source == "vnexpress"])
        
        logger.info(f"Total articles crawled: {total}")
        logger.info(f"📰 Dantri articles: {dantri_count}")
        logger.info(f"📰 VnExpress articles: {vnexpress_count}")
        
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
        
        # Tạo metadata
        metadata = {
            "backup_info": {
                "timestamp": datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
                "total_articles": len(articles),
                "sources": {
                    "dantri": len([a for a in articles if a.source == "dantri"]),
                    "vnexpress": len([a for a in articles if a.source == "vnexpress"])
                },
                "categories": list(set([a.category for a in articles if a.category]))
            },
            "articles": [article.to_dict() for article in articles]
        }
        
        with open(filename, 'w', encoding='utf-8') as f:
            json.dump(metadata, f, ensure_ascii=False, indent=2)
        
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

# Example usage với MongoDB
if __name__ == "__main__":
    print("🚀 Starting Vietnamese News Crawler with MongoDB")
    print("="*60)
    
    # Chuỗi kết nối MongoDB
    MONGODB_CONNECTION = "mongodb+srv://namvn18800_db:0968271051Tn@cluster0.omaivak.mongodb.net/"
    # MONGODB_CONNECTION = "mongodb+srv://namvn18800:0968271051Tn@cluster0.l9sv9w1.mongodb.net/?appName=Cluster0"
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
        print("=" * 60)

        mode = input("\nEnter mode (1-9) [default: 8]: ").strip() or "8"
        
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
                
        else:
            # # Crawling modes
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
            if mode == "1":
                articles = crawler.crawl_all_comprehensive(
                    dantri_categories=["xa-hoi", "kinh-doanh", "the-thao"],
                    vnexpress_categories=["thoi-su", "kinh-doanh", "the-thao"],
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

                articles = crawler.crawl_all_comprehensive(
                    dantri_categories=popular_categories_dantri,
                    vnexpress_categories=popular_categories_vnexpress,
                    limit_per_category=10,
                    save_to_db=True
                )

            # ⚡ PARALLEL MODES (7-9) - 3-5x FASTER
            elif mode == "7":
                # Test mode PARALLEL
                articles = crawler.crawl_all_parallel(
                    dantri_categories=["xa-hoi", "kinh-doanh", "the-thao"],
                    vnexpress_categories=["thoi-su", "kinh-doanh", "the-thao"],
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

                articles = crawler.crawl_all_parallel(
                    dantri_categories=popular_categories_dantri,
                    vnexpress_categories=popular_categories_vnexpress,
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
            # Tạo file backup JSON
            backup_file = crawler.save_to_json_backup(articles)
            
            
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
        crawler._print_mongodb_statistics
        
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