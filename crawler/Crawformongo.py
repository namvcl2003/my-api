# # import requests
# # from bs4 import BeautifulSoup
# # import json
# # import time
# # from datetime import datetime
# # from urllib.parse import urljoin, urlparse
# # import logging
# # import re
# # from typing import List, Dict, Optional
# # import hashlib
# # import random
# # from pymongo import MongoClient
# # from pymongo.errors import ConnectionFailure, DuplicateKeyError, BulkWriteError
# # import os
# # import re
# # from typing import List, Dict, Optional
# # from collections import Counter
# # import string


# # # Thiết lập logging
# # logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
# # logger = logging.getLogger(__name__)

# # class NewsArticle:
# #     """Class để lưu thông tin một bài báo"""
# #     def __init__(self):
# #         self.id = ""
# #         self.url = ""
# #         self.source = ""
# #         self.title = ""
# #         self.summary = ""
# #         self.content = ""
# #         self.author = ""
# #         self.publish_date = ""
# #         self.category = ""
# #         self.tags = []
# #         self.image_url = ""
# #         self.view_count = ""
# #         self.crawl_timestamp = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    
# #     def to_dict(self) -> Dict:
# #         """Chuyển đổi object thành dictionary cho MongoDB"""
# #         return {
# #             "_id": self.id,  # MongoDB sẽ sử dụng field này làm primary key
# #             "url": self.url,
# #             "source": self.source,
# #             "title": self.title,
# #             "summary": self.summary,
# #             "content": self.content,
# #             "author": self.author,
# #             "publish_date": self.publish_date,
# #             "category": self.category,
# #             "tags": self.tags,
# #             "image_url": self.image_url,
# #             "view_count": self.view_count,
# #             "crawl_timestamp": self.crawl_timestamp
# #         }

# # class MongoDBHandler:
# #     """Class xử lý kết nối và thao tác với MongoDB"""
    
# #     def __init__(self, connection_string: str, database_name: str = "news_database"):
# #         self.connection_string = connection_string
# #         self.database_name = database_name
# #         self.client = None
# #         self.db = None
# #         self.collection = None
# #         self.connect()
    
# #     def connect(self):
# #         """Kết nối đến MongoDB"""
# #         try:
# #             self.client = MongoClient(self.connection_string)
# #             # Test connection
# #             self.client.admin.command('ping')
# #             self.db = self.client[self.database_name]
# #             self.collection = self.db['news_articles']
            
# #             # Tạo index cho URL để tránh duplicate
# #             self.collection.create_index("url", unique=True)
# #             self.collection.create_index("source")
# #             self.collection.create_index("category")
# #             self.collection.create_index("crawl_timestamp")
            
# #             logger.info(f"✅ Connected to MongoDB database: {self.database_name}")
            
# #         except ConnectionFailure as e:
# #             logger.error(f"❌ Failed to connect to MongoDB: {e}")
# #             raise
# #         except Exception as e:
# #             logger.error(f"❌ Error setting up MongoDB: {e}")
# #             raise
    
# #     def save_article(self, article: NewsArticle) -> bool:
# #         """Lưu một bài báo vào MongoDB"""
# #         try:
# #             article_dict = article.to_dict()
# #             self.collection.insert_one(article_dict)
# #             logger.debug(f"✅ Saved article: {article.title[:50]}...")
# #             return True
# #         except DuplicateKeyError:
# #             logger.debug(f"⚠️ Article already exists: {article.url}")
# #             return False
# #         except Exception as e:
# #             logger.error(f"❌ Error saving article: {e}")
# #             return False
    
# #     def save_articles_batch(self, articles: List[NewsArticle]) -> Dict[str, int]:
# #         """Lưu nhiều bài báo cùng lúc (batch insert)"""
# #         if not articles:
# #             return {"saved": 0, "duplicates": 0, "errors": 0}
        
# #         articles_dict = [article.to_dict() for article in articles]
# #         saved_count = 0
# #         duplicate_count = 0
# #         error_count = 0
        
# #         try:
# #             # Thử insert từng batch nhỏ để xử lý duplicate tốt hơn
# #             batch_size = 50
# #             for i in range(0, len(articles_dict), batch_size):
# #                 batch = articles_dict[i:i + batch_size]
# #                 try:
# #                     result = self.collection.insert_many(batch, ordered=False)
# #                     saved_count += len(result.inserted_ids)
# #                     logger.info(f"✅ Batch {i//batch_size + 1}: Saved {len(result.inserted_ids)} articles")
# #                 except BulkWriteError as bwe:
# #                     # Xử lý các lỗi trong batch
# #                     saved_count += bwe.details['nInserted']
# #                     for error in bwe.details['writeErrors']:
# #                         if error['code'] == 11000:  # Duplicate key error
# #                             duplicate_count += 1
# #                         else:
# #                             error_count += 1
# #                             logger.warning(f"Write error: {error}")
                    
# #                     logger.info(f"⚠️ Batch {i//batch_size + 1}: {bwe.details['nInserted']} saved, some duplicates/errors")
                
# #         except Exception as e:
# #             logger.error(f"❌ Error in batch save: {e}")
# #             error_count += len(articles_dict)
        
# #         logger.info(f"📊 Batch save summary - Saved: {saved_count}, Duplicates: {duplicate_count}, Errors: {error_count}")
# #         return {"saved": saved_count, "duplicates": duplicate_count, "errors": error_count}
    
# #     def get_articles_count(self, source: str = None, category: str = None) -> int:
# #         """Đếm số bài báo trong database"""
# #         query = {}
# #         if source:
# #             query["source"] = source
# #         if category:
# #             query["category"] = category
        
# #         return self.collection.count_documents(query)
    
# #     def get_latest_articles(self, limit: int = 10, source: str = None) -> List[Dict]:
# #         """Lấy các bài báo mới nhất"""
# #         query = {}
# #         if source:
# #             query["source"] = source
        
# #         cursor = self.collection.find(query).sort("crawl_timestamp", -1).limit(limit)
# #         return list(cursor)
    
# #     def get_articles_by_category(self, category: str, limit: int = 50) -> List[Dict]:
# #         """Lấy bài báo theo chuyên mục"""
# #         cursor = self.collection.find({"category": category}).limit(limit)
# #         return list(cursor)
    
# #     def search_articles(self, keyword: str, limit: int = 20) -> List[Dict]:
# #         """Tìm kiếm bài báo theo từ khóa"""
# #         query = {
# #             "$or": [
# #                 {"title": {"$regex": keyword, "$options": "i"}},
# #                 {"summary": {"$regex": keyword, "$options": "i"}},
# #                 {"content": {"$regex": keyword, "$options": "i"}}
# #             ]
# #         }
# #         cursor = self.collection.find(query).limit(limit)
# #         return list(cursor)
    
# #     def get_statistics(self) -> Dict:
# #         """Lấy thống kê tổng quan"""
# #         pipeline = [
# #             {"$group": {
# #                 "_id": "$source",
# #                 "count": {"$sum": 1},
# #                 "categories": {"$addToSet": "$category"}
# #             }}
# #         ]
        
# #         source_stats = list(self.collection.aggregate(pipeline))
        
# #         # Thống kê theo category
# #         category_pipeline = [
# #             {"$group": {
# #                 "_id": {"source": "$source", "category": "$category"},
# #                 "count": {"$sum": 1}
# #             }}
# #         ]
        
# #         category_stats = list(self.collection.aggregate(category_pipeline))
        
# #         total_articles = self.collection.count_documents({})
        
# #         return {
# #             "total_articles": total_articles,
# #             "by_source": source_stats,
# #             "by_category": category_stats
# #         }
    
# #     def cleanup_old_articles(self, days: int = 30) -> int:
# #         """Xóa các bài báo cũ hơn số ngày specified"""
# #         from datetime import timedelta
# #         cutoff_date = (datetime.now() - timedelta(days=days)).strftime('%Y-%m-%d %H:%M:%S')
        
# #         result = self.collection.delete_many({
# #             "crawl_timestamp": {"$lt": cutoff_date}
# #         })
        
# #         deleted_count = result.deleted_count
# #         logger.info(f"🧹 Cleaned up {deleted_count} articles older than {days} days")
# #         return deleted_count
    
# #     def close_connection(self):
# #         """Đóng kết nối MongoDB"""
# #         if self.client:
# #             self.client.close()
# #             logger.info("🔒 MongoDB connection closed")

# # class NewsScraper:
# #     """Base class cho các scraper"""
# #     def __init__(self):
# #         self.session = requests.Session()
# #         self.session.headers.update({
# #             'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
# #         })
    
# #     def get_page(self, url: str) -> Optional[BeautifulSoup]:
# #         """Lấy nội dung trang web với retry"""
# #         max_retries = 3
# #         for attempt in range(max_retries):
# #             try:
# #                 # Random delay để tránh bị chặn
# #                 time.sleep(random.uniform(1, 3))
                
# #                 response = self.session.get(url, timeout=15)
# #                 response.raise_for_status()
# #                 return BeautifulSoup(response.content, 'html.parser')
# #             except Exception as e:
# #                 logger.warning(f"Attempt {attempt + 1}/{max_retries} failed for {url}: {e}")
# #                 if attempt < max_retries - 1:
# #                     time.sleep(random.uniform(2, 5))
# #                 else:
# #                     logger.error(f"Failed to fetch {url} after {max_retries} attempts")
# #         return None
    
# #     def clean_text(self, text: str) -> str:
# #         """Làm sạch văn bản"""
# #         if not text:
# #             return ""
# #         # Loại bỏ khoảng trắng thừa
# #         text = re.sub(r'\s+', ' ', text.strip())
# #         # Loại bỏ các ký tự đặc biệt
# #         text = re.sub(r'[\r\n\t]', ' ', text)
# #         return text
    
# #     def generate_id(self, url: str) -> str:
# #         """Tạo ID duy nhất cho bài báo"""
# #         return hashlib.md5(url.encode()).hexdigest()

# # class DantriScraper(NewsScraper):
# #     """Scraper cho báo Dân Trí - Phiên bản cải tiến toàn diện"""
    
# #     def __init__(self):
# #         super().__init__()
# #         self.base_url = "https://dantri.com.vn"
# #         self.categories = {
# #             "xa-hoi": "Xã hội",
# #             "the-gioi": "Thế giới", 
# #             "kinh-doanh": "Kinh doanh",
# #             "the-thao": "Thể thao",
# #             "giai-tri": "Giải trí",
# #             "suc-khoe": "Sức khỏe",
# #             "giao-duc": "Giáo dục",
# #             "du-lich": "Du lịch",
# #             "oto-xe-may": "Ô tô xe máy",
# #             "nha-dat": "Nhà đất",
# #             "phap-luat": "Pháp luật",
# #             "an-ninh": "An ninh",
# #             "lao-dong-viec-lam": "Lao động - Việc làm",
# #             "van-hoa": "Văn hóa",
# #             "tam-su": "Tâm sự",
# #             "o-to-xe-may": "Ô tô xe máy"
# #         }
    
# #     def get_category_articles(self, category: str, limit: int = 50) -> List[str]:
# #         """Lấy nhiều bài báo từ một chuyên mục - Cải tiến toàn diện"""
# #         urls = set()
        
# #         # Lấy từ trang chính của chuyên mục
# #         category_url = f"{self.base_url}/{category}.htm"
# #         logger.info(f"Fetching from main category page: {category_url}")
# #         urls.update(self._extract_links_from_page(category_url))
        
# #         # Lấy từ các trang phân trang (trang 2, 3, 4...)
# #         for page in range(2, 6):  # Lấy từ trang 2-5
# #             paginated_url = f"{self.base_url}/{category}/trang-{page}.htm"
# #             logger.info(f"Fetching from paginated page: {paginated_url}")
# #             page_links = self._extract_links_from_page(paginated_url)
# #             urls.update(page_links)
            
# #             # Nếu trang không có link nào thì dừng
# #             if not page_links:
# #                 break
            
# #             time.sleep(1)  # Delay giữa các trang
        
# #         # Thử các URL pattern khác cho chuyên mục
# #         alternative_patterns = [
# #             f"{self.base_url}/{category}/",
# #             f"{self.base_url}/{category}/moi-nhat.htm",
# #             f"{self.base_url}/{category}/noi-bat.htm"
# #         ]
        
# #         for alt_url in alternative_patterns:
# #             logger.info(f"Trying alternative URL: {alt_url}")
# #             alt_links = self._extract_links_from_page(alt_url)
# #             urls.update(alt_links)
        
# #         logger.info(f"Total unique URLs found for {category}: {len(urls)}")
# #         return list(urls)[:limit]
    
# #     def _extract_links_from_page(self, url: str) -> set:
# #         """Trích xuất tất cả link bài báo từ một trang"""
# #         soup = self.get_page(url)
# #         if not soup:
# #             return set()
        
# #         found_links = set()
        
# #         # Nhiều selector khác nhau để tìm link bài báo
# #         selectors = [
# #             # Selector cho tiêu đề bài báo
# #             'h1 a[href*=".htm"]',
# #             'h2 a[href*=".htm"]', 
# #             'h3 a[href*=".htm"]',
# #             'h4 a[href*=".htm"]',
            
# #             # Selector cho các class phổ biến
# #             '.article-title a',
# #             '.news-item-title a',
# #             '.dt-news__title a',
# #             '.item-news h3 a',
# #             '.news-item h3 a',
# #             '.article-item h3 a',
# #             '.story h3 a',
# #             '.news-title a',
            
# #             # Selector cho layout mới của Dantri
# #             '[data-role="article-title"] a',
# #             '.dt-list-news .dt-news__title a',
# #             '.dt-news-timeline .dt-news__title a',
# #             '.dt-news-featured .dt-news__title a',
            
# #             # Selector chung cho tất cả link có .htm
# #             'a[href*=".htm"]'
# #         ]
        
# #         # Thử từng selector
# #         for selector in selectors:
# #             try:
# #                 links = soup.select(selector)
# #                 for link in links:
# #                     href = link.get('href', '').strip()
# #                     title = link.get_text().strip()
                    
