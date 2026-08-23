// // routes/articles.js - Complete routes

// const express = require('express');
// const router = express.Router();
// const Article = require('../models/Article');

// // GET /api/articles - Lấy danh sách bài viết với filters
// router.get('/', async (req, res) => {
//   try {
//     const { category, source, search, date, page = 1, limit = 20 } = req.query;
    
//     const result = await Article.findByFilters({
//       category,
//       source,
//       search,
//       date,
//       page: parseInt(page),
//       limit: Math.min(100, parseInt(limit))
//     });
    
//     res.json({
//       articles: result.articles,
//       ...result.pagination
//     });
    
//   } catch (error) {
//     console.error('Error fetching articles:', error);
//     res.status(500).json({
//       error: 'Lỗi khi lấy danh sách bài viết',
//       message: error.message
//     });
//   }
// });

// // GET /api/articles/:id - Lấy chi tiết bài viết
// router.get('/:id', async (req, res) => {
//   try {
//     const article = await Article.findById(req.params.id);
    
//     if (!article) {
//       return res.status(404).json({
//         error: 'Không tìm thấy bài viết'
//       });
//     }
    
//     // Tăng view count (không chờ kết quả)
//     article.incrementViewCount().catch(err => 
//       console.warn('Failed to increment view:', err)
//     );
    
//     res.json(article);
    
//   } catch (error) {
//     console.error('Error fetching article:', error);
//     res.status(500).json({
//       error: 'Lỗi khi lấy bài viết',
//       message: error.message
//     });
//   }
// });

// // GET /api/articles/search/:query - Tìm kiếm bài viết
// router.get('/search/:query', async (req, res) => {
//   try {
//     const { query } = req.params;
//     const { page = 1, limit = 20, category, source } = req.query;
    
//     if (!query || query.trim().length < 2) {
//       return res.status(400).json({
//         error: 'Từ khóa tìm kiếm phải có ít nhất 2 ký tự'
//       });
//     }
    
//     const result = await Article.findByFilters({
//       search: query.trim(),
//       category,
//       source,
//       page: parseInt(page),
//       limit: Math.min(50, parseInt(limit))
//     });
    
//     res.json({
//       articles: result.articles,
//       searchTerm: query,
//       ...result.pagination
//     });
    
//   } catch (error) {
//     console.error('Error searching articles:', error);
//     res.status(500).json({
//       error: 'Lỗi khi tìm kiếm',
//       message: error.message
//     });
//   }
// });

// // POST /api/articles/batch - Lấy nhiều bài viết theo IDs
// router.post('/batch', async (req, res) => {
//   try {
//     const { ids } = req.body;
    
//     if (!Array.isArray(ids) || ids.length === 0) {
//       return res.status(400).json({
//         error: 'Danh sách ID không hợp lệ'
//       });
//     }
    
//     if (ids.length > 100) {
//       return res.status(400).json({
//         error: 'Không thể lấy quá 100 bài viết cùng lúc'
//       });
//     }
    
//     const articles = await Article.find({ _id: { $in: ids } }).lean();
//     res.json(articles);
    
//   } catch (error) {
//     console.error('Error in batch fetch:', error);
//     res.status(500).json({
//       error: 'Lỗi khi lấy danh sách bài viết',
//       message: error.message
//     });
//   }
// });

// // POST /api/articles - Tạo bài viết mới
// router.post('/', async (req, res) => {
//   try {
//     const articleData = req.body;
    
//     if (!articleData.url || !articleData.title || !articleData.source) {
//       return res.status(400).json({
//         error: 'Thiếu thông tin bắt buộc (url, title, source)'
//       });
//     }
    
//     const article = new Article(articleData);
//     await article.save();
    
//     res.status(201).json(article);
    
//   } catch (error) {
//     if (error.code === 11000) {
//       return res.status(409).json({
//         error: 'Bài viết đã tồn tại'
//       });
//     }
    
//     console.error('Error creating article:', error);
//     res.status(500).json({
//       error: 'Lỗi khi tạo bài viết',
//       message: error.message
//     });
//   }
// });

// // POST /api/articles/bulk - Tạo nhiều bài viết
// router.post('/bulk', async (req, res) => {
//   try {
//     const { articles } = req.body;
    
//     if (!Array.isArray(articles) || articles.length === 0) {
//       return res.status(400).json({
//         error: 'Danh sách bài viết không hợp lệ'
//       });
//     }
    
//     const results = { created: 0, duplicates: 0, errors: 0 };
//     const batchSize = 100;
    
//     for (let i = 0; i < articles.length; i += batchSize) {
//       const batch = articles.slice(i, i + batchSize);
      
//       try {
//         const inserted = await Article.insertMany(batch, { 
//           ordered: false,
//           rawResult: true 
//         });
//         results.created += inserted.insertedCount || batch.length;
//       } catch (error) {
//         if (error.name === 'BulkWriteError') {
//           results.created += error.result.nInserted || 0;
//           error.writeErrors?.forEach(err => {
//             if (err.code === 11000) results.duplicates++;
//             else results.errors++;
//           });
//         } else {
//           results.errors += batch.length;
//         }
//       }
//     }
    
//     res.status(201).json({
//       message: 'Bulk operation completed',
//       results,
//       total: articles.length
//     });
    
//   } catch (error) {
//     console.error('Error in bulk create:', error);
//     res.status(500).json({
//       error: 'Lỗi khi tạo nhiều bài viết',
//       message: error.message
//     });
//   }
// });

// // PUT /api/articles/:id - Cập nhật bài viết
// router.put('/:id', async (req, res) => {
//   try {
//     const updateData = req.body;
//     delete updateData._id;
//     delete updateData.crawl_timestamp;
//     delete updateData.url;
    
//     const article = await Article.findByIdAndUpdate(
//       req.params.id,
//       { $set: updateData },
//       { new: true, runValidators: true }
//     );
    
//     if (!article) {
//       return res.status(404).json({
//         error: 'Không tìm thấy bài viết'
//       });
//     }
    
//     res.json(article);
    
//   } catch (error) {
//     console.error('Error updating article:', error);
//     res.status(500).json({
//       error: 'Lỗi khi cập nhật bài viết',
//       message: error.message
//     });
//   }
// });

