// routes/personalization.js - Personalization and recommendation endpoints

const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');
const Article = require('../models/Article');
const UserPreference = require('../models/UserPreference');
const Bookmark = require('../models/Bookmark');
const ReadingHistory = require('../models/ReadingHistory');
const RecommendationEvent = require('../models/RecommendationEvent');
const SystemSettings = require('../models/SystemSettings');
const RecommendationService = require('../services/recommendationService');
const RecommendationEventService = require('../services/recommendationEventService');
const TwoTowerRecommendationService = require('../services/twoTowerRecommendationService');
const NewsReRanker = require('../services/newsReRanker');

const buildSessionId = () => `rec_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

const logRecommendationEvents = async (events) => {
  await RecommendationEventService.logMany(events);
};

const RECOMMENDER_STRATEGIES = new Set(['latest', 'trending', 'rule_based', 'two_tower', 'hybrid']);
// 3 chiến lược thật sự dùng tín hiệu RIÊNG của user (lịch sử đọc/embedding/sở thích) — khi user tự
// tắt "Bật cá nhân hóa" ở Cài đặt, phải ép về 1 chiến lược không đụng tới hồ sơ cá nhân của họ.
const PERSONALIZED_STRATEGIES = new Set(['rule_based', 'two_tower', 'hybrid']);

function normalizeStrategy(value) {
  if (value === 'rule_based_hybrid') return 'hybrid';
  if (value === 'rule') return 'rule_based';
  return RECOMMENDER_STRATEGIES.has(value) ? value : null;
}

async function getRecommenderConfig(queryModel) {
  const settings = await SystemSettings.findOne({ key: 'main' }).lean().catch(() => null);
  const configuredStrategy = normalizeStrategy(settings?.recommender?.strategy) ||
    normalizeStrategy(process.env.DEFAULT_RECOMMENDATION_MODEL) ||
    'hybrid';
  const allowClientOverride = settings?.recommender?.allowClientOverride !== false;
  const requestedStrategy = allowClientOverride ? normalizeStrategy(queryModel) : null;

  return {
    strategy: requestedStrategy || configuredStrategy,
    configuredStrategy,
    requestedStrategy,
    allowClientOverride,
  };
}

async function buildArticleQuery(userId, excludeRead) {
  let query = {};
  if (excludeRead) {
    const readHistory = await ReadingHistory.find({ userId })
      .select('articleId')
      .lean();
    const excludedArticleIds = readHistory.map(h => h.articleId).filter(Boolean);
    if (excludedArticleIds.length > 0) {
      query._id = { $nin: excludedArticleIds };
    }
  }
  return Article.publishableQuery(query);
}

async function getLatestRecommendations(userId, options = {}) {
  const { limit = 20, excludeRead = true } = options;
  const query = await buildArticleQuery(userId, excludeRead);
  const articles = await Article.find(query)
    .select(Article.PUBLIC_FIELD_EXCLUSION)
    .sort({ published_at: -1, crawl_timestamp: -1 })
    .limit(limit)
    .lean();

  return articles.map(article => {
    const recencyScore = RecommendationService.calculateRecencyScore(
      RecommendationService.getArticleDate(article)
    );
    const popularityScore = RecommendationService.calculatePopularityScore(article);
    return {
      article,
      scores: {
        relevance: 0,
        recency: recencyScore,
        popularity: popularityScore,
        final: recencyScore,
        adjusted: recencyScore,
        model: 'latest',
      },
    };
  });
}

async function getTrendingRecommendations(userId, options = {}) {
  const { limit = 20, excludeRead = true } = options;
  const query = await buildArticleQuery(userId, excludeRead);
  const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  const articles = await Article.find({
    ...query,
    $or: [
      { published_at: { $gte: threeDaysAgo } },
      {
        published_at: { $exists: false },
        crawl_timestamp: { $gte: RecommendationService.dateString(threeDaysAgo) },
      },
    ],
  })
    .select(Article.PUBLIC_FIELD_EXCLUSION)
    .sort({ view_count: -1, published_at: -1, crawl_timestamp: -1 })
    .limit(limit)
    .lean();

  return articles.map(article => {
    const popularityScore = RecommendationService.calculatePopularityScore(article);
    const recencyScore = RecommendationService.calculateRecencyScore(
      RecommendationService.getArticleDate(article)
    );
    const adjustedScore = (popularityScore * 0.7) + (recencyScore * 0.3);
    return {
      article,
      scores: {
        relevance: 0,
        recency: recencyScore,
        popularity: popularityScore,
        final: adjustedScore,
        adjusted: adjustedScore,
        model: 'trending',
      },
    };
  });
}

async function getFeedRecommendations(userId, strategy, options = {}) {
  switch (strategy) {
    case 'latest':
      return getLatestRecommendations(userId, options);
    case 'trending':
      return getTrendingRecommendations(userId, options);
    case 'two_tower':
      return TwoTowerRecommendationService.getRecommendations(userId, {
        ...options,
        minScore: 0,
      });
    case 'rule_based':
      return RecommendationService.getRecommendations(userId, {
        ...options,
        minScore: 15,
      });
    case 'hybrid':
    default: {
      const twoTower = await TwoTowerRecommendationService.getRecommendations(userId, {
        ...options,
        minScore: 0,
      });
      if (twoTower.length > 0) return twoTower;
      return RecommendationService.getRecommendations(userId, {
        ...options,
        minScore: 15,
      });
    }
  }
}

function mapToObject(mapLike) {
  if (!mapLike) return {};
  if (mapLike instanceof Map) return Object.fromEntries(mapLike.entries());
  return mapLike;
}

async function buildReasonContext(userId) {
  const [preferences, bookmarks] = await Promise.all([
    UserPreference.findOne({ userId }).lean(),
    Bookmark.find({ userId }).select('articleData').lean(),
  ]);

  const categoryInterests = mapToObject(preferences?.categoryInterests);
  const sourceInterests = mapToObject(preferences?.sourceInterests);
  const tagInterests = mapToObject(preferences?.tagInterests);
  const bookmarkedCategories = new Set();
  const bookmarkedTags = new Set();

  for (const bookmark of bookmarks) {
    const articleData = bookmark.articleData || {};
    if (articleData.category) bookmarkedCategories.add(articleData.category);
    for (const tag of articleData.tags || []) bookmarkedTags.add(tag);
  }

  return {
    categoryInterests,
    sourceInterests,
    tagInterests,
    bookmarkedCategories,
    bookmarkedTags,
    favoriteCategories: preferences?.explicitPreferences?.favoriteCategories || [],
    favoriteSources: preferences?.explicitPreferences?.favoriteSources || [],
  };
}

function buildRecommendationReasons(article, scores = {}, context) {
  const reasons = [];
  const codes = new Set();
  const add = (code, text, type = 'personal') => {
    if (!text || codes.has(code)) return;
    codes.add(code);
    reasons.push({ code, text, type });
  };

  const categoryScore = Number(context.categoryInterests?.[article.category] || 0);
  const sourceScore = Number(context.sourceInterests?.[article.source] || 0);
  const tagMatches = (article.tags || [])
    .filter(tag => Number(context.tagInterests?.[tag] || 0) >= 55)
    .slice(0, 2);
  const bookmarkTagMatch = (article.tags || []).some(tag => context.bookmarkedTags.has(tag));

  if (context.favoriteCategories?.includes(article.category)) {
    add('favorite_category', `Vì ${article.category} là danh mục yêu thích của bạn`, 'explicit');
  }
  if (context.favoriteSources?.includes(article.source)) {
    add('favorite_source', `Vì ${article.source} là nguồn bạn đã chọn theo dõi`, 'explicit');
  }
  if (context.bookmarkedCategories.has(article.category) || bookmarkTagMatch) {
    add('bookmarked_topic', 'Vì bạn đã lưu bài cùng chủ đề', 'bookmark');
  }
  if (categoryScore >= 60) {
    add('category_interest', `Vì bạn đọc nhiều bài ${article.category}`, 'interest');
  }
  if (tagMatches.length > 0) {
    add('tag_interest', `Phù hợp với chủ đề ${tagMatches[0]}`, 'interest');
  }
  if (sourceScore >= 65) {
    add('source_interest', `Bạn thường đọc tin từ ${article.source}`, 'interest');
  }
  if (Number(scores.popularity || 0) >= 35 || Number(article.view_count || 0) >= 20) {
    add('trending', 'Tin đang được quan tâm', 'trending');
  }
  if (Number(scores.relevance || 0) >= 25) {
    add('reading_history', 'Phù hợp với lịch sử đọc', 'history');
  }
  if (Number(scores.recency || 0) >= 80) {
    add('fresh_news', 'Tin mới cập nhật', 'fresh');
  }

  if (reasons.length === 0) {
    add('recommended_for_you', 'Được gợi ý cho bạn', 'default');
  }

  return reasons.slice(0, 3);
}

/**
 * @route   GET /api/personalization/recommendations
 * @desc    Get personalized article recommendations
 * @access  Private
 */
router.get('/recommendations', authMiddleware, async (req, res) => {
  try {
    const {
      limit = 20,
      excludeRead = 'true',
      minScore = 20,
      categories,
      sources
    } = req.query;

    const options = {
      limit: parseInt(limit),
      excludeRead: excludeRead === 'true',
      minScore: parseFloat(minScore),
      categories: categories ? categories.split(',') : null,
      sources: sources ? sources.split(',') : null
    };

    const recommendations = await RecommendationService.getRecommendations(
      req.userId,
      options
    );

    res.json({
      recommendations: recommendations.map(r => ({
        article: r.article,
        scores: r.scores
      })),
      count: recommendations.length,
      settings: {
        excludeRead: options.excludeRead,
        minScore: options.minScore
      }
    });
  } catch (error) {
    console.error('Get recommendations error:', error);
    res.status(500).json({ error: 'Không thể lấy đề xuất bài viết' });
  }
});

/**
 * @route   GET /api/personalization/interests
 * @desc    Get user's interest profile
 * @access  Private
 */
router.get('/interests', authMiddleware, async (req, res) => {
  try {
    // Get or create and update preferences from recent activity
    const preferences = await UserPreference.updateFromHistory(req.userId);

    const topInterests = preferences.getTopInterests(20);

    res.json({
      interests: {
        categories: Object.fromEntries(preferences.categoryInterests),
        sources: Object.fromEntries(preferences.sourceInterests),
        tags: Object.fromEntries(preferences.tagInterests)
      },
      topInterests,
      behavior: preferences.behavior,
      settings: preferences.settings,
      explicitPreferences: preferences.explicitPreferences
    });
  } catch (error) {
    console.error('Get interests error:', error);
    res.status(500).json({ error: 'Không thể lấy thông tin sở thích' });
  }
});

/**
 * @route   PUT /api/personalization/preferences
 * @desc    Update explicit user preferences
 * @access  Private
 */
router.put('/preferences', authMiddleware, async (req, res) => {
  try {
    const {
      favoriteCategories,
      favoriteSources,
      blockedCategories,
      blockedSources
    } = req.body;

    const preferences = await UserPreference.getOrCreate(req.userId);

    if (favoriteCategories !== undefined) {
      preferences.explicitPreferences.favoriteCategories = favoriteCategories;
    }
    if (favoriteSources !== undefined) {
      preferences.explicitPreferences.favoriteSources = favoriteSources;
    }
    if (blockedCategories !== undefined) {
      preferences.explicitPreferences.blockedCategories = blockedCategories;
    }
    if (blockedSources !== undefined) {
      preferences.explicitPreferences.blockedSources = blockedSources;
    }

    await preferences.save();

    res.json({
      message: 'Đã cập nhật sở thích',
      preferences: preferences.explicitPreferences
    });
  } catch (error) {
    console.error('Update preferences error:', error);
    res.status(500).json({ error: 'Không thể cập nhật sở thích' });
  }
});

/**
 * @route   PUT /api/personalization/settings
 * @desc    Update personalization settings
 * @access  Private
 */
router.put('/settings', authMiddleware, async (req, res) => {
  try {
    const {
      enablePersonalization,
      diversityFactor,
      recencyWeight,
      popularityWeight
    } = req.body;

    const preferences = await UserPreference.getOrCreate(req.userId);

    if (enablePersonalization !== undefined) {
      preferences.settings.enablePersonalization = enablePersonalization;
    }
    if (diversityFactor !== undefined) {
      preferences.settings.diversityFactor = Math.min(1, Math.max(0, diversityFactor));
    }
    if (recencyWeight !== undefined) {
      preferences.settings.recencyWeight = Math.min(1, Math.max(0, recencyWeight));
    }
    if (popularityWeight !== undefined) {
      preferences.settings.popularityWeight = Math.min(1, Math.max(0, popularityWeight));
    }

    await preferences.save();

    res.json({
      message: 'Đã cập nhật cài đặt',
      settings: preferences.settings
    });
  } catch (error) {
    console.error('Update settings error:', error);
    res.status(500).json({ error: 'Không thể cập nhật cài đặt' });
  }
});

/**
 * @route   GET /api/personalization/trending
 * @desc    Get trending articles
 * @access  Public
 */
router.get('/trending', async (req, res) => {
  try {
    const { limit = 10, category } = req.query;

    const trending = await RecommendationService.getTrending({
      limit: parseInt(limit),
      category
    });

    res.json({
      trending: trending.map(t => ({
        article: t.article,
        score: t.score
      })),
      count: trending.length
    });
  } catch (error) {
    console.error('Get trending error:', error);
    res.status(500).json({ error: 'Không thể lấy bài viết thịnh hành' });
  }
});

/**
 * @route   GET /api/personalization/similar/:articleId
 * @desc    Get similar articles
 * @access  Public
 */
router.get('/similar/:articleId', async (req, res) => {
  try {
    const { articleId } = req.params;
    const { limit = 5 } = req.query;

    const similar = await RecommendationService.getSimilar(
      articleId,
      parseInt(limit)
    );

    res.json({
      similar: similar.map(s => ({
        article: s.article,
        score: s.score
      })),
      count: similar.length
    });
  } catch (error) {
    console.error('Get similar error:', error);
    res.status(500).json({ error: 'Không thể lấy bài viết tương tự' });
  }
});

/**
 * @route   POST /api/personalization/refresh
 * @desc    Refresh user preferences from activity
 * @access  Private
 */
router.post('/refresh', authMiddleware, async (req, res) => {
  try {
    const preferences = await UserPreference.updateFromHistory(req.userId);

    res.json({
      message: 'Đã làm mới sở thích từ hoạt động',
      behavior: preferences.behavior,
      topInterests: preferences.getTopInterests(10)
    });
  } catch (error) {
    console.error('Refresh preferences error:', error);
    res.status(500).json({ error: 'Không thể làm mới sở thích' });
  }
});

/**
 * @route   GET /api/personalization/feed
 * @desc    Get personalized feed with pagination
 * @access  Private
 */
router.get('/feed', authMiddleware, async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      excludeRead = 'true',
      model
    } = req.query;

    const recommenderConfig = await getRecommenderConfig(model);
    let selectedStrategy = recommenderConfig.strategy;
    let personalizationDisabled = false;

    // Trước đây "Bật cá nhân hóa" ở Cài đặt chỉ lưu vào DB chứ không nơi nào đọc lại — công tắc
    // tắt hoàn toàn không có tác dụng. Giờ nếu user tắt, ép chiến lược về 'latest' (không đụng
    // lịch sử đọc/embedding riêng của họ) bất kể strategy toàn hệ thống đang cấu hình là gì.
    // KHÔNG dùng 'trending' ở đây — getTrendingRecommendations() chỉ lấy bài trong 3 ngày gần
    // nhất, nguồn dữ liệu có lúc rất thưa trong khoảng đó (crawl gián đoạn) khiến feed gần như
    // trống; 'latest' chỉ sắp xếp theo thời gian đăng, không giới hạn cửa sổ nên luôn đủ bài.
    if (PERSONALIZED_STRATEGIES.has(selectedStrategy)) {
      const userPreference = await UserPreference.findOne({ userId: req.userId })
        .select('settings.enablePersonalization')
        .lean();
      if (userPreference?.settings?.enablePersonalization === false) {
        selectedStrategy = 'latest';
        personalizationDisabled = true;
      }
    }

    const parsedPage = parseInt(page);
    const parsedLimit = parseInt(limit);
    const pageNumber = Number.isFinite(parsedPage) ? Math.max(1, parsedPage) : 1;
    const limitNumber = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(50, parsedLimit)) : 20;
    const skip = (pageNumber - 1) * limitNumber;
    const candidateLimit = Math.max(80, limitNumber * (pageNumber + 3));

    let recommendations = await getFeedRecommendations(req.userId, selectedStrategy, {
      limit: candidateLimit,
      excludeRead: excludeRead === 'true',
    });

    // If the selected strategy cannot produce candidates, keep the feed usable. Nhánh này chỉ còn
    // chạy khi personalization KHÔNG bị tắt (selectedStrategy đã ép về 'latest' ở trên nếu tắt,
    // và 'latest' nằm trong danh sách loại trừ ngay dưới đây nên không lặp lại việc rơi về
    // RecommendationService — vốn vẫn đọc hồ sơ cá nhân, không phù hợp khi user đã chọn tắt).
    if (recommendations.length === 0 && !['latest', 'rule_based'].includes(selectedStrategy)) {
      recommendations = await RecommendationService.getRecommendations(req.userId, {
        limit: candidateLimit,
        excludeRead: excludeRead === 'true',
        minScore: 15
      });
    }

    recommendations = await NewsReRanker.rerank(req.userId, recommendations, {
      limit: candidateLimit,
      includeRead: excludeRead !== 'true',
    });

    // Bài đã GHIM (homepage_pinned, quản lý ở admin_homepage_screen.dart) trước đây chỉ được
    // Article.buildHomepageFeed() đọc — hàm đó CHỈ phục vụ khách chưa đăng nhập, nên user đã
    // đăng nhập (đa số người dùng thật, luôn thấy feed cá nhân hoá này) không bao giờ thấy bài
    // được ghim. Chèn thẳng vào đầu TRANG 1 (không lặp lại ở các trang sau, đây không phải nội
    // dung "cuộn vô tận"), bỏ qua mọi phạt điểm (đọc/vừa xem/đa dạng) vì đây là lựa chọn biên tập
    // chủ động — trùng với cách trang chủ biên tập đã đối xử với bài ghim.
    if (pageNumber === 1) {
      const pinnedArticles = await Article.find(Article.publishableQuery({ homepage_pinned: true }))
        .select(Article.PUBLIC_FIELD_EXCLUSION)
        .sort({ homepage_pin_order: 1 })
        .limit(10)
        .lean();

      if (pinnedArticles.length > 0) {
        const pinnedIds = new Set(pinnedArticles.map((article) => String(article._id)));
        recommendations = [
          ...pinnedArticles.map((article) => ({
            article,
            scores: { final: 1000, adjusted: 1000, model: 'editorial_pin' },
          })),
          ...recommendations.filter((r) => !pinnedIds.has(String(r.article._id))),
        ];
      }
    }

    // Paginate
    const paginatedResults = recommendations.slice(skip, skip + limitNumber);

    const sessionId = req.query.sessionId || buildSessionId();
    const reasonContext = await buildReasonContext(req.userId);
    const articles = paginatedResults.map((r, index) => {
      const reasons = buildRecommendationReasons(r.article, r.scores, reasonContext);

      return {
        ...r.article,
        recommendationScore: r.scores.adjusted,
        recommendationModel: r.scores.model || selectedStrategy,
        recommendationSessionId: sessionId,
        recommendationPosition: skip + index,
        recommendationReasons: reasons,
        recommendationReasonCodes: reasons.map(reason => reason.code)
      };
    });

    logRecommendationEvents(articles.map(article => ({
      userId: req.userId,
      articleId: article._id || article.id,
      eventType: 'impression',
      sessionId,
      position: article.recommendationPosition,
      recommendationScore: article.recommendationScore,
      recommendationModel: article.recommendationModel,
      source: 'feed',
      context: {
        category: article.category,
        articleSource: article.source,
        reasonCodes: article.recommendationReasonCodes || []
      }
    })));

    res.json({
      articles,
      pagination: {
        page: pageNumber,
        limit: limitNumber,
        total: recommendations.length,
        hasMore: skip + limitNumber < recommendations.length
      },
      recommendation: {
        sessionId,
        model: selectedStrategy,
        configuredModel: recommenderConfig.configuredStrategy,
        requestedModel: recommenderConfig.requestedStrategy,
        allowClientOverride: recommenderConfig.allowClientOverride,
        scoringModel: articles[0]?.recommendationModel || selectedStrategy,
        personalizationDisabled,
        reranker: 'news_reranker_v1'
      }
    });
  } catch (error) {
    console.error('Get feed error:', error);
    res.status(500).json({ error: 'Không thể lấy bảng tin' });
  }
});

/**
 * @route   POST /api/personalization/events
 * @desc    Log recommendation interaction events for ML training
 * @access  Private
 */
router.post('/events', authMiddleware, async (req, res) => {
  try {
    const { events } = req.body;
    const rawEvents = Array.isArray(events) ? events : [req.body];

    const allowedTypes = new Set(['impression', 'click', 'read', 'bookmark', 'reaction', 'skip']);
    const docs = rawEvents
      .filter(event => event && event.articleId && allowedTypes.has(event.eventType))
      .map(event => ({
        userId: req.userId,
        articleId: event.articleId,
        eventType: event.eventType,
        sessionId: event.sessionId,
        position: event.position,
        recommendationScore: event.recommendationScore,
        recommendationModel: event.recommendationModel || 'rule_based_hybrid',
        source: event.source || 'unknown',
        context: event.context || {},
        engagement: event.engagement || {},
        occurredAt: event.occurredAt ? new Date(event.occurredAt) : new Date()
      }));

    if (docs.length === 0) {
      return res.status(400).json({
        error: 'Không có event hợp lệ để ghi nhận'
      });
    }

    await RecommendationEvent.insertMany(docs, { ordered: false });

    res.status(201).json({
      message: 'Đã ghi nhận recommendation events',
      inserted: docs.length
    });
  } catch (error) {
    console.error('Log recommendation events error:', error);
    res.status(500).json({ error: 'Không thể ghi nhận recommendation events' });
  }
});

/**
 * @route   DELETE /api/personalization/reset
 * @desc    Reset all personalization data
 * @access  Private
 */
router.delete('/reset', authMiddleware, async (req, res) => {
  try {
    await UserPreference.findOneAndDelete({ userId: req.userId });

    res.json({ message: 'Đã xóa dữ liệu cá nhân hóa' });
  } catch (error) {
    console.error('Reset preferences error:', error);
    res.status(500).json({ error: 'Không thể xóa dữ liệu' });
  }
});

module.exports = router;