# #                     if href and title and len(title) > 15:  # Tiêu đề phải đủ dài
# #                         if href.startswith('/'):
# #                             full_url = urljoin(self.base_url, href)
# #                         elif href.startswith('http') and 'dantri.com.vn' in href:
# #                             full_url = href
# #                         else:
# #                             continue
                        
# #                         if self.is_valid_article_url(full_url):
# #                             found_links.add(full_url)
                
# #                 if len(found_links) > 20:  # Nếu đã tìm được đủ link thì dừng
# #                     break
                    
# #             except Exception as e:
# #                 logger.warning(f"Error with selector {selector}: {e}")
# #                 continue
        
# #         # Nếu vẫn ít link, thử tìm tất cả link trong trang
# #         if len(found_links) < 10:
# #             logger.info("Using fallback method to find more links...")
# #             all_links = soup.find_all('a', href=True)
            
# #             for link in all_links:
# #                 href = link.get('href', '').strip()
# #                 title = link.get_text().strip()
                
# #                 # Kiểm tra kỹ hơn
# #                 if (href and title and 
# #                     len(title) > 20 and len(title) < 200 and  # Tiêu đề hợp lý
# #                     not title.lower().startswith(('xem thêm', 'đọc tiếp', 'chi tiết', 'video', 'ảnh')) and
# #                     self.is_valid_article_url(href)):
                    
# #                     if href.startswith('/'):
# #                         full_url = urljoin(self.base_url, href)
# #                     elif href.startswith('http') and 'dantri.com.vn' in href:
# #                         full_url = href
# #                     else:
# #                         continue
                    
# #                     found_links.add(full_url)
        
# #         return found_links
    
# #     def is_valid_article_url(self, url: str) -> bool:
# #         """Kiểm tra URL có phải là bài báo hợp lệ không - Nâng cấp"""
# #         if not url or not isinstance(url, str):
# #             return False
        
# #         # URL phải có .htm
# #         if '.htm' not in url.lower():
# #             return False
        
# #         # Loại trừ các URL không phải bài báo
# #         excluded_patterns = [
# #             '/tag/', '/tim-kiem/', '/page/', '/ajax/', '/api/',
# #             'javascript:', 'mailto:', '#', '/rss', '/amp',
# #             '/search', '/category', '/archive', '/sitemap',
# #             '/video-', '/photo-', '/infographic-', '/live-',
# #             '/tags/', '/author/', '/topic/', '/event/',
# #             'facebook.com', 'twitter.com', 'youtube.com'
# #         ]
        
# #         url_lower = url.lower()
# #         if any(pattern in url_lower for pattern in excluded_patterns):
# #             return False
        
# #         # URL hợp lệ phải có cấu trúc phù hợp
# #         if not re.match(r'^https?://[^/]+/[^/]+/.*\.htm', url):
# #             return False
        
# #         # Kiểm tra độ dài URL hợp lý
# #         if len(url) < 30 or len(url) > 200:
# #             return False
        
# #         return True
    
# #     def scrape_article(self, url: str) -> Optional[NewsArticle]:
# #         """Scrape một bài báo cụ thể - Phiên bản mạnh mẽ nhất"""
# #         logger.info(f"Scraping Dantri article: {url}")
# #         soup = self.get_page(url)
# #         if not soup:
# #             return None
    
# #         article = NewsArticle()
# #         article.url = url
# #         article.source = "dantri"
# #         article.id = self.generate_id(url)
    
# #         try:
# #             # Tiêu đề - Mở rộng nhiều selector hơn
# #             title_selectors = [
# #                 'h1.title-page',
# #              'h1.dt-details__title', 
# #              'h1.article-title',
# #              'h1.post-title',
# #              '.dt-news__title h1',
# #              '.article-header h1',
# #              '.post-header h1',
# #              'h1[data-role="article-title"]',
# #              '.entry-title h1',
# #              '.content-title h1',
# #              'h1',  # Fallback cuối cùng
# #             ]
        
# #             for selector in title_selectors:
# #                 title_elem = soup.select_one(selector)
# #                 if title_elem and title_elem.get_text().strip():
# #                     article.title = self.clean_text(title_elem.get_text())
# #                     break
        
# #             # Mô tả ngắn (sapo)
# #             sapo_selectors = [
# #                 'h2.singular-sapo',
# #                 '.dt-details__sapo',
# #                 '.article-sapo',
# #                 '.post-sapo',
# #                 '.sapo',
# #                 '.lead',
# #                 '.summary', 
# #                 '.description',
# #                 '.excerpt',
# #                 '[class*="sapo"]',
# #                 '[class*="lead"]',
# #                 'p.lead'
# #             ]
        
# #             for selector in sapo_selectors:
# #                 sapo_elem = soup.select_one(selector)
# #                 if sapo_elem and sapo_elem.get_text().strip():
# #                     article.summary = self.clean_text(sapo_elem.get_text())
# #                     break
        
# #             # Nội dung chính - Cải tiến mạnh mẽ
# #             content_selectors = [
# #                 'div.singular-content',
# #                 '.dt-details__content',
# #                 '.article-content',
# #                 '.post-content',
# #                 '.content',
# #                 '.entry-content',
# #                 '.article-body',
# #                 '.post-body',
# #                 '[class*="content"]',
# #                 '.detail-content',
# #                 '[data-role="article-content"]'
# #             ]
        
# #             content_text = ""
# #             content_elem = None
# #             for selector in content_selectors:
# #                 content_elem = soup.select_one(selector)
# #                 if content_elem:
# #                     # Loại bỏ các thẻ không cần thiết
# #                     for unwanted in content_elem(["script", "style", "iframe", "noscript"]):
# #                         unwanted.decompose()
                    
# #                     # Loại bỏ các div quảng cáo
# #                     for ad in content_elem.select('[class*="ads"], [class*="advertisement"], [id*="ads"]'):
# #                         ad.decompose()
                    
# #                     # Ưu tiên lấy nội dung từ các thẻ p
# #                     paragraphs = content_elem.find_all('p')
# #                     if paragraphs and len(paragraphs) > 1:
# #                         content_text = ' '.join([
# #                             p.get_text().strip() 
# #                             for p in paragraphs 
# #                             if p.get_text().strip() and len(p.get_text().strip()) > 20
# #                         ])
# #                     else:
# #                         # Fallback: lấy toàn bộ text
# #                         content_text = content_elem.get_text()
                    
# #                     if content_text.strip() and len(content_text.strip()) > 100:
# #                         article.content = self.clean_text(content_text)
# #                         break
            
# #             # Nếu không có nội dung, thử lấy từ các thẻ p trực tiếp
# #             if not article.content:
# #                 main_ps = soup.select('body p')
# #                 if len(main_ps) > 5:  # Có đủ đoạn văn
# #                     content_text = ' '.join([
# #                         p.get_text().strip() 
# #                         for p in main_ps 
# #                         if p.get_text().strip() and len(p.get_text().strip()) > 30
# #                     ])
# #                     if len(content_text) > 200:
# #                         article.content = self.clean_text(content_text)
            
# #             # Tác giả
# #             author_selectors = [
# #                 '.author-name',
# #                 '.dt-details__author',
# #                 '.article-author',
# #                 '.post-author',
# #                 '.author',
# #                 '.byline',
# #                 '.writer',
# #                 '[class*="author"]',
# #                 '[data-role="author"]'
# #             ]
            
# #             for selector in author_selectors:
# #                 author_elem = soup.select_one(selector)
# #                 if author_elem and author_elem.get_text().strip():
# #                     author_text = self.clean_text(author_elem.get_text())
# #                     # Loại bỏ các từ không cần thiết
# #                     author_text = re.sub(r'^(Theo|Nguồn|Tác giả|Author)[:.\s]*', '', author_text, flags=re.IGNORECASE)
# #                     article.author = author_text
# #                     break
            
# #             # Thời gian đăng
# #             time_selectors = [
# #                 'time',
# #                 '.dt-details__time',
# #                 '.article-time',
# #                 '.post-time',
# #                 '.time',
# #                 '.date',
# #                 '.publish-date',
# #                 '[class*="time"]',
# #                 '[class*="date"]',
# #                 '[datetime]'
# #             ]
            
# #             for selector in time_selectors:
# #                 time_elem = soup.select_one(selector)
# #                 if time_elem:
# #                     time_text = time_elem.get('datetime') or time_elem.get_text().strip()
# #                     if time_text:
# #                         article.publish_date = self.clean_text(time_text)
# #                         break
            
# #             # Hình ảnh - Phiên bản cải tiến
# #             img_url = ""
            
# #             # Ưu tiên 1: Lấy ảnh từ figure trong content
# #             if content_elem:
# #                 # Tìm figure có class 'image' hoặc 'image align-center'
# #                 figure_elem = content_elem.find('figure', class_='image') or content_elem.find('figure', class_='image align-center')
# #                 if figure_elem:
# #                     img_elem = figure_elem.find('img')
# #                     if img_elem:
# #                         img_url = (img_elem.get('data-src') or 
# #                                 img_elem.get('src') or 
# #                                 img_elem.get('data-original') or '')
            
# #             # Ưu tiên 2: Lấy bất kỳ figure nào trong content
# #             if not img_url and content_elem:
# #                 figure_elem = content_elem.find('figure')
# #                 if figure_elem:
# #                     img_elem = figure_elem.find('img')
# #                     if img_elem:
# #                         img_url = (img_elem.get('data-src') or 
# #                                 img_elem.get('src') or 
# #                                 img_elem.get('data-original') or '')
            
# #             # Ưu tiên 3: Lấy ảnh từ article/singular-container
# #             if not img_url:
# #                 article_container = soup.find('article', class_='singular-container') or soup.find('article')
# #                 if article_container:
# #                     figure_elem = article_container.find('figure')
# #                     if figure_elem:
# #                         img_elem = figure_elem.find('img')
# #                         if img_elem:
# #                             img_url = (img_elem.get('data-src') or 
# #                                     img_elem.get('src') or 
# #                                     img_elem.get('data-original') or '')
            
# #             # Ưu tiên 4: Selector cụ thể cho ảnh bài viết Dantri
# #             if not img_url:
# #                 img_selectors = [
# #                     'article figure.image img',
# #                     '.singular-content figure img',
# #                     '.dt-details__content figure img',
# #                     'div.singular-container figure img',
# #                     '.article-image img',
# #                     '.featured-image img',
# #                 ]
                
# #                 for selector in img_selectors:
# #                     img_elem = soup.select_one(selector)
# #                     if img_elem:
# #                         img_url = (img_elem.get('data-src') or 
# #                                 img_elem.get('src') or 
# #                                 img_elem.get('data-original') or '')
# #                         if img_url:
# #                             break
            
# #             # Xử lý và validate URL ảnh
# #             if img_url and not img_url.startswith('data:'):
# #                 # Loại trừ logo, icon, avatar
# #                 if not any(x in img_url.lower() for x in ['logo', 'icon', 'avatar', 'sprite', 'placeholder']):
# #                     if img_url.startswith('/'):
# #                         article.image_url = urljoin(self.base_url, img_url)
# #                     elif img_url.startswith('http'):
# #                         article.image_url = img_url
# #                     else:
# #                         # URL tương đối không bắt đầu bằng /
# #                         article.image_url = urljoin(self.base_url, img_url)
            
# #             # Chuyên mục từ URL
# #             for cat_key, cat_name in self.categories.items():
# #                 if cat_key in url:
# #                     article.category = cat_name
# #                     break
            
# #             # Tags từ nhiều nguồn
# #             try:
# #                 # Từ breadcrumb
# #                 breadcrumb = soup.select('.breadcrumb a, .dt-breadcrumb a, nav a')
# #                 if breadcrumb:
# #                     article.tags = [self.clean_text(tag.get_text()) for tag in breadcrumb[1:] if tag.get_text().strip()]
                
# #                 # Từ meta keywords
# #                 if not article.tags:
# #                     meta_keywords = soup.find('meta', attrs={'name': 'keywords'})
# #                     if meta_keywords:
# #                         keywords = meta_keywords.get('content', '')
# #                         article.tags = [tag.strip() for tag in keywords.split(',') if tag.strip()]
                
# #                 # Từ các thẻ tag trong trang
# #                 if not article.tags:
# #                     tag_elements = soup.select('.tags a, .article-tags a, [class*="tag"] a')
# #                     article.tags = [self.clean_text(tag.get_text()) for tag in tag_elements if tag.get_text().strip()]
# #             except:
# #                 pass

# #             # Tạo summary tự động từ content nếu không có summary hoặc summary quá ngắn
# #             if article.content and (not article.summary or len(article.summary) < 50 or len(article.summary) >140):
# #                 summarizer = TextSummarizer()
# #                 article.summary = summarizer.generate_summary_from_content(article.content, summary_length=100)
# #                 logger.info(f"  Auto-generated summary: {len(article.summary.split())} words")
            
# #             # Kiểm tra chất lượng bài báo
# #             is_valid = (
# #                 article.title and len(article.title) > 10 and
# #                 (article.content and len(article.content) > 100) or
# #                 (article.summary and len(article.summary) > 50)
# #             )
            
# #             if is_valid:
# #                 logger.info(f"✓ Successfully scraped: {article.title[:50]}...")
# #                 return article
# #             else:
# #                 logger.warning(f"✗ Article quality insufficient - Title: {bool(article.title)}, Content: {len(article.content) if article.content else 0}, Summary: {len(article.summary) if article.summary else 0}")
# #                 return None
                
# #         except Exception as e:
# #             logger.error(f"Error scraping Dantri article {url}: {e}")
# #             return None

# # class VnExpressScraper(NewsScraper):
# #     """Scraper cho báo VnExpress - Nâng cấp để lấy nhiều dữ liệu hơn"""
    