// // DELETE /api/articles/:id - Xóa bài viết
// router.delete('/:id', async (req, res) => {
//   try {
//     const article = await Article.findByIdAndDelete(req.params.id);
    
//     if (!article) {
//       return res.status(404).json({
//         error: 'Không tìm thấy bài viết'
//       });
//     }
    
//     res.json({
//       message: 'Đã xóa bài viết thành công',
//       deletedId: req.params.id
//     });
    
//   } catch (error) {
//     console.error('Error deleting article:', error);
//     res.status(500).json({
//       error: 'Lỗi khi xóa bài viết',
//       message: error.message
//     });
//   }
// });

// module.exports = router;

// routes/articles.js - Với Swagger/OpenAPI documentation

const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const Article = require('../models/Article');
const CrawlQueue = require('../models/CrawlQueue');
const RecommendationEvent = require('../models/RecommendationEvent');
const ArticleComment = require('../models/ArticleComment');
const { authMiddleware, optionalAuth } = require('../middleware/auth');
const NewsReRanker = require('../services/newsReRanker');
const SemanticEncoder = require('../services/semanticEncoderService');
const { getSemanticEmbeddingModel } = require('../utils/searchSettings');
const ReadingHistory = require('../models/ReadingHistory');

const VALID_SOURCES = ['dantri', 'vnexpress', 'vietnamnet', 'tuoitre', 'thanhnien'];

// Cache CANDIDATE POOL cho trang chủ (KHÔNG cache response cuối cùng) — chỉ phần đắt (multi-window
// recency search + hydrate đầy đủ document) được dùng lại; bước chọn bài hiển thị cuối cùng (ghim
// lên đầu, cân bằng nguồn, loại bài đã xem/đã đọc) LUÔN chạy mới hoàn toàn ở mỗi request qua
// Article.selectHomepageBatch(). Nhờ vậy: (1) reload nhiều lần không còn trả về y hệt 1 danh sách
// cũ trong nhiều phút liền, (2) bài đã đọc được loại trừ đúng theo từng người dùng dù pool cache
// còn hiệu lực. publishableQuery() không phụ thuộc user nên pool này dùng chung an toàn cho cả
// khách vãng lai lẫn tài khoản đã đăng nhập — không cần tách cache theo user nữa.
const _homeCandidatePoolCache = { candidates: null, total: 0, ts: 0 };
const HOME_CANDIDATE_POOL_TTL = 3 * 60 * 1000; // 3 phút — đủ ngắn để bài mới sớm lên trang chủ, đủ dài để tránh chạy lại aggregate nặng mỗi request
const HOME_CANDIDATE_POOL_SIZE = 300; // rộng hơn nhiều so với 1 lần tải (batchSize=50) vì pool được dùng lại cho nhiều request/nhiều user trong cùng cửa sổ cache

async function refreshHomeCandidatePoolCache() {
  const { candidates, total } = await Article.getHomepageCandidatePool(
    Article.publishableQuery({}),
    HOME_CANDIDATE_POOL_SIZE
  );
  _homeCandidatePoolCache.candidates = candidates;
  _homeCandidatePoolCache.total = total;
  _homeCandidatePoolCache.ts = Date.now();
  return _homeCandidatePoolCache;
}

// So sánh ĐÚNG tiêu chí $sort gốc trong Article.getHomepageCandidatePool() — cần sort lại thủ công
// sau khi ghép 2 nguồn (mục dưới) vì selectHomepageBatch()/balanceArticlesBySource() giả định mảng
// truyền vào đã sắp xếp sẵn theo ranking_score giảm dần.
function compareHomepageCandidates(a, b) {
  const pinnedDiff = Number(Boolean(b.homepage_pinned)) - Number(Boolean(a.homepage_pinned));
  if (pinnedDiff !== 0) return pinnedDiff;
  if (a.homepage_pinned) return (a.homepage_pin_order || 1000) - (b.homepage_pin_order || 1000);
  return (b.ranking_score || 0) - (a.ranking_score || 0);
}

async function getHomeCandidatePool() {
  const now = Date.now();
  const isFresh = _homeCandidatePoolCache.candidates
    && (now - _homeCandidatePoolCache.ts) < HOME_CANDIDATE_POOL_TTL;

  // Nhóm ghim/boost LUÔN truy vấn mới hoàn toàn (không qua cache) — đây là tín hiệu biên tập chủ
  // động (TBT vừa bấm ghim/kéo boost, cần thấy hiệu lực ngay), và số bài loại này luôn rất ít (vài
  // chục cùng lắm, có index riêng cho homepage_pinned/homepage_boost) nên chi phí thêm không đáng
  // kể. Phần còn lại (đa số bài, xếp theo độ mới/phổ biến/chất lượng — không đổi đột ngột) vẫn dùng
  // cache TTL 3 phút như cũ để đỡ tải DB.
  const [{ candidates: pinnedOrBoosted }, cachedPool] = await Promise.all([
    Article.getHomepageCandidatePool(
      Article.publishableQuery({ $or: [{ homepage_pinned: true }, { homepage_boost: { $gt: 0 } }] }),
      HOME_CANDIDATE_POOL_SIZE
    ),
    isFresh ? Promise.resolve(_homeCandidatePoolCache) : refreshHomeCandidatePoolCache(),
  ]);

  const freshIds = new Set(pinnedOrBoosted.map((article) => String(article._id)));
  const merged = [
    ...pinnedOrBoosted,
    ...cachedPool.candidates.filter((article) => !freshIds.has(String(article._id))),
  ].sort(compareHomepageCandidates);

  return { candidates: merged, total: cachedPool.total };
}

// Ghim/boost giờ đã luôn tự làm mới ở getHomeCandidatePool() nên KHÔNG cần gọi hàm này cho 2 việc
// đó nữa. Chỉ còn dùng cho "Ẩn khỏi trang chủ" (routes/admin/homepage.js) — 1 bài THƯỜNG (không
// ghim/không boost) vừa bị ẩn thì không nằm trong nhóm luôn-mới ở trên, vẫn có thể còn sót trong
// phần cache 3 phút nếu không buộc nạp lại ngay.
function invalidateHomeCandidatePoolCache() {
  _homeCandidatePoolCache.candidates = null;
  _homeCandidatePoolCache.ts = 0;
}
const _semanticResultCache = new Map();
const SEMANTIC_RESULT_CACHE_TTL = Number(process.env.SEMANTIC_RESULT_CACHE_TTL_MS || 2 * 60 * 1000);
const SEMANTIC_RESULT_CACHE_MAX = Number(process.env.SEMANTIC_RESULT_CACHE_SIZE || 120);

