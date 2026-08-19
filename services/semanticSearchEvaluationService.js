const Article = require('../models/Article');
const SemanticEncoder = require('./semanticEncoderService');

const DEFAULT_QUERIES = [
  'lừa đảo qua mạng',
  'giá vàng tăng',
  'tội phạm công nghệ cao',
  'tuyển sinh đại học',
];

const ATLAS_VECTOR_SEARCH_INDEX = process.env.ATLAS_VECTOR_SEARCH_INDEX
  || 'article_semantic_vector_index';

// Đăng ký index/field theo model — khớp routes/articles.js (VECTOR_SEARCH_TARGETS) và
// SemanticEncoder.MODEL_REGISTRY. Cho phép chạy đúng 1 bộ query mẫu qua nhiều model khác nhau để
// so sánh trực tiếp (xem runComparison), không chỉ đánh giá 1 model như trước.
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
const DEFAULT_MODEL_KEY = 'bkai';

function normalizeText(value = '') {
  return String(value).trim().replace(/\s+/g, ' ');
}

function parseDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function buildResult(article, index) {
  return {
    rank: index + 1,
    articleId: article._id,
    title: article.title || '',
    source: article.source || '',
    category: article.category || '',
    url: article.url || '',
    publishedAt: parseDate(article.published_at || article.discovered_at || article.publish_date || article.createdAt),
    qualityScore: Number(article.quality_score || 0),
    viewCount: Number(article.view_count || 0),
    semanticScore: article.semantic_score !== undefined ? Number(article.semantic_score || 0) : null,
    rankingScore: article.ranking_score !== undefined ? Number(article.ranking_score || 0) : null,
    manualLabel: 'unrated',
    note: '',
  };
}

async function runSemanticQuery(query, topK = 10, modelKey = DEFAULT_MODEL_KEY) {
  const q = normalizeText(query);
  const vectorTarget = VECTOR_SEARCH_TARGETS[modelKey] || VECTOR_SEARCH_TARGETS[DEFAULT_MODEL_KEY];
  if (q.length < 2) {
    return {
      query: q,
      topK,
      ranking: 'invalid_query',
      semanticError: 'Query phải có ít nhất 2 ký tự',
      results: [],
    };
  }

  try {
    const encoded = await SemanticEncoder.encode(q, modelKey);
    const now = new Date();
    const candidateLimit = Math.min(200, Math.max(topK * 5, 60));
    const postMatch = Article.publishableQuery({
      [vectorTarget.field]: { $exists: true, $type: 'array', $ne: [] },
      homepage_hidden: { $ne: true },
    });

    const rows = await Article.aggregate([
      {
        $vectorSearch: {
          index: vectorTarget.index,
          path: vectorTarget.field,
          queryVector: encoded.embedding,
          numCandidates: Math.max(candidateLimit * 4, 120),
          limit: candidateLimit,
        }
      },
      { $addFields: { semantic_score: { $meta: 'vectorSearchScore' } } },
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
                      onNull: '$createdAt',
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
            $max: [0, { $divide: [{ $subtract: [now, '$effective_date'] }, 1000 * 60 * 60] }]
          }
        }
      },
      {
        $addFields: {
          recency_score: { $divide: [1, { $add: [1, { $divide: ['$age_hours', 24] }] }] },
          popularity_score: { $divide: [{ $ln: { $add: ['$view_count_num', 1] } }, 8] },
          quality_score_norm: { $divide: [{ $min: ['$quality_score_num', 100] }, 100] },
        }
      },
      {
        $addFields: {
          ranking_score: {
            $add: [
              { $multiply: ['$semantic_score', 0.68] },
              { $multiply: ['$recency_score', 0.17] },
              { $multiply: ['$popularity_score', 0.10] },
              { $multiply: ['$quality_score_norm', 0.05] },
            ]
          }
        }
      },
      { $sort: { ranking_score: -1, crawl_timestamp: -1 } },
      { $limit: topK },
      {
        $project: {
          _id: 1,
          title: 1,
          source: 1,
          category: 1,
          url: 1,
          published_at: 1,
          discovered_at: 1,
          publish_date: 1,
          createdAt: 1,
          quality_score: 1,
          view_count: 1,
          semantic_score: 1,
          ranking_score: 1,
        }
      },
    ]);

    return {
      query: q,
      topK,
      ranking: 'atlas_vector_semantic_recency_popularity_quality',
      modelKey,
      embeddingModel: encoded.model,
      embeddingDimension: encoded.dimension,
      semanticError: '',
      results: rows.map(buildResult),
    };
  } catch (error) {
    const fallback = await Article.findByFilters({
      search: q,
      page: 1,
      limit: topK,
      includePending: false,
    });

    return {
      query: q,
      topK,
      ranking: 'semantic_unavailable_lexical_fallback',
      modelKey,
      embeddingModel: '',
      embeddingDimension: 0,
      semanticError: error.message,
      results: (fallback.articles || []).slice(0, topK).map(buildResult),
    };
  }
}