# #     def __init__(self):
# #         super().__init__()
# #         self.base_url = "https://vnexpress.net"
# #         self.categories = {
# #             "thoi-su": "Thời sự",
# #             "goc-nhin": "Góc nhìn", 
# #             "the-gioi": "Thế giới",
# #             "kinh-doanh": "Kinh doanh",
# #             "bat-dong-san": "Bất động sản",
# #             "khoa-hoc": "Khoa học",
# #             "giai-tri": "Giải trí",
# #             "the-thao": "Thể thao",
# #             "phap-luat": "Pháp luật",
# #             "giao-duc": "Giáo dục",
# #             "suc-khoe": "Sức khỏe",
# #             "doi-song": "Đời sống",
# #             "du-lich": "Du lịch",
# #             "so-hoa": "Số hóa",
# #             "oto-xe-may": "Ô tô - Xe máy",
# #             "startup": "Startup",
# #             "y-kien": "Ý kiến",
# #             "tam-su": "Tâm sự"
# #         }
    
# #     def get_category_articles(self, category: str, limit: int = 50) -> List[str]:
# #         """Lấy nhiều bài báo từ một chuyên mục VnExpress"""
# #         urls = set()
        
# #         # Trang chính của chuyên mục
# #         category_url = f"{self.base_url}/{category}"
# #         logger.info(f"Fetching VnExpress category: {category_url}")
# #         urls.update(self._extract_vnexpress_links(category_url))
        
# #         # Thử các trang phân trang
# #         for page in range(2, 6):
# #             paginated_url = f"{self.base_url}/{category}-p{page}"
# #             page_links = self._extract_vnexpress_links(paginated_url)
# #             urls.update(page_links)
            
# #             if not page_links:
# #                 break
# #             time.sleep(1)
        
# #         logger.info(f"Total VnExpress URLs for {category}: {len(urls)}")
# #         return list(urls)[:limit]
    
# #     def _extract_vnexpress_links(self, url: str) -> set:
# #         """Trích xuất link từ trang VnExpress"""
# #         soup = self.get_page(url)
# #         if not soup:
# #             return set()
        
# #         found_links = set()
        
# #         # VnExpress có cấu trúc khá ổn định
# #         selectors = [
# #             'h1.title-news a',
# #             'h2.title-news a',
# #             'h3.title-news a',
# #             '.item-news h3 a',
# #             '.item-news-common h3 a',
# #             '.title-folder a',
# #             'a[href*=".html"]'
# #         ]
        
# #         for selector in selectors:
# #             try:
# #                 links = soup.select(selector)
# #                 for link in links:
# #                     href = link.get('href', '').strip()
# #                     title = link.get_text().strip()
                    
# #                     if href and title and len(title) > 15:
# #                         if href.startswith('/'):
# #                             full_url = urljoin(self.base_url, href)
# #                         elif href.startswith('http') and 'vnexpress.net' in href:
# #                             full_url = href
# #                         else:
# #                             continue
                        
# #                         if self.is_valid_article_url(full_url):
# #                             found_links.add(full_url)
# #             except Exception as e:
# #                 logger.warning(f"Error with VnExpress selector {selector}: {e}")
        
# #         return found_links
    
# #     def is_valid_article_url(self, url: str) -> bool:
# #         """Kiểm tra URL VnExpress hợp lệ"""
# #         if not url or '.html' not in url:
# #             return False
        
# #         excluded_patterns = ['/tag/', '/search/', '/page/', '/video/', '/photo/', 
# #                            '/infographic/', '/live/', '/topic/', '/author/']
# #         return not any(pattern in url for pattern in excluded_patterns)
    
# #     def scrape_article(self, url: str) -> Optional[NewsArticle]:
# #         """Scrape bài báo VnExpress với tóm tắt tự động"""
# #         soup = self.get_page(url)
# #         if not soup:
# #             return None
        
# #         article = NewsArticle()
# #         article.url = url
# #         article.source = "vnexpress"
# #         article.id = self.generate_id(url)
        
# #         try:
# #             # Tiêu đề
# #             title_elem = soup.find('h1', class_='title-detail') or soup.find('h1')
# #             if title_elem:
# #                 article.title = self.clean_text(title_elem.get_text())
            
# #             # Mô tả ngắn (lấy từ trang nếu có)
# #             description_elem = soup.find('p', class_='description') or soup.find('div', class_='description')
# #             if description_elem:
# #                 article.summary = self.clean_text(description_elem.get_text())
            
# #             # Nội dung chính
# #             content_elem = soup.find('article', class_='fck_detail') or soup.find('div', class_='fck_detail')
# #             if content_elem:
# #                 # Loại bỏ các thẻ không cần thiết
# #                 for unwanted in content_elem(["script", "style", "table", "iframe", "noscript"]):
# #                     unwanted.decompose()
                
# #                 # Loại bỏ div quảng cáo
# #                 for ad in content_elem.select('[class*="ads"], [class*="advertisement"], [id*="ads"]'):
# #                     ad.decompose()
                
# #                 # Lấy nội dung từ các thẻ p
# #                 paragraphs = content_elem.find_all('p')
# #                 if paragraphs:
# #                     # Lọc các paragraph có nội dung thực
# #                     valid_paragraphs = [
# #                         p.get_text().strip() 
# #                         for p in paragraphs 
# #                         if p.get_text().strip() and len(p.get_text().strip()) > 20
# #                     ]
# #                     content_text = ' '.join(valid_paragraphs)
# #                     article.content = self.clean_text(content_text)
            
# #             # Tác giả
# #             author_elem = soup.find('p', class_='author_mail') or soup.find('strong')
# #             if author_elem:
# #                 article.author = self.clean_text(author_elem.get_text())
            
# #             # Thời gian
# #             time_elem = soup.find('span', class_='date') or soup.find('time')
# #             if time_elem:
# #                 article.publish_date = self.clean_text(time_elem.get_text())
            
# #             # Hình ảnh - Ưu tiên lấy từ content
# #             img_url = ""
            
# #             # Tìm ảnh trong content trước
# #             if content_elem:
# #                 figure_elem = content_elem.find('figure') or content_elem.find('picture')
# #                 if figure_elem:
# #                     img_tag = figure_elem.find('img')
# #                     if img_tag:
# #                         img_url = img_tag.get('data-src') or img_tag.get('src', '')
            
# #             # Nếu không có, tìm ảnh ở vị trí khác
# #             if not img_url:
# #                 img_elem = soup.find('img', class_='lazy') or soup.find('picture')
# #                 if img_elem:
# #                     if img_elem.name == 'img':
# #                         img_url = img_elem.get('data-src') or img_elem.get('src', '')
# #                     else:
# #                         img_tag = img_elem.find('img')
# #                         if img_tag:
# #                             img_url = img_tag.get('data-src') or img_tag.get('src', '')
            
# #             # Validate và lưu URL ảnh
# #             if img_url and not img_url.startswith('data:'):
# #                 if not any(x in img_url.lower() for x in ['logo', 'icon', 'avatar', 'sprite']):
# #                     article.image_url = img_url
            
# #             # Chuyên mục
# #             for cat_key, cat_name in self.categories.items():
# #                 if cat_key in url:
# #                     article.category = cat_name
# #                     break
            
# #             # Tạo summary tự động từ content nếu cần
# #             if article.content:
# #                 # Nếu không có summary hoặc summary quá ngắn/dài
# #                 if not article.summary or len(article.summary.split()) < 30 or len(article.summary.split()) > 150:
# #                     summarizer = TextSummarizer()
# #                     auto_summary = summarizer.generate_summary_from_content(article.content, summary_length=100)
                    
# #                     if auto_summary and len(auto_summary) > 50:
# #                         article.summary = auto_summary
# #                         logger.info(f"  VnExpress auto-generated summary: {len(article.summary.split())} words")
            
# #             # Kiểm tra chất lượng
# #             if article.title and (article.content or article.summary):
# #                 logger.info(f"✓ VnExpress: {article.title[:50]}...")
# #                 return article
# #             return None
            
# #         except Exception as e:
# #             logger.error(f"Error scraping VnExpress article {url}: {e}")
# #             return None


# # class NewsCrawler:
# #     """Main crawler class với tích hợp MongoDB"""
    
# #     def __init__(self, mongodb_connection_string: str):
# #         self.dantri_scraper = DantriScraper()
# #         self.vnexpress_scraper = VnExpressScraper()
# #         self.mongodb_handler = MongoDBHandler(mongodb_connection_string)
# #         self.text_summarizer = TextSummarizer()
# #         self.articles = []
    
# #     def crawl_dantri(self, categories: List[str] = None, limit_per_category: int = 20, 
# #                      save_to_db: bool = True) -> List[NewsArticle]:
# #         """Crawl tin tức từ Dân Trí và lưu vào MongoDB"""
# #         if categories is None:
# #             categories = list(self.dantri_scraper.categories.keys())  # Lấy TẤT CẢ chuyên mục
        
# #         articles = []
# #         total_categories = len(categories)
        
# #         for i, category in enumerate(categories, 1):
# #             logger.info(f"[{i}/{total_categories}] Crawling Dantri category: {category}")
            
# #             try:
# #                 urls = self.dantri_scraper.get_category_articles(category, limit_per_category * 2)  # Lấy nhiều URL hơn
# #                 logger.info(f"Found {len(urls)} URLs for category {category}")
                
# #                 successful_articles = 0
# #                 category_articles = []
                
# #                 for j, url in enumerate(urls, 1):
# #                     logger.info(f"  [{j}/{len(urls)}] Processing: {url}")
                    
# #                     article = self.dantri_scraper.scrape_article(url)
# #                     if article and article.title:
# #                         articles.append(article)
# #                         category_articles.append(article)
# #                         successful_articles += 1
# #                         logger.info(f"  ✓ Added: {article.title[:50]}...")
                        
# #                         # Dừng khi đã đủ số lượng bài báo cho chuyên mục này
# #                         if successful_articles >= limit_per_category:
# #                             break
# #                     else:
# #                         logger.warning(f"  ✗ Failed to scrape: {url}")
                    
# #                     # Delay ngẫu nhiên để tránh quá tải
# #                     time.sleep(random.uniform(1, 3))
                
# #                 # Lưu batch articles của category này vào MongoDB
# #                 if save_to_db and category_articles:
# #                     save_result = self.mongodb_handler.save_articles_batch(category_articles)
# #                     logger.info(f"MongoDB save result for {category}: {save_result}")
                
# #                 logger.info(f"✓ Category {category}: {successful_articles}/{len(urls)} articles successfully scraped")
                
# #             except Exception as e:
# #                 logger.error(f"Error processing category {category}: {e}")
# #                 continue
        
# #         logger.info(f"Dantri crawling completed: {len(articles)} total articles")
# #         return articles
    
# #     def crawl_vnexpress(self, categories: List[str] = None, limit_per_category: int = 20,
# #                        save_to_db: bool = True) -> List[NewsArticle]:
# #         """Crawl tin tức từ VnExpress và lưu vào MongoDB"""
# #         if categories is None:
# #             categories = list(self.vnexpress_scraper.categories.keys())  # Lấy TẤT CẢ chuyên mục
        
# #         articles = []
# #         total_categories = len(categories)
        
# #         for i, category in enumerate(categories, 1):
# #             logger.info(f"[{i}/{total_categories}] Crawling VnExpress category: {category}")
            
# #             try:
# #                 urls = self.vnexpress_scraper.get_category_articles(category, limit_per_category * 2)
# #                 logger.info(f"Found {len(urls)} URLs for category {category}")
                
# #                 successful_articles = 0
# #                 category_articles = []
                
# #                 for j, url in enumerate(urls, 1):
# #                     logger.info(f"  [{j}/{len(urls)}] Processing: {url}")
                    
# #                     article = self.vnexpress_scraper.scrape_article(url)
# #                     if article and article.title:
# #                         articles.append(article)
# #                         category_articles.append(article)
# #                         successful_articles += 1
# #                         logger.info(f"  ✓ Added: {article.title[:50]}...")
                        
# #                         if successful_articles >= limit_per_category:
# #                             break
# #                     else:
# #                         logger.warning(f"  ✗ Failed to scrape: {url}")
                    
# #                     time.sleep(random.uniform(0.5, 2))
                
# #                 # Lưu batch articles của category này vào MongoDB
# #                 if save_to_db and category_articles:
# #                     save_result = self.mongodb_handler.save_articles_batch(category_articles)
# #                     logger.info(f"MongoDB save result for {category}: {save_result}")
                
# #                 logger.info(f"✓ Category {category}: {successful_articles}/{len(urls)} articles successfully scraped")
                
# #             except Exception as e:
# #                 logger.error(f"Error processing VnExpress category {category}: {e}")
# #                 continue
        
# #         logger.info(f"VnExpress crawling completed: {len(articles)} total articles")
# #         return articles
    
# #     def crawl_all_comprehensive(self, dantri_categories: List[str] = None, vnexpress_categories: List[str] = None, 
# #                                limit_per_category: int = 15, save_to_db: bool = True) -> List[NewsArticle]:
# #         """Crawl toàn diện từ cả hai nguồn với tất cả chuyên mục và lưu vào MongoDB"""
# #         logger.info("=== STARTING COMPREHENSIVE NEWS CRAWLING WITH MONGODB ===")
        
# #         all_articles = []
        
# #         # Nếu không chỉ định categories thì lấy tất cả
# #         if dantri_categories is None:
# #             dantri_categories = list(self.dantri_scraper.categories.keys())
# #         if vnexpress_categories is None:
# #             vnexpress_categories = list(self.vnexpress_scraper.categories.keys())
        
# #         logger.info(f"Dantri categories to crawl: {len(dantri_categories)} - {dantri_categories}")
# #         logger.info(f"VnExpress categories to crawl: {len(vnexpress_categories)} - {vnexpress_categories}")
        
# #         # Crawl Dantri
# #         logger.info("\n🔍 Starting Dantri crawling...")
# #         dantri_articles = self.crawl_dantri(dantri_categories, limit_per_category, save_to_db)
# #         all_articles.extend(dantri_articles)
        