function escapeRegex(value = '') {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeSearchText(value = '') {
  return String(value).trim().replace(/\s+/g, ' ');
}

function sanitizeComment(comment) {
  const obj = comment.toObject ? comment.toObject() : comment;
  const user = obj.userId && typeof obj.userId === 'object'
    ? {
        _id: obj.userId._id?.toString?.() || obj.userId._id,
        name: obj.userId.name || 'Người dùng',
        avatar: obj.userId.avatar || null,
        role: obj.userId.role || 'user',
      }
    : null;

  return {
    _id: obj._id?.toString?.() || obj._id,
    articleId: obj.articleId,
    parentId: obj.parentId?.toString?.() || obj.parentId || null,
    content: obj.status === 'deleted' ? 'Bình luận đã bị xóa' : obj.content,
    status: obj.status,
    likeCount: obj.likeCount || 0,
    replyCount: obj.replyCount || 0,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
    user,
    replies: [],
  };
}

function toDateValue(value) {
  if (!value) return new Date(0);
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}

function scoreRelatedArticle(current, candidate) {
  const currentTags = new Set((current.tags || []).map(tag => String(tag).toLowerCase()));
  const candidateTags = (candidate.tags || []).map(tag => String(tag).toLowerCase());
  const tagMatches = candidateTags.filter(tag => currentTags.has(tag)).length;
  const sameCategory = current.category && candidate.category && current.category === candidate.category;
  const sameSource = current.source && candidate.source && current.source === candidate.source;
  const sameEvent = current.event_id && candidate.event_id &&
    String(current.event_id) === String(candidate.event_id);

  const publishedAt = toDateValue(candidate.published_at || candidate.publish_date || candidate.crawl_timestamp);
  const ageHours = Math.max(0, (Date.now() - publishedAt.getTime()) / 36e5);
  const recencyScore = Math.max(0, 1 - Math.min(ageHours, 168) / 168);
  const popularityScore = Math.min(1, Math.log1p(Number(candidate.view_count || 0)) / Math.log1p(500));
  const qualityScore = Math.min(1, Number(candidate.quality_score || 0) / 100);

  return (
    (sameEvent ? 10 : 0) +
    tagMatches * 4 +
    (sameCategory ? 5 : 0) +
    (sameSource ? 0.75 : 0) +
    recencyScore * 1.5 +
    popularityScore * 1.2 +
    qualityScore
  );
}

function pushSuggestion(list, seen, item) {
  const text = normalizeSearchText(item?.text);
  if (!text || text.length < 2) return;
  const key = text.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  list.push({
    text,
    type: item.type || 'keyword',
    count: Number(item.count || 0),
  });
}

function buildSearchLabels(article) {
  const labels = [];
  const reasonCodes = [];

  const publishedAt = article.published_at || article.discovered_at || article.createdAt;
  const publishedTime = publishedAt ? new Date(publishedAt).getTime() : NaN;
  const ageHours = Number.isFinite(publishedTime)
    ? (Date.now() - publishedTime) / (1000 * 60 * 60)
    : null;
  const views = Number(article.view_count || 0);
  const quality = Number(article.quality_score || 0);

  labels.push({ text: 'Phù hợp ngữ nghĩa', type: 'semantic' });
  reasonCodes.push('semantic_match');

  if (ageHours !== null && ageHours <= 24) {
    labels.push({ text: 'Tin mới', type: 'fresh' });
    reasonCodes.push('fresh_news');
  }
  if (views >= 10) {
    labels.push({ text: 'Được đọc nhiều', type: 'popular' });
    reasonCodes.push('popular');
  }
  if (quality >= 90) {
    labels.push({ text: 'Nguồn tốt', type: 'quality' });
    reasonCodes.push('quality_article');
  }

  return { labels: labels.slice(0, 3), reasonCodes };
}

function semanticResultCacheKey({ q, page, limit, category, source, model }) {
  return JSON.stringify({
    q: normalizeSearchText(q).toLowerCase(),
    page,
    limit,
    category: normalizeSearchText(category).toLowerCase(),
    source: normalizeSearchText(source).toLowerCase(),
    model,
  });
}

function pruneSemanticResultCache() {
  const now = Date.now();
  for (const [key, value] of _semanticResultCache.entries()) {
    if (value.expiresAt <= now) _semanticResultCache.delete(key);
  }
  while (_semanticResultCache.size > SEMANTIC_RESULT_CACHE_MAX) {
    const oldestKey = _semanticResultCache.keys().next().value;
    if (!oldestKey) break;
    _semanticResultCache.delete(oldestKey);
  }
}

const ATLAS_VECTOR_SEARCH_INDEX = process.env.ATLAS_VECTOR_SEARCH_INDEX
  || 'article_semantic_vector_index';

// Đăng ký index/field Atlas Vector Search theo từng model — khớp key với
// SemanticEncoder.MODEL_REGISTRY (services/semanticEncoderService.js). Cho phép so sánh trực
// tiếp 2 model embedding (bkai 768 chiều đang chạy thật vs AITeamVN 1024 chiều) mà không đụng
// vào field/index của model đang chạy thật — mỗi model có field + index Atlas riêng hoàn toàn.
const VECTOR_SEARCH_TARGETS = {
  bkai: {
    index: ATLAS_VECTOR_SEARCH_INDEX,
    field: 'embedding',
  },
  aiteamvn: {
    index: process.env.ATLAS_VECTOR_SEARCH_INDEX_AITEAMVN || 'article_semantic_vector_index_aiteamvn',
    field: 'embedding_aiteamvn',
  },
};
const DEFAULT_VECTOR_SEARCH_MODEL = 'bkai';

/**
 * @swagger
 * /api/articles:
 *   get:
 *     summary: Lấy danh sách bài viết
 *     tags: [Articles]
 *     parameters:
 *       - $ref: '#/components/parameters/pageParam'
 *       - $ref: '#/components/parameters/limitParam'
 *       - $ref: '#/components/parameters/categoryParam'
 *       - $ref: '#/components/parameters/sourceParam'
 *       - $ref: '#/components/parameters/searchParam'
 *       - $ref: '#/components/parameters/dateParam'
 *     responses:
 *       200:
 *         description: Danh sách bài viết thành công
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ArticleResponse'
 *       500:
 *         description: Lỗi server
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get('/', optionalAuth, async (req, res) => {
  try {
    const { category, source, search, date, page = 1, limit = 20, randomize, includePending } = req.query;
    // includePending chỉ có hiệu lực với tài khoản staff — chặn người đọc ẩn danh dùng query param
    // này để đọc bài pending/rejected/unpublished/draft/scheduled mà không cần đăng nhập.
    const isStaff = !!(req.user && ['admin', 'moderator', 'chief_editor'].includes(req.user.role));
    const effectiveIncludePending = isStaff && includePending === 'true';

    // Trang chủ (không có filter) → bật randomize để trộn bài
    const isHomepage = !category && !source && !search && !date && !effectiveIncludePending;
    const shouldRandomize = randomize === 'true' || isHomepage;

    // Loại bài user đã đọc khỏi trang chủ — chỉ áp cho đúng trang chủ (không áp khi lọc theo
    // danh mục/tìm kiếm, vì đó là hành vi tra cứu chủ động, vẫn cần tìm lại được bài đã đọc).
    // Khách vãng lai gửi id đã đọc (lưu local trên máy) qua query param; tài khoản đăng nhập
    // dùng thêm ReadingHistory phía server — gộp cả 2 nguồn, khử trùng.
    let excludeArticleIds = [];
    if (isHomepage) {
      const guestExcludeIds = String(req.query.excludeIds || '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
        .slice(0, 100);
      let userExcludeIds = [];
      if (req.userId) {
        const readHistory = await ReadingHistory.find({ userId: req.userId })
          .select('articleId')
          .lean();
        userExcludeIds = readHistory.map((h) => h.articleId).filter(Boolean);
      }
      excludeArticleIds = [...new Set([...guestExcludeIds, ...userExcludeIds])];
    }

    let result;
    if (isHomepage && parseInt(page) === 1) {
      const batchSize = 50;
      const parsedLimit = Math.min(100, parseInt(limit));
      const pool = await getHomeCandidatePool();
      let articles = Article.selectHomepageBatch(pool.candidates, batchSize, excludeArticleIds);

      // Người đọc đã xem gần hết pool cache (đọc nhiều/thường xuyên) → pool dùng chung không đủ
      // bài mới để lấp batch. Truy vấn bổ sung loại trừ ngay ở DB (không qua cache) để đảm bảo
      // bài đã đọc luôn được loại triệt để, không chỉ "tới đâu hay tới đó" trong phạm vi pool.
      if (articles.length < batchSize && excludeArticleIds.length > 0) {
        const topUpQuery = Article.publishableQuery({ _id: { $nin: excludeArticleIds } });
        const { candidates: topUpCandidates } = await Article.getHomepageCandidatePool(
          topUpQuery,
          batchSize * 3
        );
        const existingIds = new Set(articles.map((a) => String(a._id || a.id)));
        const extra = Article
          .selectHomepageBatch(topUpCandidates, batchSize - articles.length, excludeArticleIds)
          .filter((a) => !existingIds.has(String(a._id || a.id)));
        articles = [...articles, ...extra].slice(0, batchSize);
      }

      result = {
        articles,
        pagination: {
          currentPage: 1,
          totalPages: Math.ceil(batchSize / parsedLimit),
          total: Math.min(pool.total, batchSize),
          hasMore: false,
          isBatch: true,
          batchSize,
          ranking: 'recency_popularity_quality_source_balanced'
        }
      };
    } else {
      result = await Article.findByFilters({
        category,
        source,
        search,
        date,
        page: parseInt(page),
        limit: Math.min(100, parseInt(limit)),
        randomize: shouldRandomize,
        includePending: effectiveIncludePending
      }, { excludeArticleIds });
    }

    let articles = result.articles;
    if (req.userId && articles.length > 0) {
      const recommendations = articles.map((article, index) => ({
        article,
        scores: {
          adjusted: Number(article.ranking_score || article.quality_score || 0) + Math.max(0, articles.length - index),
          final: Number(article.ranking_score || article.quality_score || 0),
          model: 'homepage_ranker',
        },
      }));
      const reranked = await NewsReRanker.rerank(req.userId, recommendations, {
        limit: articles.length,
        includeRead: false,
      });
      articles = reranked.map(item => item.article);
    }

    const payload = { articles, ...result.pagination };

    res.json(payload);

  } catch (error) {
    console.error('Error fetching articles:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy danh sách bài viết',
      message: error.message
    });
  }
});

/**
 * GET /api/articles/:id/related
 * Return a stable set of related articles for the detail screen.
 */
router.get('/:id/related', async (req, res) => {
  try {
    const articleId = req.params.id;
    const limit = Math.max(1, Math.min(10, parseInt(req.query.limit) || 5));
    const current = await Article.findOne(
      Article.publishableQuery({ _id: articleId })
    ).lean();

    if (!current) {
      return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    }

    const tagValues = (current.tags || [])
      .map(tag => String(tag).trim())
      .filter(Boolean)
      .slice(0, 8);

    const relevanceClauses = [];
    if (current.event_id) relevanceClauses.push({ event_id: current.event_id });
    if (current.category) relevanceClauses.push({ category: current.category });
    if (tagValues.length) relevanceClauses.push({ tags: { $in: tagValues } });
    if (current.source) relevanceClauses.push({ source: current.source });

    const baseQuery = Article.publishableQuery({
      _id: { $ne: articleId },
      ...(relevanceClauses.length ? { $or: relevanceClauses } : {}),
    });

    const candidates = await Article.find(baseQuery)
      .sort({ crawl_timestamp: -1, published_at: -1 })
      .limit(Math.max(60, limit * 12))
      .select('_id title summary category tags source is_manual image_url imageUrl publish_date published_at crawl_timestamp view_count quality_score event_id ai_summary')
      .lean();

    const selected = candidates
      .map(article => ({
        article,
        score: scoreRelatedArticle(current, article),
      }))
      .sort((a, b) => b.score - a.score)
      .map(item => item.article);

    const seen = new Set(selected.map(article => String(article._id)));
    if (selected.length < limit) {
      const fillers = await Article.find(Article.publishableQuery({
        _id: { $nin: [articleId, ...Array.from(seen)] },
      }))
        .sort({ crawl_timestamp: -1, published_at: -1, view_count: -1 })
        .limit(limit - selected.length)
        .select('_id title summary category tags source is_manual image_url imageUrl publish_date published_at crawl_timestamp view_count quality_score event_id ai_summary')
        .lean();
      selected.push(...fillers);
    }

    res.json({
      articles: selected.slice(0, limit),
      total: selected.length,
      strategy: 'event_tag_category_recency_popularity_quality',
    });
  } catch (error) {
    console.error('Error fetching related articles:', error);
    res.status(500).json({
      error: 'Lỗi lấy bài viết liên quan',
      message: error.message,
    });
  }
});

router.get('/:id/comments', async (req, res) => {
  try {
    const articleId = req.params.id;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const articleExists = await Article.exists(Article.publishableQuery({ _id: articleId }));
    if (!articleExists) {
      return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    }

    const filter = {
      articleId,
      parentId: null,
      status: { $in: ['visible', 'deleted'] },
    };

    const [parents, total] = await Promise.all([
      ArticleComment.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('userId', 'name avatar role')
        .lean(),
      ArticleComment.countDocuments(filter),
    ]);

    const parentIds = parents.map((item) => item._id);
    const replies = parentIds.length
      ? await ArticleComment.find({
          articleId,
          parentId: { $in: parentIds },
          status: { $in: ['visible', 'deleted'] },
        })
          .sort({ createdAt: 1 })
          .populate('userId', 'name avatar role')
          .lean()
      : [];

    const replyMap = new Map();
    for (const reply of replies) {
      const key = reply.parentId?.toString();
      if (!key) continue;
      if (!replyMap.has(key)) replyMap.set(key, []);
      replyMap.get(key).push(sanitizeComment(reply));
    }

    const comments = parents.map((comment) => {
      const item = sanitizeComment(comment);
      item.replies = replyMap.get(comment._id.toString()) || [];
      return item;
    });

    res.json({
      comments,
      total,
      page,
      totalPages: Math.ceil(total / limit),
      hasMore: page * limit < total,
    });
  } catch (error) {
    console.error('Error fetching article comments:', error);
    res.status(500).json({
      error: 'Lỗi lấy bình luận',
      message: error.message,
    });
  }
});

router.post('/:id/comments', authMiddleware, async (req, res) => {
  try {
    const articleId = req.params.id;
    const content = String(req.body.content || '').trim();
    const parentId = req.body.parentId ? String(req.body.parentId) : null;

    if (!content) {
      return res.status(400).json({ error: 'Bình luận không được để trống' });
    }
    if (content.length > 1000) {
      return res.status(400).json({ error: 'Bình luận không được quá 1000 ký tự' });
    }

    const articleExists = await Article.exists(Article.publishableQuery({ _id: articleId }));
    if (!articleExists) {
      return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    }

    let parent = null;
    if (parentId) {
      parent = await ArticleComment.findOne({
        _id: parentId,
        articleId,
        parentId: null,
        status: { $ne: 'hidden' },
      });
      if (!parent) {
        return res.status(404).json({ error: 'Không tìm thấy bình luận gốc' });
      }
    }

    const comment = await ArticleComment.create({
      articleId,
      userId: req.user._id,
      parentId: parent ? parent._id : null,
      content,
    });

    if (parent) {
      await ArticleComment.findByIdAndUpdate(parent._id, { $inc: { replyCount: 1 } });
    }

    const populated = await ArticleComment.findById(comment._id)
      .populate('userId', 'name avatar role')
      .lean();

    RecommendationEvent.create({
      userId: req.user._id,
      articleId,
      eventType: 'comment',
      source: 'article_detail',
      recommendationModel: 'behavior_log',
      context: { parentId: parentId || null },
    }).catch(() => {});

    res.status(201).json({
      comment: sanitizeComment(populated),
    });
  } catch (error) {
    console.error('Error creating article comment:', error);
    res.status(500).json({
      error: 'Lỗi gửi bình luận',
      message: error.message,
    });
  }
});

router.post('/:id/comments/:commentId/report', authMiddleware, async (req, res) => {
  try {
    const { commentId, id: articleId } = req.params;
    // Điều kiện reportedBy: {$ne} đảm bảo atomic — chỉ khớp (và chỉ tăng reportCount) nếu
    // user này CHƯA báo cáo bình luận này, chặn 1 tài khoản gọi lặp lại để đẩy count giả tạo.
    const comment = await ArticleComment.findOneAndUpdate(
      { _id: commentId, articleId, status: 'visible', reportedBy: { $ne: req.user._id } },
      { $inc: { reportCount: 1 }, $push: { reportedBy: req.user._id } },
      { new: true }
    );
    if (!comment) {
      const exists = await ArticleComment.exists({ _id: commentId, articleId, status: 'visible' });
      if (!exists) return res.status(404).json({ error: 'Không tìm thấy bình luận' });
      // Đã báo cáo trước đó — trả success để idempotent, không cho báo cáo lặp lại tăng thêm count
      return res.json({ success: true, alreadyReported: true });
    }
    res.json({ success: true });
  } catch (error) {
    console.error('Error reporting comment:', error);
    res.status(500).json({
      error: 'Lỗi báo cáo bình luận',
      message: error.message,
    });
  }
});

/**
 * @swagger
 * /api/articles/{id}:
 *   get:
 *     summary: Lấy chi tiết bài viết theo ID
 *     tags: [Articles]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         description: Article ID
 *         schema:
 *           type: string
 *           example: 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6'
 *     responses:
 *       200:
 *         description: Chi tiết bài viết
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Article'
 *       404:
 *         description: Không tìm thấy bài viết
 *       500:
 *         description: Lỗi server
 */
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const articleId = req.params.id;
    // includePending chỉ có hiệu lực với tài khoản staff — xem ghi chú ở GET /
    const isStaff = !!(req.user && ['admin', 'moderator', 'chief_editor'].includes(req.user.role));
    const includePending = isStaff && req.query.includePending === 'true';
    console.log(`📖 Fetching article: ${articleId}`);

    // ⚡ Method 1: Atomic increment + fetch
    const query = includePending
      ? { _id: articleId }
      : Article.publishableQuery({ _id: articleId });
    const article = await Article.findOneAndUpdate(
      query,
      { $inc: { view_count: 1 } },
      { new: true, select: Article.PUBLIC_FIELD_EXCLUSION } // Trả về document SAU khi increment, ẩn field nội bộ tòa soạn
    );

    if (!article) {
      console.log(`❌ Article not found: ${articleId}`);
      return res.status(404).json({
        error: 'Không tìm thấy bài viết'
      });
    }

    console.log(`✅ Article found, view_count incremented to: ${article.view_count}`);

    // Trả response với view_count đã tăng
    res.json(article);

  } catch (error) {
    console.error('❌ Error fetching article:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy bài viết',
      message: error.message
    });
  }
});