async function runEvaluation({ queries = DEFAULT_QUERIES, topK = 10, modelKey = DEFAULT_MODEL_KEY } = {}) {
  const safeTopK = Math.max(1, Math.min(20, parseInt(topK, 10) || 10));
  const safeModelKey = VECTOR_SEARCH_TARGETS[modelKey] ? modelKey : DEFAULT_MODEL_KEY;
  const safeQueries = (queries || [])
    .map(normalizeText)
    .filter(query => query.length >= 2)
    .slice(0, 20);

  const queryResults = [];
  for (const query of safeQueries) {
    queryResults.push(await runSemanticQuery(query, safeTopK, safeModelKey));
  }

  const failed = queryResults.filter(item => item.ranking === 'invalid_query').length;
  const fallback = queryResults.filter(item => item.ranking.includes('fallback')).length;

  return {
    queries: queryResults,
    queryCount: queryResults.length,
    topK: safeTopK,
    modelKey: safeModelKey,
    status: failed === queryResults.length ? 'failed' : fallback > 0 || failed > 0 ? 'partial' : 'success',
  };
}

// So sánh song song nhiều model embedding trên ĐÚNG cùng 1 bộ query — chạy runSemanticQuery cho
// từng model rồi gộp lại theo từng query, để nhìn ngay top-K của model A/B lệch nhau chỗ nào
// thay vì phải tự đối chiếu 2 lần chạy runEvaluation() riêng biệt bằng tay.
async function runComparison({ queries = DEFAULT_QUERIES, topK = 10, modelKeys } = {}) {
  const safeTopK = Math.max(1, Math.min(20, parseInt(topK, 10) || 10));
  const safeModelKeys = (Array.isArray(modelKeys) && modelKeys.length > 0
    ? modelKeys
    : Object.keys(VECTOR_SEARCH_TARGETS)
  ).filter(key => VECTOR_SEARCH_TARGETS[key]);
  const safeQueries = (queries || [])
    .map(normalizeText)
    .filter(query => query.length >= 2)
    .slice(0, 20);

  const comparisons = [];
  for (const query of safeQueries) {
    const byModel = {};
    for (const modelKey of safeModelKeys) {
      byModel[modelKey] = await runSemanticQuery(query, safeTopK, modelKey);
    }
    // Overlap@K nhanh — bao nhiêu bài trong top-K của model đầu tiên cũng xuất hiện trong top-K
    // của (các) model còn lại. Không thay thế được đánh giá thủ công relevant/partial/irrelevant
    // (vẫn phải làm trên từng runEvaluation riêng), chỉ là tín hiệu nhanh 2 model "đồng ý" tới đâu.
    const [firstKey, ...restKeys] = safeModelKeys;
    const firstIds = new Set((byModel[firstKey]?.results || []).map(r => String(r.articleId)));
    const overlap = {};
    for (const key of restKeys) {
      const ids = new Set((byModel[key]?.results || []).map(r => String(r.articleId)));
      const shared = [...firstIds].filter(id => ids.has(id)).length;
      overlap[`${firstKey}_vs_${key}`] = firstIds.size ? shared / firstIds.size : 0;
    }
    comparisons.push({ query, models: byModel, overlapAtK: overlap });
  }

  return {
    comparisons,
    queryCount: comparisons.length,
    topK: safeTopK,
    modelKeys: safeModelKeys,
  };
}

module.exports = {
  DEFAULT_QUERIES,
  VECTOR_SEARCH_TARGETS,
  DEFAULT_MODEL_KEY,
  runEvaluation,
  runSemanticQuery,
  runComparison,
};