# #         # Nghỉ giữa hai website
# #         logger.info("⏱️ Resting between websites...")
# #         time.sleep(5)
        
# #         # Crawl VnExpress
# #         logger.info("\n🔍 Starting VnExpress crawling...")
# #         vnexpress_articles = self.crawl_vnexpress(vnexpress_categories, limit_per_category, save_to_db)
# #         all_articles.extend(vnexpress_articles)
        
# #         # Thống kê kết quả
# #         self._print_crawling_statistics(all_articles)
        
# #         # In thống kê MongoDB
# #         if save_to_db:
# #             self._print_mongodb_statistics()
        
# #         return all_articles
    
# #     def _print_crawling_statistics(self, articles: List[NewsArticle]):
# #         """In thống kê chi tiết về kết quả crawling"""
# #         logger.info("\n" + "="*80)
# #         logger.info("📊 CRAWLING STATISTICS")
# #         logger.info("="*80)
        
# #         total = len(articles)
# #         dantri_count = len([a for a in articles if a.source == "dantri"])
# #         vnexpress_count = len([a for a in articles if a.source == "vnexpress"])
        
# #         logger.info(f"Total articles crawled: {total}")
# #         logger.info(f"📰 Dantri articles: {dantri_count}")
# #         logger.info(f"📰 VnExpress articles: {vnexpress_count}")
        
# #         # Thống kê theo chuyên mục
# #         category_stats = {}
# #         for article in articles:
# #             cat = article.category or "Unknown"
# #             source = article.source
# #             key = f"{source}: {cat}"
# #             category_stats[key] = category_stats.get(key, 0) + 1
        
# #         logger.info("\n📋 Articles by category and source:")
# #         for cat, count in sorted(category_stats.items()):
# #             logger.info(f"  {cat}: {count} articles")
        
# #         # Thống kê chất lượng
# #         articles_with_content = len([a for a in articles if a.content and len(a.content) > 100])
# #         articles_with_summary = len([a for a in articles if a.summary])
# #         articles_with_author = len([a for a in articles if a.author])
# #         articles_with_image = len([a for a in articles if a.image_url])
        
# #         logger.info(f"\n📈 Content quality statistics:")
# #         logger.info(f"  Articles with full content: {articles_with_content}/{total} ({articles_with_content/total*100:.1f}%)")
# #         logger.info(f"  Articles with summary: {articles_with_summary}/{total} ({articles_with_summary/total*100:.1f}%)")
# #         logger.info(f"  Articles with author: {articles_with_author}/{total} ({articles_with_author/total*100:.1f}%)")
# #         logger.info(f"  Articles with image: {articles_with_image}/{total} ({articles_with_image/total*100:.1f}%)")
        
# #         logger.info("="*80)
    
# #     def _print_mongodb_statistics(self):
# #         """In thống kê MongoDB"""
# #         try:
# #             stats = self.mongodb_handler.get_statistics()
# #             logger.info("\n" + "="*50)
# #             logger.info("🗄️  MONGODB STATISTICS")
# #             logger.info("="*50)
# #             logger.info(f"Total articles in database: {stats['total_articles']}")
            
# #             logger.info("\nBy source:")
# #             for source_stat in stats['by_source']:
# #                 source = source_stat['_id']
# #                 count = source_stat['count']
# #                 categories = len(source_stat['categories'])
# #                 logger.info(f"  {source}: {count} articles, {categories} categories")
            
# #             logger.info("\nBy category and source:")
# #             for cat_stat in stats['by_category']:
# #                 source = cat_stat['_id']['source']
# #                 category = cat_stat['_id']['category']
# #                 count = cat_stat['count']
# #                 logger.info(f"  {source} - {category}: {count} articles")
            
# #             logger.info("="*50)
# #         except Exception as e:
# #             logger.error(f"Error getting MongoDB statistics: {e}")
    
# #     def save_to_json_backup(self, articles: List[NewsArticle], filename: str = None):
# #         """Lưu dữ liệu backup vào file JSON (ngoài MongoDB)"""
# #         if filename is None:
# #             timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
# #             filename = f"news_backup_{timestamp}.json"
        
# #         # Tạo metadata
# #         metadata = {
# #             "backup_info": {
# #                 "timestamp": datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
# #                 "total_articles": len(articles),
# #                 "sources": {
# #                     "dantri": len([a for a in articles if a.source == "dantri"]),
# #                     "vnexpress": len([a for a in articles if a.source == "vnexpress"])
# #                 },
# #                 "categories": list(set([a.category for a in articles if a.category]))
# #             },
# #             "articles": [article.to_dict() for article in articles]
# #         }
        
# #         with open(filename, 'w', encoding='utf-8') as f:
# #             json.dump(metadata, f, ensure_ascii=False, indent=2)
        
# #         logger.info(f"💾 Saved backup {len(articles)} articles to {filename}")
# #         return filename
    
# #     def get_recent_articles_from_db(self, limit: int = 10, source: str = None) -> List[Dict]:
# #         """Lấy các bài báo mới nhất từ MongoDB"""
# #         return self.mongodb_handler.get_latest_articles(limit, source)
    
# #     def search_articles_in_db(self, keyword: str, limit: int = 20) -> List[Dict]:
# #         """Tìm kiếm bài báo trong MongoDB"""
# #         return self.mongodb_handler.search_articles(keyword, limit)
    
# #     def cleanup_old_articles(self, days: int = 30) -> int:
# #         """Xóa các bài báo cũ"""
# #         return self.mongodb_handler.cleanup_old_articles(days)
    
# #     def close_db_connection(self):
# #         """Đóng kết nối MongoDB"""
# #         self.mongodb_handler.close_connection()


# # class TextSummarizer:
# #     """Class để tóm tắt văn bản tiếng Việt"""
    
# #     def __init__(self):
# #         # Stopwords tiếng Việt phổ biến
# #         self.stopwords = set([
# #             'của', 'và', 'có', 'được', 'trong', 'là', 'các', 'với', 'cho', 
# #             'đã', 'từ', 'này', 'những', 'để', 'một', 'người', 'không', 'như',
# #             'đến', 'về', 'theo', 'khi', 'bị', 'ngày', 'năm', 'tại', 'bởi',
# #             'trên', 'sau', 'trước', 'nếu', 'thì', 'vì', 'nhưng', 'mà', 'hoặc',
# #             'hay', 'nên', 'phải', 'nơi', 'cũng', 'rất', 'nhiều', 'lại', 'đang',
# #             'ở', 'bằng', 'việc', 'vào', 'ra', 'nào', 'ai', 'gì', 'sao', 'đâu',
# #             'nào', 'thế', 'vậy', 'chỉ', 'còn', 'đều', 'chưa', 'sẽ', 'thành'
# #         ])
    
# #     def clean_sentence(self, sentence: str) -> str:
# #         """Làm sạch câu"""
# #         # Loại bỏ khoảng trắng thừa
# #         sentence = re.sub(r'\s+', ' ', sentence.strip())
# #         return sentence
    
# #     def split_sentences(self, text: str) -> List[str]:
# #         """Tách văn bản thành các câu"""
# #         # Tách theo dấu chấm, chấm than, chấm hỏi
# #         sentences = re.split(r'[.!?]+', text)
# #         # Làm sạch và loại bỏ câu quá ngắn
# #         sentences = [self.clean_sentence(s) for s in sentences if len(s.strip()) > 20]
# #         return sentences
    
# #     def calculate_word_frequency(self, text: str) -> Dict[str, int]:
# #         """Tính tần suất từ (bỏ qua stopwords)"""
# #         # Chuyển về chữ thường và tách từ
# #         words = re.findall(r'\b\w+\b', text.lower())
# #         # Loại bỏ stopwords và từ quá ngắn
# #         words = [w for w in words if w not in self.stopwords and len(w) > 2]
# #         # Đếm tần suất
# #         return Counter(words)
    
# #     def score_sentences(self, sentences: List[str], word_freq: Dict[str, int]) -> Dict[str, float]:
# #         """Tính điểm cho mỗi câu dựa trên tần suất từ"""
# #         sentence_scores = {}
        
# #         for sentence in sentences:
# #             words = re.findall(r'\b\w+\b', sentence.lower())
# #             words = [w for w in words if w not in self.stopwords and len(w) > 2]
            
# #             if len(words) == 0:
# #                 continue
            
# #             # Tính điểm = tổng tần suất các từ / số lượng từ
# #             score = sum(word_freq.get(word, 0) for word in words) / len(words)
# #             sentence_scores[sentence] = score
        
# #         return sentence_scores
    
# #     def summarize(self, text: str, target_words: int = 100, tolerance: int = 20) -> str:
# #         """
# #         Tóm tắt văn bản
        
# #         Args:
# #             text: Văn bản cần tóm tắt
# #             target_words: Số từ mục tiêu (mặc định 100)
# #             tolerance: Độ chênh lệch cho phép (mặc định 20)
        
# #         Returns:
# #             Văn bản đã tóm tắt
# #         """
# #         if not text or len(text.strip()) < 100:
# #             return text
        
# #         # Tách câu
# #         sentences = self.split_sentences(text)
        
# #         if len(sentences) <= 2:
# #             return text
        
# #         # Tính tần suất từ
# #         word_freq = self.calculate_word_frequency(text)
        
# #         # Tính điểm cho các câu
# #         sentence_scores = self.score_sentences(sentences, word_freq)
        
# #         # Sắp xếp câu theo điểm
# #         sorted_sentences = sorted(sentence_scores.items(), key=lambda x: x[1], reverse=True)
        
# #         # Chọn các câu quan trọng nhất
# #         summary_sentences = []
# #         current_word_count = 0
# #         min_words = target_words - tolerance
# #         max_words = target_words + tolerance
        
# #         for sentence, score in sorted_sentences:
# #             sentence_word_count = len(sentence.split())
            
# #             # Thêm câu nếu chưa vượt quá giới hạn
# #             if current_word_count + sentence_word_count <= max_words:
# #                 summary_sentences.append(sentence)
# #                 current_word_count += sentence_word_count
                
# #                 # Dừng nếu đã đủ số từ tối thiểu
# #                 if current_word_count >= min_words:
# #                     break
# #             elif current_word_count < min_words:
# #                 # Nếu chưa đủ từ tối thiểu thì vẫn thêm
# #                 summary_sentences.append(sentence)
# #                 current_word_count += sentence_word_count
# #                 break
        
# #         # Sắp xếp lại theo thứ tự xuất hiện trong văn bản gốc
# #         summary_sentences.sort(key=lambda x: sentences.index(x))
        
# #         # Ghép lại thành văn bản
# #         summary = '. '.join(summary_sentences)
# #         if summary and not summary.endswith('.'):
# #             summary += '.'
        
# #         return summary
    
# #     def generate_summary_from_content(self, content: str, summary_length: int = 100) -> str:
# #         """
# #         Tạo summary từ content nếu content có sẵn
        
# #         Args:
# #             content: Nội dung đầy đủ
# #             summary_length: Độ dài mong muốn (80-120 từ)
        
# #         Returns:
# #             Bản tóm tắt
# #         """
# #         if not content or len(content.strip()) < 100:
# #             return ""
        
# #         return self.summarize(content, target_words=summary_length, tolerance=20)



# # # Example usage với MongoDB
# # if __name__ == "__main__":
# #     print("🚀 Starting Vietnamese News Crawler with MongoDB")
# #     print("="*60)
    
# #     # Chuỗi kết nối MongoDB
# #     MONGODB_CONNECTION = "mongodb+srv://namvn18800_db:0968271051Tn@cluster0.omaivak.mongodb.net/"
    
# #     try:
# #         # Tạo crawler với MongoDB
# #         crawler = NewsCrawler(MONGODB_CONNECTION)
        
# #         # Lựa chọn mode crawling
# #         print("\n📋 Choose crawling mode:")
# #         print("1. Test mode (few categories, 5 articles each)")
# #         print("2. Medium mode (more categories, 10 articles each)")
# #         print("3. Full comprehensive mode (all categories, 15 articles each)")
# #         print("4. View database statistics only")
# #         print("5. Search articles in database")
# #         print("6. Get latest articles from database")
        
# #         mode = input("\nEnter mode (1/2/3/4/5/6) [default: 2]: ").strip() or "2"
        
# #         if mode == "4":
# #             # Chỉ xem thống kê
# #             crawler._print_mongodb_statistics()
            
# #         elif mode == "5":
# #             # Tìm kiếm
# #             keyword = input("Enter search keyword: ").strip()
# #             if keyword:
# #                 results = crawler.search_articles_in_db(keyword, 10)
# #                 print(f"\n🔍 Found {len(results)} articles for '{keyword}':")
# #                 for i, article in enumerate(results, 1):
# #                     print(f"\n--- Result {i} ---")
# #                     print(f"Source: {article['source']}")
# #                     print(f"Title: {article['title']}")
# #                     print(f"Category: {article.get('category', 'Unknown')}")
# #                     print(f"Date: {article.get('publish_date', 'Unknown')}")
# #                     print(f"URL: {article['url']}")
                    
# #         elif mode == "6":
# #             # Xem bài mới nhất
# #             count = int(input("How many latest articles? [default: 10]: ").strip() or "10")
# #             results = crawler.get_recent_articles_from_db(count)
# #             print(f"\n📰 Latest {len(results)} articles:")
# #             for i, article in enumerate(results, 1):
# #                 print(f"\n--- Article {i} ---")
# #                 print(f"Source: {article['source']}")
# #                 print(f"Title: {article['title']}")
# #                 print(f"Category: {article.get('category', 'Unknown')}")
# #                 print(f"Crawl time: {article['crawl_timestamp']}")
                