// GET /api/articles/search/suggestions?q=...
router.get('/search/suggestions', async (req, res) => {
  try {
    const q = normalizeSearchText(req.query.q || req.query.query || '');
    const limit = Math.min(12, Math.max(1, parseInt(req.query.limit) || 8));

    if (q.length < 2) {
      return res.json({ suggestions: [] });
    }

    const regex = new RegExp(escapeRegex(q), 'i');
    const query = Article.publishableQuery({
      $or: [
        { title: regex },
        { category: regex },
        { tags: regex },
        { source: regex },
      ],
    });

    const articles = await Article.find(query)
      .sort({ view_count: -1, crawl_timestamp: -1 })
      .limit(40)
      .select('title category tags source view_count')
      .lean();

    const suggestions = [];
    const seen = new Set();

    for (const article of articles) {
      const title = normalizeSearchText(article.title);
      if (title && title.toLowerCase().includes(q.toLowerCase())) {
        pushSuggestion(suggestions, seen, {
          text: title,
          type: 'article',
          count: article.view_count || 0,
        });
      }

      if (article.category && regex.test(article.category)) {
        pushSuggestion(suggestions, seen, {
          text: article.category,
          type: 'category',
          count: 1,
        });
      }

      for (const tag of article.tags || []) {
        if (regex.test(tag)) {
          pushSuggestion(suggestions, seen, {
            text: tag,
            type: 'tag',
            count: 1,
          });
        }
      }

      if (suggestions.length >= limit) break;
    }

    res.json({ suggestions: suggestions.slice(0, limit), query: q });
  } catch (error) {
    console.error('Error getting search suggestions:', error);
    res.status(500).json({
      error: 'Lỗi lấy gợi ý tìm kiếm',
      message: error.message
    });
  }
});

