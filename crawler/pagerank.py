#crawler/pagerank.py

import nltk
import numpy as np
import networkx as nx
from sklearn.metrics.pairwise import cosine_similarity
from sklearn.feature_extraction.text import TfidfVectorizer
from underthesea import sent_tokenize  # Tốt hơn cho tiếng Việt

class TextRankSummarizer:
    def __init__(self, ratio=0.3):
        """
        Args:
            ratio: Tỷ lệ số câu giữ lại (0.3 = giữ 30% số câu)
        """
        self.ratio = ratio
    
    def summarize(self, text: str, max_sentences: int = 3) -> str:
        """
        Tóm tắt văn bản bằng TextRank
        
        Args:
            text: Văn bản gốc
            max_sentences: Số câu tối đa trong bản tóm tắt
        
        Returns:
            Bản tóm tắt
        """
        # 1. Tách câu
        sentences = sent_tokenize(text)
        
        if len(sentences) <= max_sentences:
            return text  # Văn bản đã ngắn, không cần tóm tắt
        
        # 2. Làm sạch câu (optional)
        clean_sentences = [self._clean_text(s) for s in sentences]
        
        # 3. Vectorize với TF-IDF
        try:
            vectorizer = TfidfVectorizer(
                max_features=500,
                ngram_range=(1, 2),  # Unigrams + Bigrams
                min_df=1
            )
            sentence_vectors = vectorizer.fit_transform(clean_sentences)
        except:
            # Fallback nếu TF-IDF fail
            return sentences[0]  # Trả về câu đầu tiên
        
        # 4. Tính similarity matrix
        similarity_matrix = cosine_similarity(sentence_vectors)
        
        # 5. Tạo graph và chạy PageRank
        nx_graph = nx.from_numpy_array(similarity_matrix)
        scores = nx.pagerank(nx_graph, max_iter=100)
        
        # 6. Rank câu theo điểm
        ranked_sentences = sorted(
            ((scores[i], i, s) for i, s in enumerate(sentences)),
            reverse=True
        )
        
        # 7. Lấy top N câu
        num_sentences = min(max_sentences, len(ranked_sentences))
        top_sentences = ranked_sentences[:num_sentences]
        
        # 8. Sắp xếp lại theo thứ tự xuất hiện trong văn bản gốc
        top_sentences = sorted(top_sentences, key=lambda x: x[1])
        
        # 9. Ghép thành bản tóm tắt
        summary = ' '.join([s[2] for s in top_sentences])
        
        return summary
    
    def _clean_text(self, text: str) -> str:
        """Làm sạch text"""
        import re
        # Remove special characters, extra whitespace
        text = re.sub(r'\s+', ' ', text)
        text = text.strip()
        return text

# Sử dụng
summarizer = TextRankSummarizer()
text = """..."""  # Văn bản dài
summary = summarizer.summarize(text, max_sentences=3)