# #         else:
# #             # Crawling modes
# #             if mode == "1":
# #                 # Test mode
# #                 articles = crawler.crawl_all_comprehensive(
# #                     dantri_categories=["xa-hoi", "kinh-doanh", "the-thao"], 
# #                     vnexpress_categories=["thoi-su", "kinh-doanh", "the-thao"],
# #                     limit_per_category=5,
# #                     save_to_db=True
# #                 )
# #             elif mode == "3":
# #                 # Full comprehensive mode
# #                 articles = crawler.crawl_all_comprehensive(
# #                     limit_per_category=15,
# #                     save_to_db=True
# #                 )
# #             else:
# #                 # Medium mode (default)
# #                 popular_categories_dantri = [
# #                     "xa-hoi", "kinh-doanh", "the-gioi", "the-thao", 
# #                     "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
# #                 ]
# #                 popular_categories_vnexpress = [
# #                     "thoi-su", "kinh-doanh", "the-gioi", "the-thao",
# #                     "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
# #                 ]
                
# #                 articles = crawler.crawl_all_comprehensive(
# #                     dantri_categories=popular_categories_dantri,
# #                     vnexpress_categories=popular_categories_vnexpress,
# #                     limit_per_category=10,
# #                     save_to_db=True
# #                 )
            
# #             # Tạo file backup JSON
# #             backup_file = crawler.save_to_json_backup(articles)
            
# #             print(f"\n✅ Crawling completed successfully!")
# #             print(f"📊 Total articles crawled: {len(articles)}")
# #             print(f"🗄️  Articles saved to MongoDB")
# #             print(f"💾 Backup saved to: {backup_file}")
            
# #             # Hiển thị một vài mẫu
# #             if articles:
# #                 print(f"\n📰 Sample articles:")
# #                 for i, article in enumerate(articles[:3], 1):
# #                     print(f"\n--- Sample {i} ---")
# #                     print(f"Source: {article.source}")
# #                     print(f"Category: {article.category}")
# #                     print(f"Title: {article.title}")
# #                     print(f"Summary: {article.summary[:100] + '...' if article.summary else 'No summary'}")
# #                     print(f"Content length: {len(article.content) if article.content else 0} characters")
# #                     print(f"Author: {article.author or 'Unknown'}")
# #                     print(f"Date: {article.publish_date or 'Unknown'}")
        
# #         # Hiển thị thống kê MongoDB cuối cùng
# #         print(f"\n📊 Final MongoDB Statistics:")
# #         crawler._print_mongodb_statistics()
        
# #     except Exception as e:
# #         logger.error(f"❌ Main execution error: {e}")
# #         print(f"Error: {e}")
        
# #     finally:
# #         # Đóng kết nối database
# #         try:
# #             crawler.close_db_connection()
# #         except:
# #             pass
        
# #     print(f"\n🎉 Program completed!")




# import requests
# from bs4 import BeautifulSoup
# import json
# import time
# from datetime import datetime
# from urllib.parse import urljoin, urlparse
# import logging
# import re
# from typing import List, Dict, Optional
# import hashlib
# import random
# from pymongo import MongoClient
# from pymongo.errors import ConnectionFailure, DuplicateKeyError, BulkWriteError
# import os

# # Thiết lập logging
# logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
# logger = logging.getLogger(__name__)

# class NewsArticle:
#     """Class để lưu thông tin một bài báo"""
#     def __init__(self):
#         self.id = ""
#         self.url = ""
#         self.source = ""
#         self.title = ""
#         self.summary = ""
#         self.content = ""
#         self.author = ""
#         self.publish_date = ""
#         self.category = ""
#         self.tags = []
#         self.image_url = ""
#         self.view_count = ""
#         self.crawl_timestamp = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    
#     def to_dict(self) -> Dict:
#         """Chuyển đổi object thành dictionary cho MongoDB"""
#         return {
#             "_id": self.id,  # MongoDB sẽ sử dụng field này làm primary key
#             "url": self.url,
#             "source": self.source,
#             "title": self.title,
#             "summary": self.summary,
#             "content": self.content,
#             "author": self.author,
#             "publish_date": self.publish_date,
#             "category": self.category,
#             "tags": self.tags,
#             "image_url": self.image_url,
#             "view_count": self.view_count,
#             "crawl_timestamp": self.crawl_timestamp
#         }

# class MongoDBHandler:
#     """Class xử lý kết nối và thao tác với MongoDB"""
    
#     def __init__(self, connection_string: str, database_name: str = "news_database"):
#         self.connection_string = connection_string
#         self.database_name = database_name
#         self.client = None
#         self.db = None
#         self.collection = None
#         self.connect()
    
#     def connect(self):
#         """Kết nối đến MongoDB"""
#         try:
#             self.client = MongoClient(self.connection_string)
#             # Test connection
#             self.client.admin.command('ping')
#             self.db = self.client[self.database_name]
#             self.collection = self.db['news_articles']
            
#             # Tạo index cho URL để tránh duplicate
#             self.collection.create_index("url", unique=True)
#             self.collection.create_index("source")
#             self.collection.create_index("category")
#             self.collection.create_index("crawl_timestamp")
            
#             logger.info(f"✅ Connected to MongoDB database: {self.database_name}")
            
#         except ConnectionFailure as e:
#             logger.error(f"❌ Failed to connect to MongoDB: {e}")
#             raise
#         except Exception as e:
#             logger.error(f"❌ Error setting up MongoDB: {e}")
#             raise
    
#     def save_article(self, article: NewsArticle) -> bool:
#         """Lưu một bài báo vào MongoDB"""
#         try:
#             article_dict = article.to_dict()
#             self.collection.insert_one(article_dict)
#             logger.debug(f"✅ Saved article: {article.title[:50]}...")
#             return True
#         except DuplicateKeyError:
#             logger.debug(f"⚠️ Article already exists: {article.url}")
#             return False
#         except Exception as e:
#             logger.error(f"❌ Error saving article: {e}")
#             return False
    
#     def save_articles_batch(self, articles: List[NewsArticle]) -> Dict[str, int]:
#         """Lưu nhiều bài báo cùng lúc (batch insert)"""
#         if not articles:
#             return {"saved": 0, "duplicates": 0, "errors": 0}
        
#         articles_dict = [article.to_dict() for article in articles]
#         saved_count = 0
#         duplicate_count = 0
#         error_count = 0
        
#         try:
#             # Thử insert từng batch nhỏ để xử lý duplicate tốt hơn
#             batch_size = 50
#             for i in range(0, len(articles_dict), batch_size):
#                 batch = articles_dict[i:i + batch_size]
#                 try:
#                     result = self.collection.insert_many(batch, ordered=False)
#                     saved_count += len(result.inserted_ids)
#                     logger.info(f"✅ Batch {i//batch_size + 1}: Saved {len(result.inserted_ids)} articles")
#                 except BulkWriteError as bwe:
#                     # Xử lý các lỗi trong batch
#                     saved_count += bwe.details['nInserted']
#                     for error in bwe.details['writeErrors']:
#                         if error['code'] == 11000:  # Duplicate key error
#                             duplicate_count += 1
#                         else:
#                             error_count += 1
#                             logger.warning(f"Write error: {error}")
                    
#                     logger.info(f"⚠️ Batch {i//batch_size + 1}: {bwe.details['nInserted']} saved, some duplicates/errors")
                
#         except Exception as e:
#             logger.error(f"❌ Error in batch save: {e}")
#             error_count += len(articles_dict)
        
#         logger.info(f"📊 Batch save summary - Saved: {saved_count}, Duplicates: {duplicate_count}, Errors: {error_count}")
#         return {"saved": saved_count, "duplicates": duplicate_count, "errors": error_count}
    
#     def get_articles_count(self, source: str = None, category: str = None) -> int:
#         """Đếm số bài báo trong database"""
#         query = {}
#         if source:
#             query["source"] = source
#         if category:
#             query["category"] = category
        
#         return self.collection.count_documents(query)
    
#     def get_latest_articles(self, limit: int = 10, source: str = None) -> List[Dict]:
#         """Lấy các bài báo mới nhất"""
#         query = {}
#         if source:
#             query["source"] = source
        
#         cursor = self.collection.find(query).sort("crawl_timestamp", -1).limit(limit)
#         return list(cursor)
    
#     def get_articles_by_category(self, category: str, limit: int = 50) -> List[Dict]:
#         """Lấy bài báo theo chuyên mục"""
#         cursor = self.collection.find({"category": category}).limit(limit)
#         return list(cursor)
    
#     def search_articles(self, keyword: str, limit: int = 20) -> List[Dict]:
#         """Tìm kiếm bài báo theo từ khóa"""
#         query = {
#             "$or": [
#                 {"title": {"$regex": keyword, "$options": "i"}},
#                 {"summary": {"$regex": keyword, "$options": "i"}},
#                 {"content": {"$regex": keyword, "$options": "i"}}
#             ]
#         }
#         cursor = self.collection.find(query).limit(limit)
#         return list(cursor)
    
#     def get_statistics(self) -> Dict:
#         """Lấy thống kê tổng quan"""
#         pipeline = [
#             {"$group": {
#                 "_id": "$source",
#                 "count": {"$sum": 1},
#                 "categories": {"$addToSet": "$category"}
#             }}
#         ]
        
#         source_stats = list(self.collection.aggregate(pipeline))
        
#         # Thống kê theo category
#         category_pipeline = [
#             {"$group": {
#                 "_id": {"source": "$source", "category": "$category"},
#                 "count": {"$sum": 1}
#             }}
#         ]
        
#         category_stats = list(self.collection.aggregate(category_pipeline))
        
#         total_articles = self.collection.count_documents({})
        
#         return {
#             "total_articles": total_articles,
#             "by_source": source_stats,
#             "by_category": category_stats
#         }
    
#     def cleanup_old_articles(self, days: int = 30) -> int:
#         """Xóa các bài báo cũ hơn số ngày specified"""
#         from datetime import timedelta
#         cutoff_date = (datetime.now() - timedelta(days=days)).strftime('%Y-%m-%d %H:%M:%S')
        
#         result = self.collection.delete_many({
#             "crawl_timestamp": {"$lt": cutoff_date}
#         })
        
#         deleted_count = result.deleted_count
#         logger.info(f"🧹 Cleaned up {deleted_count} articles older than {days} days")
#         return deleted_count
    
#     def close_connection(self):
#         """Đóng kết nối MongoDB"""
#         if self.client:
#             self.client.close()
#             logger.info("🔒 MongoDB connection closed")

# class NewsScraper:
#     """Base class cho các scraper"""
#     def __init__(self):
#         self.session = requests.Session()
#         self.session.headers.update({
#             'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
#         })
    
#     def get_page(self, url: str) -> Optional[BeautifulSoup]:
#         """Lấy nội dung trang web với retry"""
#         max_retries = 3
#         for attempt in range(max_retries):
#             try:
#                 # Random delay để tránh bị chặn
#                 time.sleep(random.uniform(1, 3))
                
#                 response = self.session.get(url, timeout=15)
#                 response.raise_for_status()
#                 return BeautifulSoup(response.content, 'html.parser')
#             except Exception as e:
#                 logger.warning(f"Attempt {attempt + 1}/{max_retries} failed for {url}: {e}")
#                 if attempt < max_retries - 1:
#                     time.sleep(random.uniform(2, 5))
#                 else:
#                     logger.error(f"Failed to fetch {url} after {max_retries} attempts")
#         return None
    
#     def clean_text(self, text: str) -> str:
#         """Làm sạch văn bản"""
#         if not text:
#             return ""
#         # Loại bỏ khoảng trắng thừa
#         text = re.sub(r'\s+', ' ', text.strip())
#         # Loại bỏ các ký tự đặc biệt
#         text = re.sub(r'[\r\n\t]', ' ', text)
#         return text
    
#     def generate_id(self, url: str) -> str:
#         """Tạo ID duy nhất cho bài báo"""
#         return hashlib.md5(url.encode()).hexdigest()

# class DantriScraper(NewsScraper):
#     """Scraper cho báo Dân Trí - Phiên bản cải tiến toàn diện"""
    
#     def __init__(self):
#         super().__init__()
#         self.base_url = "https://dantri.com.vn"
#         self.categories = {
#             "xa-hoi": "Xã hội",
#             "the-gioi": "Thế giới", 
#             "kinh-doanh": "Kinh doanh",
#             "the-thao": "Thể thao",
#             "giai-tri": "Giải trí",
#             "suc-khoe": "Sức khỏe",
#             "giao-duc": "Giáo dục",
#             "du-lich": "Du lịch",
#             "oto-xe-may": "Ô tô xe máy",
#             "nha-dat": "Nhà đất",
#             "phap-luat": "Pháp luật",
#             "an-ninh": "An ninh",
#             "lao-dong-viec-lam": "Lao động - Việc làm",
#             "van-hoa": "Văn hóa",
#             "tam-su": "Tâm sự",
#             "o-to-xe-may": "Ô tô xe máy"
#         }
    
#     def get_category_articles(self, category: str, limit: int = 50) -> List[str]:
#         """Lấy nhiều bài báo từ một chuyên mục - Cải tiến toàn diện"""
#         urls = set()
        
#         # Lấy từ trang chính của chuyên mục
#         category_url = f"{self.base_url}/{category}.htm"
#         logger.info(f"Fetching from main category page: {category_url}")
#         urls.update(self._extract_links_from_page(category_url))
        
#         # Lấy từ các trang phân trang (trang 2, 3, 4...)
#         for page in range(2, 6):  # Lấy từ trang 2-5
#             paginated_url = f"{self.base_url}/{category}/trang-{page}.htm"
#             logger.info(f"Fetching from paginated page: {paginated_url}")
#             page_links = self._extract_links_from_page(paginated_url)
#             urls.update(page_links)
            
#             # Nếu trang không có link nào thì dừng
#             if not page_links:
#                 break
            
#             time.sleep(1)  # Delay giữa các trang
        
#         # Thử các URL pattern khác cho chuyên mục
#         alternative_patterns = [
#             f"{self.base_url}/{category}/",
#             f"{self.base_url}/{category}/moi-nhat.htm",
#             f"{self.base_url}/{category}/noi-bat.htm"
#         ]
        
#         for alt_url in alternative_patterns:
#             logger.info(f"Trying alternative URL: {alt_url}")
#             alt_links = self._extract_links_from_page(alt_url)
#             urls.update(alt_links)
        