// GET /api/articles/search/trending
router.get('/search/trending', async (req, res) => {
  try {
    const limit = Math.min(20, Math.max(1, parseInt(req.query.limit) || 12));
    const baseMatch = Article.publishableQuery({});

    const [tagRows, categoryRows, titleRows] = await Promise.all([
      Article.aggregate([
        { $match: baseMatch },
        { $unwind: '$tags' },
        { $match: { tags: { $type: 'string', $ne: '' } } },
        { $group: { _id: '$tags', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: limit },
      ]),
      Article.aggregate([
        { $match: baseMatch },
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 8 },
      ]),
      Article.find(baseMatch)
        .sort({ view_count: -1, crawl_timestamp: -1 })
        .limit(5)
        .select('title view_count')
        .lean(),
    ]);

    const suggestions = [];
    const seen = new Set();
    for (const row of tagRows) {
      pushSuggestion(suggestions, seen, {
        text: row._id,
        type: 'tag',
        count: row.count,
      });
    }
    for (const row of categoryRows) {
      pushSuggestion(suggestions, seen, {
        text: row._id || 'Khác',
        type: 'category',
        count: row.count,
      });
    }
    for (const article of titleRows) {
      pushSuggestion(suggestions, seen, {
        text: article.title,
        type: 'article',
        count: article.view_count || 0,
      });
    }

    res.json({ suggestions: suggestions.slice(0, limit) });
  } catch (error) {
    console.error('Error getting trending search suggestions:', error);
    res.status(500).json({
      error: 'Lỗi lấy chủ đề tìm kiếm thịnh hành',
      message: error.message
    });
  }
});