#         logger.info(f"Total unique URLs found for {category}: {len(urls)}")
#         return list(urls)[:limit]
    
#     def _extract_links_from_page(self, url: str) -> set:
#         """Trích xuất tất cả link bài báo từ một trang"""
#         soup = self.get_page(url)
#         if not soup:
#             return set()
        
#         found_links = set()
        
#         # Nhiều selector khác nhau để tìm link bài báo
#         selectors = [
#             # Selector cho tiêu đề bài báo
#             'h1 a[href*=".htm"]',
#             'h2 a[href*=".htm"]', 
#             'h3 a[href*=".htm"]',
#             'h4 a[href*=".htm"]',
            
#             # Selector cho các class phổ biến
#             '.article-title a',
#             '.news-item-title a',
#             '.dt-news__title a',
#             '.item-news h3 a',
#             '.news-item h3 a',
#             '.article-item h3 a',
#             '.story h3 a',
#             '.news-title a',
            
#             # Selector cho layout mới của Dantri
#             '[data-role="article-title"] a',
#             '.dt-list-news .dt-news__title a',
#             '.dt-news-timeline .dt-news__title a',
#             '.dt-news-featured .dt-news__title a',
            
#             # Selector chung cho tất cả link có .htm
#             'a[href*=".htm"]'
#         ]
        
#         # Thử từng selector
#         for selector in selectors:
#             try:
#                 links = soup.select(selector)
#                 for link in links:
#                     href = link.get('href', '').strip()
#                     title = link.get_text().strip()
                    
#                     if href and title and len(title) > 15:  # Tiêu đề phải đủ dài
#                         if href.startswith('/'):
#                             full_url = urljoin(self.base_url, href)
#                         elif href.startswith('http') and 'dantri.com.vn' in href:
#                             full_url = href
#                         else:
#                             continue
                        
#                         if self.is_valid_article_url(full_url):
#                             found_links.add(full_url)
                
#                 if len(found_links) > 20:  # Nếu đã tìm được đủ link thì dừng
#                     break
                    
#             except Exception as e:
#                 logger.warning(f"Error with selector {selector}: {e}")
#                 continue
        
#         # Nếu vẫn ít link, thử tìm tất cả link trong trang
#         if len(found_links) < 10:
#             logger.info("Using fallback method to find more links...")
#             all_links = soup.find_all('a', href=True)
            
#             for link in all_links:
#                 href = link.get('href', '').strip()
#                 title = link.get_text().strip()
                
#                 # Kiểm tra kỹ hơn
#                 if (href and title and 
#                     len(title) > 20 and len(title) < 200 and  # Tiêu đề hợp lý
#                     not title.lower().startswith(('xem thêm', 'đọc tiếp', 'chi tiết', 'video', 'ảnh')) and
#                     self.is_valid_article_url(href)):
                    
#                     if href.startswith('/'):
#                         full_url = urljoin(self.base_url, href)
#                     elif href.startswith('http') and 'dantri.com.vn' in href:
#                         full_url = href
#                     else:
#                         continue
                    
#                     found_links.add(full_url)
        
#         return found_links
    
#     def is_valid_article_url(self, url: str) -> bool:
#         """Kiểm tra URL có phải là bài báo hợp lệ không - Nâng cấp"""
#         if not url or not isinstance(url, str):
#             return False
        
#         # URL phải có .htm
#         if '.htm' not in url.lower():
#             return False
        
#         # Loại trừ các URL không phải bài báo
#         excluded_patterns = [
#             '/tag/', '/tim-kiem/', '/page/', '/ajax/', '/api/',
#             'javascript:', 'mailto:', '#', '/rss', '/amp',
#             '/search', '/category', '/archive', '/sitemap',
#             '/video-', '/photo-', '/infographic-', '/live-',
#             '/tags/', '/author/', '/topic/', '/event/',
#             'facebook.com', 'twitter.com', 'youtube.com'
#         ]
        
#         url_lower = url.lower()
#         if any(pattern in url_lower for pattern in excluded_patterns):
#             return False
        
#         # URL hợp lệ phải có cấu trúc phù hợp
#         if not re.match(r'^https?://[^/]+/[^/]+/.*\.htm', url):
#             return False
        
#         # Kiểm tra độ dài URL hợp lý
#         if len(url) < 30 or len(url) > 200:
#             return False
        
#         return True
    
#     def scrape_article(self, url: str) -> Optional[NewsArticle]:
#         """Scrape một bài báo cụ thể - Phiên bản mạnh mẽ nhất"""
#         logger.info(f"Scraping Dantri article: {url}")
#         soup = self.get_page(url)
#         if not soup:
#             return None
        
#         article = NewsArticle()
#         article.url = url
#         article.source = "dantri"
#         article.id = self.generate_id(url)
        
#         try:
#             # Tiêu đề - Mở rộng nhiều selector hơn
#             title_selectors = [
#                 'h1.title-page',
#                 'h1.dt-details__title', 
#                 'h1.article-title',
#                 'h1.post-title',
#                 '.dt-news__title h1',
#                 '.article-header h1',
#                 '.post-header h1',
#                 'h1[data-role="article-title"]',
#                 '.entry-title h1',
#                 '.content-title h1',
#                 'h1',  # Fallback cuối cùng
#             ]
            
#             for selector in title_selectors:
#                 title_elem = soup.select_one(selector)
#                 if title_elem and title_elem.get_text().strip():
#                     article.title = self.clean_text(title_elem.get_text())
#                     break
            
#             # Mô tả ngắn (sapo)
#             sapo_selectors = [
#                 'h2.singular-sapo',
#                 '.dt-details__sapo',
#                 '.article-sapo',
#                 '.post-sapo',
#                 '.sapo',
#                 '.lead',
#                 '.summary', 
#                 '.description',
#                 '.excerpt',
#                 '[class*="sapo"]',
#                 '[class*="lead"]',
#                 'p.lead'
#             ]
            
#             for selector in sapo_selectors:
#                 sapo_elem = soup.select_one(selector)
#                 if sapo_elem and sapo_elem.get_text().strip():
#                     article.summary = self.clean_text(sapo_elem.get_text())
#                     break
            
#             # Nội dung chính - Cải tiến mạnh mẽ
#             content_selectors = [
#                 'div.singular-content',
#                 '.dt-details__content',
#                 '.article-content',
#                 '.post-content',
#                 '.content',
#                 '.entry-content',
#                 '.article-body',
#                 '.post-body',
#                 '[class*="content"]',
#                 '.detail-content',
#                 '[data-role="article-content"]'
#             ]
            
#             content_text = ""
#             for selector in content_selectors:
#                 content_elem = soup.select_one(selector)
#                 if content_elem:
#                     # Loại bỏ các thẻ không cần thiết
#                     for unwanted in content_elem(["script", "style", "iframe", "noscript"]):
#                         unwanted.decompose()
                    
#                     # Loại bỏ các div quảng cáo
#                     for ad in content_elem.select('[class*="ads"], [class*="advertisement"], [id*="ads"]'):
#                         ad.decompose()
                    
#                     # Ưu tiên lấy nội dung từ các thẻ p
#                     paragraphs = content_elem.find_all('p')
#                     if paragraphs and len(paragraphs) > 1:
#                         content_text = ' '.join([
#                             p.get_text().strip() 
#                             for p in paragraphs 
#                             if p.get_text().strip() and len(p.get_text().strip()) > 20
#                         ])
#                     else:
#                         # Fallback: lấy toàn bộ text
#                         content_text = content_elem.get_text()
                    
#                     if content_text.strip() and len(content_text.strip()) > 100:
#                         article.content = self.clean_text(content_text)
#                         break
            
#             # Nếu không có nội dung, thử lấy từ các thẻ p trực tiếp
#             if not article.content:
#                 main_ps = soup.select('body p')
#                 if len(main_ps) > 5:  # Có đủ đoạn văn
#                     content_text = ' '.join([
#                         p.get_text().strip() 
#                         for p in main_ps 
#                         if p.get_text().strip() and len(p.get_text().strip()) > 30
#                     ])
#                     if len(content_text) > 200:
#                         article.content = self.clean_text(content_text)
            
#             # Tác giả
#             author_selectors = [
#                 '.author-name',
#                 '.dt-details__author',
#                 '.article-author',
#                 '.post-author',
#                 '.author',
#                 '.byline',
#                 '.writer',
#                 '[class*="author"]',
#                 '[data-role="author"]'
#             ]
            
#             for selector in author_selectors:
#                 author_elem = soup.select_one(selector)
#                 if author_elem and author_elem.get_text().strip():
#                     author_text = self.clean_text(author_elem.get_text())
#                     # Loại bỏ các từ không cần thiết
#                     author_text = re.sub(r'^(Theo|Nguồn|Tác giả|Author)[:.\s]*', '', author_text, flags=re.IGNORECASE)
#                     article.author = author_text
#                     break
            
#             # Thời gian đăng
#             time_selectors = [
#                 'time',
#                 '.dt-details__time',
#                 '.article-time',
#                 '.post-time',
#                 '.time',
#                 '.date',
#                 '.publish-date',
#                 '[class*="time"]',
#                 '[class*="date"]',
#                 '[datetime]'
#             ]
            
#             for selector in time_selectors:
#                 time_elem = soup.select_one(selector)
#                 if time_elem:
#                     time_text = time_elem.get('datetime') or time_elem.get_text().strip()
#                     if time_text:
#                         article.publish_date = self.clean_text(time_text)
#                         break
            
#             # Hình ảnh
#             img_selectors = [
#                 '.dt-details__image img',
#                 '.article-image img',
#                 '.singular-image img',
#                 '.post-image img',
#                 '.featured-image img',
#                 '.main-image img',
#                 'img.lazy',
#                 'img[src*="dantri"]',
#                 '.content img',
#                 'figure img'
#             ]
            
#             for selector in img_selectors:
#                 img_elem = soup.select_one(selector)
#                 if img_elem:
#                     img_url = (img_elem.get('data-src') or 
#                              img_elem.get('src') or 
#                              img_elem.get('data-lazy-src') or '')
                    
#                     if img_url and not img_url.startswith('data:'):
#                         if img_url.startswith('/'):
#                             article.image_url = urljoin(self.base_url, img_url)
#                         else:
#                             article.image_url = img_url
#                         break
            
#             # Chuyên mục từ URL
#             for cat_key, cat_name in self.categories.items():
#                 if cat_key in url:
#                     article.category = cat_name
#                     break
            
#             # Tags - SỬA LỖI: Chỉ lấy từ breadcrumb, loại bỏ các tag không liên quan
#             try:
#                 # Chỉ lấy tags từ breadcrumb hoặc các thẻ tag thật sự trong bài báo
#                 tag_elements = soup.select('.breadcrumb a, .dt-breadcrumb a')
                
#                 if tag_elements:
#                     # Lọc bỏ các link không phải tag
#                     valid_tags = []
#                     for tag in tag_elements[1:]:  # Bỏ qua link đầu tiên (thường là trang chủ)
#                         tag_text = self.clean_text(tag.get_text())
#                         tag_href = tag.get('href', '')
                        
#                         # Chỉ lấy nếu là chuyên mục/tag thật, không phải link khác
#                         if (tag_text and 
#                             len(tag_text) > 2 and 
#                             len(tag_text) < 50 and
#                             not any(excluded in tag_href.lower() for excluded in 
#                                    ['/page/', '/search', '/author', 'javascript:', 'mailto:', 'facebook', 'twitter'])):
#                             valid_tags.append(tag_text)
                    
#                     # Giới hạn số lượng tags (tối đa 10 tags)
#                     article.tags = valid_tags[:10]
                
#                 # Nếu không có từ breadcrumb, thử lấy từ các thẻ tag chuyên dụng
#                 if not article.tags:
#                     tag_elements = soup.select('.article-tags a, .tags-list a, [class*="tag-"] a')
#                     if tag_elements:
#                         article.tags = [
#                             self.clean_text(tag.get_text()) 
#                             for tag in tag_elements[:10]  # Giới hạn 10 tags
#                             if tag.get_text().strip() and len(tag.get_text().strip()) > 2
#                         ]
#             except:
#                 pass
            
#             # Kiểm tra chất lượng bài báo
#             is_valid = (
#                 article.title and len(article.title) > 10 and
#                 (article.content and len(article.content) > 100) or
#                 (article.summary and len(article.summary) > 50)
#             )
            
#             if is_valid:
#                 logger.info(f"✓ Successfully scraped: {article.title[:50]}...")
#                 return article
#             else:
#                 logger.warning(f"✗ Article quality insufficient - Title: {bool(article.title)}, Content: {len(article.content) if article.content else 0}, Summary: {len(article.summary) if article.summary else 0}")
#                 return None
                
#         except Exception as e:
#             logger.error(f"Error scraping Dantri article {url}: {e}")
#             return None

# class VnExpressScraper(NewsScraper):
#     """Scraper cho báo VnExpress - Nâng cấp để lấy nhiều dữ liệu hơn"""
    
#     def __init__(self):
#         super().__init__()
#         self.base_url = "https://vnexpress.net"
#         self.categories = {
#             "thoi-su": "Thời sự",
#             "goc-nhin": "Góc nhìn", 
#             "the-gioi": "Thế giới",
#             "kinh-doanh": "Kinh doanh",
#             "bat-dong-san": "Bất động sản",
#             "khoa-hoc": "Khoa học",
#             "giai-tri": "Giải trí",
#             "the-thao": "Thể thao",
#             "phap-luat": "Pháp luật",
#             "giao-duc": "Giáo dục",
#             "suc-khoe": "Sức khỏe",
#             "doi-song": "Đời sống",
#             "du-lich": "Du lịch",
#             "so-hoa": "Số hóa",
#             "oto-xe-may": "Ô tô - Xe máy",
#             "startup": "Startup",
#             "y-kien": "Ý kiến",
#             "tam-su": "Tâm sự"
#         }
    
#     def get_category_articles(self, category: str, limit: int = 50) -> List[str]:
#         """Lấy nhiều bài báo từ một chuyên mục VnExpress"""
#         urls = set()
        
#         # Trang chính của chuyên mục
#         category_url = f"{self.base_url}/{category}"
#         logger.info(f"Fetching VnExpress category: {category_url}")
#         urls.update(self._extract_vnexpress_links(category_url))
        
#         # Thử các trang phân trang
#         for page in range(2, 6):
#             paginated_url = f"{self.base_url}/{category}-p{page}"
#             page_links = self._extract_vnexpress_links(paginated_url)
#             urls.update(page_links)
            
#             if not page_links:
#                 break
#             time.sleep(1)
        
#         logger.info(f"Total VnExpress URLs for {category}: {len(urls)}")
#         return list(urls)[:limit]
    
#     def _extract_vnexpress_links(self, url: str) -> set:
#         """Trích xuất link từ trang VnExpress"""
#         soup = self.get_page(url)
#         if not soup:
#             return set()
        
#         found_links = set()
        
#         # VnExpress có cấu trúc khá ổn định
#         selectors = [
#             'h1.title-news a',
#             'h2.title-news a',
#             'h3.title-news a',
#             '.item-news h3 a',
#             '.item-news-common h3 a',
#             '.title-folder a',
#             'a[href*=".html"]'
#         ]
        
#         for selector in selectors:
#             try:
#                 links = soup.select(selector)
#                 for link in links:
#                     href = link.get('href', '').strip()
#                     title = link.get_text().strip()
                    
#                     if href and title and len(title) > 15:
#                         if href.startswith('/'):
#                             full_url = urljoin(self.base_url, href)
#                         elif href.startswith('http') and 'vnexpress.net' in href:
#                             full_url = href
#                         else:
#                             continue
                        
#                         if self.is_valid_article_url(full_url):
#                             found_links.add(full_url)
#             except Exception as e:
#                 logger.warning(f"Error with VnExpress selector {selector}: {e}")
        
#         return found_links
    
#     def is_valid_article_url(self, url: str) -> bool:
#         """Kiểm tra URL VnExpress hợp lệ"""
#         if not url or '.html' not in url:
#             return False
        
#         excluded_patterns = ['/tag/', '/search/', '/page/', '/video/', '/photo/', 
#                            '/infographic/', '/live/', '/topic/', '/author/']
#         return not any(pattern in url for pattern in excluded_patterns)
    
#     def scrape_article(self, url: str) -> Optional[NewsArticle]:
#         """Scrape bài báo VnExpress - Giữ nguyên vì hoạt động tốt"""
#         soup = self.get_page(url)
#         if not soup:
#             return None
        
#         article = NewsArticle()
#         article.url = url
#         article.source = "vnexpress"
#         article.id = self.generate_id(url)
        
#         try:
#             # Tiêu đề
#             title_elem = soup.find('h1', class_='title-detail') or soup.find('h1')
#             if title_elem:
#                 article.title = self.clean_text(title_elem.get_text())
            
#             # Mô tả ngắn
#             description_elem = soup.find('p', class_='description') or soup.find('div', class_='description')
#             if description_elem:
#                 article.summary = self.clean_text(description_elem.get_text())
            
#             # Nội dung chính
#             content_elem = soup.find('article', class_='fck_detail') or soup.find('div', class_='fck_detail')
#             if content_elem:
#                 # Loại bỏ các thẻ không cần thiết
#                 for unwanted in content_elem(["script", "style", "table", "div"]):
#                     if unwanted.get('class') and 'ads' in str(unwanted.get('class')):
#                         unwanted.decompose()
                
#                 paragraphs = content_elem.find_all('p')
#                 content_text = ' '.join([p.get_text() for p in paragraphs])
#                 article.content = self.clean_text(content_text)
            
#             # Tác giả
#             author_elem = soup.find('p', class_='author_mail') or soup.find('strong')
#             if author_elem:
#                 article.author = self.clean_text(author_elem.get_text())
            
#             # Thời gian
#             time_elem = soup.find('span', class_='date') or soup.find('time')
#             if time_elem:
#                 article.publish_date = self.clean_text(time_elem.get_text())
            
#             # Hình ảnh
#             img_elem = soup.find('img', class_='lazy') or soup.find('picture')
#             if img_elem:
#                 if img_elem.name == 'img':
#                     article.image_url = img_elem.get('data-src') or img_elem.get('src', '')
#                 else:
#                     img_tag = img_elem.find('img')
#                     if img_tag:
#                         article.image_url = img_tag.get('data-src') or img_tag.get('src', '')
            
#             # SỬA LỖI CATEGORY - Cải thiện cách lấy category
#             # 1. Thử lấy từ breadcrumb
#             breadcrumb = soup.select('ul.breadcrumb li a, .breadcrumb a')
#             if breadcrumb and len(breadcrumb) > 1:
#                 # Lấy mục thứ 2 trong breadcrumb (mục đầu là trang chủ)
#                 category_link = breadcrumb[1]
#                 category_text = self.clean_text(category_link.get_text())
#                 if category_text:
#                     article.category = category_text
            
#             # 2. Nếu không có từ breadcrumb, lấy từ URL
#             if not article.category:
#                 for cat_key, cat_name in self.categories.items():
#                     if cat_key in url:
#                         article.category = cat_name
#                         break
            
#             # 3. Thử lấy từ meta tag
#             if not article.category:
#                 meta_category = soup.find('meta', {'name': 'category'}) or soup.find('meta', {'property': 'article:section'})
#                 if meta_category:
#                     category_content = meta_category.get('content', '')
#                     if category_content:
#                         article.category = self.clean_text(category_content)
            
#             # SỬA LỖI TAGS - Lấy tags từ nhiều nguồn
#             try:
#                 # 1. Lấy từ breadcrumb (bỏ qua 2 mục đầu: trang chủ và category chính)
#                 if breadcrumb and len(breadcrumb) > 2:
#                     tags_from_breadcrumb = [
#                         self.clean_text(link.get_text()) 
#                         for link in breadcrumb[2:] 
#                         if link.get_text().strip()
#                     ]
#                     article.tags.extend(tags_from_breadcrumb)
                
#                 # 2. Lấy từ các thẻ tag trong trang
#                 tag_elements = soup.select('.tags-container a, .tags a, [class*="tag-"] a')
#                 if tag_elements:
#                     tags_from_page = [
#                         self.clean_text(tag.get_text()) 
#                         for tag in tag_elements 
#                         if tag.get_text().strip() and len(tag.get_text().strip()) > 2
#                     ]
#                     article.tags.extend(tags_from_page)
                
#                 # 3. Lấy từ meta keywords
#                 if not article.tags:
#                     meta_keywords = soup.find('meta', {'name': 'keywords'}) or soup.find('meta', {'property': 'article:tag'})
#                     if meta_keywords:
#                         keywords = meta_keywords.get('content', '')
#                         if keywords:
#                             article.tags = [tag.strip() for tag in keywords.split(',') if tag.strip()]
                
#                 # Loại bỏ duplicate và giới hạn số lượng tags
#                 article.tags = list(dict.fromkeys(article.tags))[:10]  # Loại bỏ duplicate, giữ tối đa 10 tags
                
#             except:
#                 pass
            
#             # SỬA LỖI VIEW_COUNT - Thêm logic lấy số lượt xem
#             try:
#                 # Tìm số lượt xem từ các selector khác nhau
#                 view_count_selectors = [
#                     '.count_comment',
#                     '.count_view',
#                     '[class*="view"]',
#                     '[class*="count"]',
#                     '.total_view',
#                     '.view-count'
#                 ]
                
#                 for selector in view_count_selectors:
#                     view_elem = soup.select_one(selector)
#                     if view_elem:
#                         view_text = view_elem.get_text()
#                         # Tìm số trong text (ví dụ: "1.234 lượt xem" -> "1234")
#                         numbers = re.findall(r'[\d.]+', view_text)
#                         if numbers:
#                             article.view_count = numbers[0].replace('.', '')
#                             break
                
#                 # Nếu không tìm thấy, thử tìm trong data attributes
#                 if not article.view_count:
#                     for elem in soup.select('[data-view], [data-count], [data-views]'):
#                         view_data = elem.get('data-view') or elem.get('data-count') or elem.get('data-views')
#                         if view_data and view_data.isdigit():
#                             article.view_count = view_data
#                             break
#             except:
#                 pass
            
#             if article.title and (article.content or article.summary):
#                 logger.info(f"✓ VnExpress: {article.title[:50]}...")
#                 return article
#             return None
            
#         except Exception as e:
#             logger.error(f"Error scraping VnExpress article {url}: {e}")
#             return None

# class NewsCrawler:
#     """Main crawler class với tích hợp MongoDB"""
    
#     def __init__(self, mongodb_connection_string: str):
#         self.dantri_scraper = DantriScraper()
#         self.vnexpress_scraper = VnExpressScraper()
#         self.mongodb_handler = MongoDBHandler(mongodb_connection_string)
#         self.articles = []
    
#     def crawl_dantri(self, categories: List[str] = None, limit_per_category: int = 20, 
#                      save_to_db: bool = True) -> List[NewsArticle]:
#         """Crawl tin tức từ Dân Trí và lưu vào MongoDB"""
#         if categories is None:
#             categories = list(self.dantri_scraper.categories.keys())  # Lấy TẤT CẢ chuyên mục
        
#         articles = []
#         total_categories = len(categories)
        
#         for i, category in enumerate(categories, 1):
#             logger.info(f"[{i}/{total_categories}] Crawling Dantri category: {category}")
            
#             try:
#                 urls = self.dantri_scraper.get_category_articles(category, limit_per_category * 2)  # Lấy nhiều URL hơn
#                 logger.info(f"Found {len(urls)} URLs for category {category}")
                
#                 successful_articles = 0
#                 category_articles = []
                
#                 for j, url in enumerate(urls, 1):
#                     logger.info(f"  [{j}/{len(urls)}] Processing: {url}")
                    
#                     article = self.dantri_scraper.scrape_article(url)
#                     if article and article.title:
#                         articles.append(article)
#                         category_articles.append(article)
#                         successful_articles += 1
#                         logger.info(f"  ✓ Added: {article.title[:50]}...")
                        
#                         # Dừng khi đã đủ số lượng bài báo cho chuyên mục này
#                         if successful_articles >= limit_per_category:
#                             break
#                     else:
#                         logger.warning(f"  ✗ Failed to scrape: {url}")
                    
#                     # Delay ngẫu nhiên để tránh quá tải
#                     time.sleep(random.uniform(1, 3))
                
#                 # Lưu batch articles của category này vào MongoDB
#                 if save_to_db and category_articles:
#                     save_result = self.mongodb_handler.save_articles_batch(category_articles)
#                     logger.info(f"MongoDB save result for {category}: {save_result}")
                
#                 logger.info(f"✓ Category {category}: {successful_articles}/{len(urls)} articles successfully scraped")
                
#             except Exception as e:
#                 logger.error(f"Error processing category {category}: {e}")
#                 continue
        
#         logger.info(f"Dantri crawling completed: {len(articles)} total articles")
#         return articles
    
#     def crawl_vnexpress(self, categories: List[str] = None, limit_per_category: int = 20,
#                        save_to_db: bool = True) -> List[NewsArticle]:
#         """Crawl tin tức từ VnExpress và lưu vào MongoDB"""
#         if categories is None:
#             categories = list(self.vnexpress_scraper.categories.keys())  # Lấy TẤT CẢ chuyên mục
        
#         articles = []
#         total_categories = len(categories)
        
#         for i, category in enumerate(categories, 1):
#             logger.info(f"[{i}/{total_categories}] Crawling VnExpress category: {category}")
            
#             try:
#                 urls = self.vnexpress_scraper.get_category_articles(category, limit_per_category * 2)
#                 logger.info(f"Found {len(urls)} URLs for category {category}")
                
#                 successful_articles = 0
#                 category_articles = []
                
#                 for j, url in enumerate(urls, 1):
#                     logger.info(f"  [{j}/{len(urls)}] Processing: {url}")
                    
#                     article = self.vnexpress_scraper.scrape_article(url)
#                     if article and article.title:
#                         articles.append(article)
#                         category_articles.append(article)
#                         successful_articles += 1
#                         logger.info(f"  ✓ Added: {article.title[:50]}...")
                        
#                         if successful_articles >= limit_per_category:
#                             break
#                     else:
#                         logger.warning(f"  ✗ Failed to scrape: {url}")
                    
#                     time.sleep(random.uniform(0.5, 2))
                
#                 # Lưu batch articles của category này vào MongoDB
#                 if save_to_db and category_articles:
#                     save_result = self.mongodb_handler.save_articles_batch(category_articles)
#                     logger.info(f"MongoDB save result for {category}: {save_result}")
                
#                 logger.info(f"✓ Category {category}: {successful_articles}/{len(urls)} articles successfully scraped")
                
#             except Exception as e:
#                 logger.error(f"Error processing VnExpress category {category}: {e}")
#                 continue
        
#         logger.info(f"VnExpress crawling completed: {len(articles)} total articles")
#         return articles
    
#     def crawl_all_comprehensive(self, dantri_categories: List[str] = None, vnexpress_categories: List[str] = None, 
#                                limit_per_category: int = 15, save_to_db: bool = True) -> List[NewsArticle]:
#         """Crawl toàn diện từ cả hai nguồn với tất cả chuyên mục và lưu vào MongoDB"""
#         logger.info("=== STARTING COMPREHENSIVE NEWS CRAWLING WITH MONGODB ===")
        
#         all_articles = []
        
#         # Nếu không chỉ định categories thì lấy tất cả
#         if dantri_categories is None:
#             dantri_categories = list(self.dantri_scraper.categories.keys())
#         if vnexpress_categories is None:
#             vnexpress_categories = list(self.vnexpress_scraper.categories.keys())
        