// GET /api/articles/search/history - recent authenticated user search queries
router.get('/search/history', authMiddleware, async (req, res) => {
  try {
    const limit = Math.min(20, Math.max(1, parseInt(req.query.limit) || 10));
    const rows = await RecommendationEvent.aggregate([
      {
        $match: {
          userId: req.userId,
          source: 'search',
          'context.query': { $type: 'string', $ne: '' },
        }
      },
      { $sort: { occurredAt: -1 } },
      {
        $group: {
          _id: '$context.query',
          lastSearchedAt: { $first: '$occurredAt' },
          count: { $sum: 1 },
        }
      },
      { $sort: { lastSearchedAt: -1 } },
      { $limit: limit },
    ]);

    res.json({
      suggestions: rows.map(row => ({
        text: row._id,
        type: 'history',
        count: row.count,
        lastSearchedAt: row.lastSearchedAt,
      })),
    });
  } catch (error) {
    console.error('Error getting search history:', error);
    res.status(500).json({
      error: 'Lỗi lấy lịch sử tìm kiếm',
      message: error.message,
    });
  }
});

// POST /api/articles/search/click - log a clicked semantic search result
router.post('/search/click', authMiddleware, async (req, res) => {
  try {
    const {
      articleId,
      query,
      sessionId,
      position,
      recommendationScore,
      recommendationModel = 'atlas_vector_semantic_hybrid',
      reasonCodes = [],
      category,
      articleSource,
    } = req.body;

    if (!articleId || !query) {
      return res.status(400).json({ error: 'Thiếu articleId hoặc query' });
    }

    await RecommendationEvent.create({
      userId: req.userId,
      articleId,
      eventType: 'click',
      sessionId,
      position,
      recommendationScore,
      recommendationModel,
      source: 'search',
      context: {
        query,
        category,
        articleSource,
        reasonCodes,
      },
    });

    res.status(201).json({ success: true });
  } catch (error) {
    console.error('Error logging search click:', error);
    res.status(500).json({
      error: 'Không thể ghi nhận click tìm kiếm',
      message: error.message,
    });
  }
});

// GET /api/articles/search/semantic/status - lightweight encoder/cache diagnostics
router.get('/search/semantic/status', async (req, res) => {
  res.json({
    index: ATLAS_VECTOR_SEARCH_INDEX,
    vectorSearchTargets: VECTOR_SEARCH_TARGETS,
    fallbackDefaultModel: DEFAULT_VECTOR_SEARCH_MODEL,
    activeDefaultModel: getSemanticEmbeddingModel(),
    encoder: SemanticEncoder.stats(),
    resultCache: {
      size: _semanticResultCache.size,
      ttlMs: SEMANTIC_RESULT_CACHE_TTL,
      maxSize: SEMANTIC_RESULT_CACHE_MAX,
    },
  });
});

// GET /api/articles/search/semantic?q=...&model=bkai|aiteamvn
router.get('/search/semantic', optionalAuth, async (req, res) => {
  const q = normalizeSearchText(req.query.q || req.query.query || '');
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
  const category = normalizeSearchText(req.query.category || '');
  const source = normalizeSearchText(req.query.source || '');
  // Chọn model embedding — ?model= tường minh (dùng cho công cụ so sánh nội bộ, không đổi mặc
  // định của app) được ưu tiên trước; nếu không có thì dùng đúng model admin đã chọn ở Cài đặt >
  // Gợi ý (SystemSettings.search.semanticEmbeddingModel, cache ở utils/searchSettings.js) — đây là
  // model thật sự áp dụng cho mọi người dùng ứng dụng.
  const modelKey = VECTOR_SEARCH_TARGETS[req.query.model] ? req.query.model : getSemanticEmbeddingModel();
  const vectorTarget = VECTOR_SEARCH_TARGETS[modelKey];

  if (q.length < 2) {
    return res.status(400).json({
      error: 'Từ khóa tìm kiếm phải có ít nhất 2 ký tự'
    });
  }

  try {
    const resultCacheKey = semanticResultCacheKey({ q, page, limit, category, source, model: modelKey });
    if (!req.userId) {
      pruneSemanticResultCache();
      const cached = _semanticResultCache.get(resultCacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return res.json({
          ...cached.payload,
          semanticResultCacheHit: true,
        });
      }
    }

    const encoded = await SemanticEncoder.encode(q, modelKey);
    const now = new Date();
    const searchSessionId = `search_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const candidateLimit = Math.min(200, Math.max(limit * 5, 60));

    const postMatch = Article.publishableQuery({
      [vectorTarget.field]: { $exists: true, $type: 'array', $ne: [] },
      homepage_hidden: { $ne: true },
    });
    if (category && category !== 'Tất cả') {
      postMatch.category = category;
    }
    if (source && VALID_SOURCES.includes(source)) {
      postMatch.source = source;
    }

    const pipeline = [
      {
        $vectorSearch: {
          index: vectorTarget.index,
          path: vectorTarget.field,
          queryVector: encoded.embedding,
          numCandidates: Math.max(candidateLimit * 4, 120),
          limit: candidateLimit,
        }
      },
      {
        $addFields: {
          semantic_score: { $meta: 'vectorSearchScore' },
        }
      },
      { $match: postMatch },
      {
        $addFields: {
          effective_date: {
            $ifNull: [
              '$published_at',
              {
                $ifNull: [
                  '$discovered_at',
                  {
                    $dateFromString: {
                      dateString: '$crawl_timestamp',
                      format: '%Y-%m-%d %H:%M:%S',
                      onError: '$createdAt',
                      onNull: '$createdAt'
                    }
                  }
                ]
              }
            ]
          },
          view_count_num: {
            $convert: { input: '$view_count', to: 'double', onError: 0, onNull: 0 }
          },
          quality_score_num: {
            $convert: { input: '$quality_score', to: 'double', onError: 0, onNull: 0 }
          }
        }
      },
      {
        $addFields: {
          age_hours: {
            $max: [
              0,
              {
                $divide: [
                  { $subtract: [now, '$effective_date'] },
                  1000 * 60 * 60
                ]
              }
            ]
          }
        }
      },
      {
        $addFields: {
          recency_score: {
            $divide: [1, { $add: [1, { $divide: ['$age_hours', 24] }] }]
          },
          popularity_score: {
            $divide: [
              { $ln: { $add: ['$view_count_num', 1] } },
              8
            ]
          },
          quality_score_norm: {
            $divide: [{ $min: ['$quality_score_num', 100] }, 100]
          }
        }
      },
      {
        $addFields: {
          ranking_score: {
            $add: [
              { $multiply: ['$semantic_score', 0.68] },
              { $multiply: ['$recency_score', 0.17] },
              { $multiply: ['$popularity_score', 0.10] },
              { $multiply: ['$quality_score_norm', 0.05] }
            ]
          }
        }
      },
      { $sort: { ranking_score: -1, crawl_timestamp: -1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      {
        $project: {
          // Field pipeline nội bộ (tính toán riêng cho ranking) — không liên quan tòa soạn
          recency_score: 0,
          popularity_score: 0,
          quality_score_norm: 0,
          view_count_num: 0,
          quality_score_num: 0,
          age_hours: 0,
          effective_date: 0,
          __v: 0,
          // Field nghiệp vụ tòa soạn nội bộ (kể cả embedding) — trước đây route này chỉ tự loại
          // trừ field pipeline-scratch, không kế thừa danh sách ẩn chung như GET /:id
          ...Article.PUBLIC_FIELD_PROJECTION_EXCLUDE,
        }
      }
    ];

    const rawArticles = await Article.aggregate(pipeline);
    const articles = rawArticles.map((article, index) => {
      const { labels, reasonCodes } = buildSearchLabels(article);
      const position = (page - 1) * limit + index;
      const payload = {
        ...article,
        searchMeta: {
          sessionId: searchSessionId,
          position,
          ranking: 'semantic_hybrid',
          semanticScore: Number(article.semantic_score || 0),
          rankingScore: Number(article.ranking_score || 0),
          labels,
          reasonCodes,
        }
      };
      delete payload.semantic_score;
      return payload;
    });

    if (req.userId && articles.length > 0) {
      const impressionDocs = articles.map(article => ({
        userId: req.userId,
        articleId: article._id,
        eventType: 'impression',
        sessionId: searchSessionId,
        position: article.searchMeta.position,
        recommendationScore: article.searchMeta.rankingScore,
        recommendationModel: 'atlas_vector_semantic_hybrid',
        source: 'search',
        context: {
          query: q,
          category: article.category,
          articleSource: article.source,
          reasonCodes: article.searchMeta.reasonCodes,
        },
      }));
      RecommendationEvent.insertMany(impressionDocs, { ordered: false }).catch(error => {
        console.warn('Search impression logging skipped:', error.message);
      });
    }

    const responsePayload = {
      articles,
      searchTerm: q,
      searchSessionId,
      currentPage: page,
      totalPages: articles.length < limit ? page : page + 1,
      total: articles.length,
      hasMore: articles.length === limit,
      ranking: 'atlas_vector_semantic_recency_popularity_quality',
      embeddingModel: encoded.model,
      embeddingDimension: encoded.dimension,
      semanticCacheHit: encoded.cacheHit === true,
      semanticResultCacheHit: false,
    };

    if (!req.userId) {
      _semanticResultCache.set(resultCacheKey, {
        payload: responsePayload,
        expiresAt: Date.now() + SEMANTIC_RESULT_CACHE_TTL,
      });
      pruneSemanticResultCache();
    }

    res.json(responsePayload);
  } catch (error) {
    console.error('Semantic search fallback:', error.message);
    const result = await Article.findByFilters({
      search: q,
      category,
      source,
      page,
      limit,
      includePending: false,
    });

    res.json({
      articles: result.articles,
      searchTerm: q,
      ...result.pagination,
      ranking: 'semantic_unavailable_lexical_fallback',
      semanticError: error.message,
    });
  }
});

/**
 * @swagger
 * /api/articles/search/{query}:
 *   get:
 *     summary: Tìm kiếm bài viết
 *     tags: [Articles]
 *     parameters:
 *       - name: query
 *         in: path
 *         required: true
 *         description: Từ khóa tìm kiếm
 *         schema:
 *           type: string
 *           example: 'công nghệ'
 *       - $ref: '#/components/parameters/pageParam'
 *       - $ref: '#/components/parameters/limitParam'
 *       - $ref: '#/components/parameters/categoryParam'
 *       - $ref: '#/components/parameters/sourceParam'
 *     responses:
 *       200:
 *         description: Kết quả tìm kiếm
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 articles:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/Article'
 *                 searchTerm:
 *                   type: string
 *                 currentPage:
 *                   type: integer
 *                 totalPages:
 *                   type: integer
 *                 total:
 *                   type: integer
 *       400:
 *         description: Từ khóa không hợp lệ
 *       500:
 *         description: Lỗi server
 */
router.get('/search/:query', optionalAuth, async (req, res) => {
  try {
    const { query } = req.params;
    const { page = 1, limit = 20, category, source, includePending } = req.query;
    // includePending chỉ có hiệu lực với tài khoản staff — xem ghi chú ở GET /
    const isStaff = !!(req.user && ['admin', 'moderator', 'chief_editor'].includes(req.user.role));

    if (!query || query.trim().length < 2) {
      return res.status(400).json({
        error: 'Từ khóa tìm kiếm phải có ít nhất 2 ký tự'
      });
    }

    const result = await Article.findByFilters({
      search: query.trim(),
      category,
      source,
      page: parseInt(page),
      limit: Math.min(50, parseInt(limit)),
      includePending: isStaff && includePending === 'true'
    });
    
    res.json({
      articles: result.articles,
      searchTerm: query,
      ...result.pagination
    });
    
  } catch (error) {
    console.error('Error searching articles:', error);
    res.status(500).json({
      error: 'Lỗi khi tìm kiếm',
      message: error.message
    });
  }
});

/**
 * @swagger
 * /api/articles/batch:
 *   post:
 *     summary: Lấy nhiều bài viết theo IDs
 *     tags: [Articles]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               ids:
 *                 type: array
 *                 items:
 *                   type: string
 *                 example: ['id1', 'id2', 'id3']
 *     responses:
 *       200:
 *         description: Danh sách bài viết
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Article'
 *       400:
 *         description: Danh sách ID không hợp lệ
 */
router.post('/batch', optionalAuth, async (req, res) => {
  try {
    const { ids } = req.body;

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({
        error: 'Danh sách ID không hợp lệ'
      });
    }

    if (ids.length > 100) {
      return res.status(400).json({
        error: 'Không thể lấy quá 100 bài viết cùng lúc'
      });
    }

    // includePending chỉ có hiệu lực với tài khoản staff — xem ghi chú ở GET /
    const isStaff = !!(req.user && ['admin', 'moderator', 'chief_editor'].includes(req.user.role));
    const includePending = isStaff && (req.query.includePending === 'true' || req.body.includePending === true);
    const query = includePending
      ? { _id: { $in: ids } }
      : Article.publishableQuery({ _id: { $in: ids } });
    // .select(...) ẩn field nội bộ tòa soạn — trước đây route này trả nguyên document, lộ hết
    // moderation_reason/edit_history/submitted_by/... giống lỗ hổng đã vá ở GET /:id.
    const articles = await Article.find(query).select(Article.PUBLIC_FIELD_EXCLUSION).lean();
    res.json(articles);
    
  } catch (error) {
    console.error('Error in batch fetch:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy danh sách bài viết',
      message: error.message
    });
  }
});

// POST /api/articles/:id/view - Tăng view count (fire-and-forget từ client)
router.post('/:id/view', async (req, res) => {
  try {
    const result = await Article.findByIdAndUpdate(
      req.params.id,
      { $inc: { view_count: 1 } },
      { new: false }
    );

    if (!result) {
      return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    }

    res.json({ success: true, view_count: (result.view_count || 0) + 1 });
  } catch (error) {
    console.error('Error incrementing view count:', error);
    res.status(500).json({ error: 'Lỗi khi cập nhật lượt xem' });
  }
});

router.invalidateHomeCandidatePoolCache = invalidateHomeCandidatePoolCache;
module.exports = router;