#         logger.info(f"Dantri categories to crawl: {len(dantri_categories)} - {dantri_categories}")
#         logger.info(f"VnExpress categories to crawl: {len(vnexpress_categories)} - {vnexpress_categories}")
        
#         # Crawl Dantri
#         logger.info("\n🔍 Starting Dantri crawling...")
#         dantri_articles = self.crawl_dantri(dantri_categories, limit_per_category, save_to_db)
#         all_articles.extend(dantri_articles)
        
#         # Nghỉ giữa hai website
#         logger.info("⏱️ Resting between websites...")
#         time.sleep(5)
        
#         # Crawl VnExpress
#         logger.info("\n🔍 Starting VnExpress crawling...")
#         vnexpress_articles = self.crawl_vnexpress(vnexpress_categories, limit_per_category, save_to_db)
#         all_articles.extend(vnexpress_articles)
        
#         # Thống kê kết quả
#         self._print_crawling_statistics(all_articles)
        
#         # In thống kê MongoDB
#         if save_to_db:
#             self._print_mongodb_statistics()
        
#         return all_articles
    
#     def _print_crawling_statistics(self, articles: List[NewsArticle]):
#         """In thống kê chi tiết về kết quả crawling"""
#         logger.info("\n" + "="*80)
#         logger.info("📊 CRAWLING STATISTICS")
#         logger.info("="*80)
        
#         total = len(articles)
#         dantri_count = len([a for a in articles if a.source == "dantri"])
#         vnexpress_count = len([a for a in articles if a.source == "vnexpress"])
        
#         logger.info(f"Total articles crawled: {total}")
#         logger.info(f"📰 Dantri articles: {dantri_count}")
#         logger.info(f"📰 VnExpress articles: {vnexpress_count}")
        
#         # Thống kê theo chuyên mục
#         category_stats = {}
#         for article in articles:
#             cat = article.category or "Unknown"
#             source = article.source
#             key = f"{source}: {cat}"
#             category_stats[key] = category_stats.get(key, 0) + 1
        
#         logger.info("\n📋 Articles by category and source:")
#         for cat, count in sorted(category_stats.items()):
#             logger.info(f"  {cat}: {count} articles")
        
#         # Thống kê chất lượng
#         articles_with_content = len([a for a in articles if a.content and len(a.content) > 100])
#         articles_with_summary = len([a for a in articles if a.summary])
#         articles_with_author = len([a for a in articles if a.author])
#         articles_with_image = len([a for a in articles if a.image_url])
        
#         logger.info(f"\n📈 Content quality statistics:")
#         logger.info(f"  Articles with full content: {articles_with_content}/{total} ({articles_with_content/total*100:.1f}%)")
#         logger.info(f"  Articles with summary: {articles_with_summary}/{total} ({articles_with_summary/total*100:.1f}%)")
#         logger.info(f"  Articles with author: {articles_with_author}/{total} ({articles_with_author/total*100:.1f}%)")
#         logger.info(f"  Articles with image: {articles_with_image}/{total} ({articles_with_image/total*100:.1f}%)")
        
#         logger.info("="*80)
    
#     def _print_mongodb_statistics(self):
#         """In thống kê MongoDB"""
#         try:
#             stats = self.mongodb_handler.get_statistics()
#             logger.info("\n" + "="*50)
#             logger.info("🗄️  MONGODB STATISTICS")
#             logger.info("="*50)
#             logger.info(f"Total articles in database: {stats['total_articles']}")
            
#             logger.info("\nBy source:")
#             for source_stat in stats['by_source']:
#                 source = source_stat['_id']
#                 count = source_stat['count']
#                 categories = len(source_stat['categories'])
#                 logger.info(f"  {source}: {count} articles, {categories} categories")
            
#             logger.info("\nBy category and source:")
#             for cat_stat in stats['by_category']:
#                 source = cat_stat['_id']['source']
#                 category = cat_stat['_id']['category']
#                 count = cat_stat['count']
#                 logger.info(f"  {source} - {category}: {count} articles")
            
#             logger.info("="*50)
#         except Exception as e:
#             logger.error(f"Error getting MongoDB statistics: {e}")
    
#     def save_to_json_backup(self, articles: List[NewsArticle], filename: str = None):
#         """Lưu dữ liệu backup vào file JSON (ngoài MongoDB)"""
#         if filename is None:
#             timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
#             filename = f"news_backup_{timestamp}.json"
        
#         # Tạo metadata
#         metadata = {
#             "backup_info": {
#                 "timestamp": datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
#                 "total_articles": len(articles),
#                 "sources": {
#                     "dantri": len([a for a in articles if a.source == "dantri"]),
#                     "vnexpress": len([a for a in articles if a.source == "vnexpress"])
#                 },
#                 "categories": list(set([a.category for a in articles if a.category]))
#             },
#             "articles": [article.to_dict() for article in articles]
#         }
        
#         with open(filename, 'w', encoding='utf-8') as f:
#             json.dump(metadata, f, ensure_ascii=False, indent=2)
        
#         logger.info(f"💾 Saved backup {len(articles)} articles to {filename}")
#         return filename
    
#     def get_recent_articles_from_db(self, limit: int = 10, source: str = None) -> List[Dict]:
#         """Lấy các bài báo mới nhất từ MongoDB"""
#         return self.mongodb_handler.get_latest_articles(limit, source)
    
#     def search_articles_in_db(self, keyword: str, limit: int = 20) -> List[Dict]:
#         """Tìm kiếm bài báo trong MongoDB"""
#         return self.mongodb_handler.search_articles(keyword, limit)
    
#     def cleanup_old_articles(self, days: int = 30) -> int:
#         """Xóa các bài báo cũ"""
#         return self.mongodb_handler.cleanup_old_articles(days)
    
#     def close_db_connection(self):
#         """Đóng kết nối MongoDB"""
#         self.mongodb_handler.close_connection()

# # Example usage với MongoDB
# if __name__ == "__main__":
#     print("🚀 Starting Vietnamese News Crawler with MongoDB")
#     print("="*60)
    
#     # Chuỗi kết nối MongoDB
#     MONGODB_CONNECTION = "mongodb+srv://namvn18800_db:0968271051Tn@cluster0.omaivak.mongodb.net/"
    
#     try:
#         # Tạo crawler với MongoDB
#         crawler = NewsCrawler(MONGODB_CONNECTION)
        
#         # Lựa chọn mode crawling
#         print("\n📋 Choose crawling mode:")
#         print("1. Test mode (few categories, 5 articles each)")
#         print("2. Medium mode (more categories, 10 articles each)")
#         print("3. Full comprehensive mode (all categories, 15 articles each)")
#         print("4. View database statistics only")
#         print("5. Search articles in database")
#         print("6. Get latest articles from database")
        
#         mode = input("\nEnter mode (1/2/3/4/5/6) [default: 2]: ").strip() or "2"
        
#         if mode == "4":
#             # Chỉ xem thống kê
#             crawler._print_mongodb_statistics()
            
#         elif mode == "5":
#             # Tìm kiếm
#             keyword = input("Enter search keyword: ").strip()
#             if keyword:
#                 results = crawler.search_articles_in_db(keyword, 10)
#                 print(f"\n🔍 Found {len(results)} articles for '{keyword}':")
#                 for i, article in enumerate(results, 1):
#                     print(f"\n--- Result {i} ---")
#                     print(f"Source: {article['source']}")
#                     print(f"Title: {article['title']}")
#                     print(f"Category: {article.get('category', 'Unknown')}")
#                     print(f"Date: {article.get('publish_date', 'Unknown')}")
#                     print(f"URL: {article['url']}")
                    
#         elif mode == "6":
#             # Xem bài mới nhất
#             count = int(input("How many latest articles? [default: 10]: ").strip() or "10")
#             results = crawler.get_recent_articles_from_db(count)
#             print(f"\n📰 Latest {len(results)} articles:")
#             for i, article in enumerate(results, 1):
#                 print(f"\n--- Article {i} ---")
#                 print(f"Source: {article['source']}")
#                 print(f"Title: {article['title']}")
#                 print(f"Category: {article.get('category', 'Unknown')}")
#                 print(f"Crawl time: {article['crawl_timestamp']}")
                
#         else:
#             # Crawling modes
#             if mode == "1":
#                 # Test mode
#                 articles = crawler.crawl_all_comprehensive(
#                     dantri_categories=["xa-hoi", "kinh-doanh", "the-thao"], 
#                     vnexpress_categories=["thoi-su", "kinh-doanh", "the-thao"],
#                     limit_per_category=5,
#                     save_to_db=True
#                 )
#             elif mode == "3":
#                 # Full comprehensive mode
#                 articles = crawler.crawl_all_comprehensive(
#                     limit_per_category=15,
#                     save_to_db=True
#                 )
#             else:
#                 # Medium mode (default)
#                 popular_categories_dantri = [
#                     "xa-hoi", "kinh-doanh", "the-gioi", "the-thao", 
#                     "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
#                 ]
#                 popular_categories_vnexpress = [
#                     "thoi-su", "kinh-doanh", "the-gioi", "the-thao",
#                     "giai-tri", "suc-khoe", "giao-duc", "phap-luat"
#                 ]
                
#                 articles = crawler.crawl_all_comprehensive(
#                     dantri_categories=popular_categories_dantri,
#                     vnexpress_categories=popular_categories_vnexpress,
#                     limit_per_category=10,
#                     save_to_db=True
#                 )
            
#             # Tạo file backup JSON
#             backup_file = crawler.save_to_json_backup(articles)
            
#             print(f"\n✅ Crawling completed successfully!")
#             print(f"📊 Total articles crawled: {len(articles)}")
#             print(f"🗄️  Articles saved to MongoDB")
#             print(f"💾 Backup saved to: {backup_file}")
            
#             # Hiển thị một vài mẫu
#             if articles:
#                 print(f"\n📰 Sample articles:")
#                 for i, article in enumerate(articles[:3], 1):
#                     print(f"\n--- Sample {i} ---")
#                     print(f"Source: {article.source}")
#                     print(f"Category: {article.category}")
#                     print(f"Title: {article.title}")
#                     print(f"Summary: {article.summary[:100] + '...' if article.summary else 'No summary'}")
#                     print(f"Content length: {len(article.content) if article.content else 0} characters")
#                     print(f"Author: {article.author or 'Unknown'}")
#                     print(f"Date: {article.publish_date or 'Unknown'}")
        
#         # Hiển thị thống kê MongoDB cuối cùng
#         print(f"\n📊 Final MongoDB Statistics:")
#         crawler._print_mongodb_statistics()
        
#     except Exception as e:
#         logger.error(f"❌ Main execution error: {e}")
#         print(f"Error: {e}")
        
#     finally:
#         # Đóng kết nối database
#         try:
#             crawler.close_db_connection()
#         except:
#             pass
        
#     print(f"\n🎉 Program completed!")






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

# Thiết lập logging
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)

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
        self.view_count = ""
        self.crawl_timestamp = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    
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
            "crawl_timestamp": self.crawl_timestamp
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
    
    def get_page(self, url: str) -> Optional[BeautifulSoup]:
        """Lấy nội dung trang web với retry"""
        max_retries = 3
        for attempt in range(max_retries):
            try:
                # Random delay để tránh bị chặn
                time.sleep(random.uniform(1, 3))
                
                response = self.session.get(url, timeout=15)
                response.raise_for_status()
                return BeautifulSoup(response.content, 'html.parser')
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
    """Scraper cho báo Dân Trí - Phiên bản cải tiến toàn diện"""
    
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
            
            # Hình ảnh
            img_selectors = [
                '.dt-details__image img',
                '.article-image img',
                '.singular-image img',
                '.post-image img',
                '.featured-image img',
                '.main-image img',
                'img.lazy',
                'img[src*="dantri"]',
                '.content img',
                'figure img'
            ]
            
            for selector in img_selectors:
                img_elem = soup.select_one(selector)
                if img_elem:
                    img_url = (img_elem.get('data-src') or 
                             img_elem.get('src') or 
                             img_elem.get('data-lazy-src') or '')
                    
                    if img_url and not img_url.startswith('data:'):
                        if img_url.startswith('/'):
                            article.image_url = urljoin(self.base_url, img_url)
                        else:
                            article.image_url = img_url
                        break
            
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
        """Scrape bài báo VnExpress - Giữ nguyên vì hoạt động tốt"""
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
                    if article and article.title:
                        articles.append(article)
                        category_articles.append(article)
                        successful_articles += 1
                        logger.info(f"  ✓ Added: {article.title[:50]}...")
                        
                        # Dừng khi đã đủ số lượng bài báo cho chuyên mục này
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
                    if article and article.title:
                        articles.append(article)
                        category_articles.append(article)
                        successful_articles += 1
                        logger.info(f"  ✓ Added: {article.title[:50]}...")
                        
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
    
    try:
        # Tạo crawler với MongoDB
        crawler = NewsCrawler(MONGODB_CONNECTION)
        
        # Lựa chọn mode crawling
        print("\n📋 Choose crawling mode:")
        print("1. Test mode (few categories, 5 articles each)")
        print("2. Medium mode (more categories, 10 articles each)")
        print("3. Full comprehensive mode (all categories, 15 articles each)")
        print("4. View database statistics only")
        print("5. Search articles in database")
        print("6. Get latest articles from database")
        
        mode = input("\nEnter mode (1/2/3/4/5/6) [default: 2]: ").strip() or "2"
        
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
            # Crawling modes
            if mode == "1":
                # Test mode
                articles = crawler.crawl_all_comprehensive(
                    dantri_categories=["xa-hoi", "kinh-doanh", "the-thao"], 
                    vnexpress_categories=["thoi-su", "kinh-doanh", "the-thao"],
                    limit_per_category=5,
                    save_to_db=True
                )
            elif mode == "3":
                # Full comprehensive mode
                articles = crawler.crawl_all_comprehensive(
                    limit_per_category=15,
                    save_to_db=True
                )
            else:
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
        
        # Hiển thị thống kê MongoDB cuối cùng
        print(f"\n📊 Final MongoDB Statistics:")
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