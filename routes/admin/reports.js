// routes/admin/reports.js — Báo cáo/phân tích (/reports/*), toàn bộ đọc dữ liệu, không mutate
// (trừ chạy đánh giá semantic search). Tách từ routes/admin.js. Fix đi kèm: 'reports.semantic_
// search.evaluate' trước đây KHÔNG có trong enum AuditLog nên bị nuốt lỗi im lặng — đã bổ sung ở
// Giai đoạn 1 §A3.
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const User = require('../../models/User');
const CrawlQueue = require('../../models/CrawlQueue');
const CrawlerRun = require('../../models/CrawlerRun');
const RecommendationEvent = require('../../models/RecommendationEvent');
const SemanticSearchEvaluation = require('../../models/SemanticSearchEvaluation');
const CrawlerSourceTestRun = require('../../models/CrawlerSourceTestRun');
const semanticSearchEvaluation = require('../../services/semanticSearchEvaluationService');
const { staffAccess, chiefEditorAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const {
  normalizeDays, articleDateFilter, distributionMap, pct, periodDays,
  SOURCE_DISPLAY, sourceDisplayName,
} = require('./_lib/format');
const { buildSearchAnalytics } = require('./_lib/searchAnalytics');
const { getSettings } = require('./_lib/settings');

// GET /api/admin/reports/experiments?days=7
router.get('/reports/experiments', staffAccess, async (req, res) => {
  try {
    const days = normalizeDays(req.query.days, 7);
    const since = new Date(Date.now() - days * 86400000);
    const recentFilter = articleDateFilter(since);
    const hasImageExpr = {
      $or: [
        { $gt: [{ $strLenCP: { $ifNull: ['$image_url', ''] } }, 0] },
        { $gt: [{ $strLenCP: { $ifNull: ['$imageUrl', ''] } }, 0] },
      ],
    };
    const contentLengthExpr = { $strLenCP: { $ifNull: ['$content', ''] } };

    const [
      totalArticles,
      recentArticles,
      qualityRows,
      sourceRows,
      categoryRows,
      dailyRows,
      crawlStatusRows,
      nlpStatusRows,
      summaryStatusRows,
      queueRows,
      runRows,
      runStatusRows,
      searchAnalytics,
      recommendationRows,
      latestSemanticEvaluation,
      latestCrawlerSourceTest,
    ] = await Promise.all([
      Article.countDocuments(),
      Article.countDocuments(recentFilter),
      Article.aggregate([
        { $match: recentFilter },
        {
          $group: {
            _id: null,
            avgQuality: { $avg: '$quality_score' },
            withImage: { $sum: { $cond: [hasImageExpr, 1, 0] } },
            contentOver200: { $sum: { $cond: [{ $gte: [contentLengthExpr, 200] }, 1, 0] } },
            contentOver500: { $sum: { $cond: [{ $gte: [contentLengthExpr, 500] }, 1, 0] } },
          }
        },
      ]),
      Article.aggregate([
        { $match: recentFilter },
        {
          $group: {
            _id: '$source',
            count: { $sum: 1 },
            avgQuality: { $avg: '$quality_score' },
            withImage: { $sum: { $cond: [hasImageExpr, 1, 0] } },
            contentOver200: { $sum: { $cond: [{ $gte: [contentLengthExpr, 200] }, 1, 0] } },
          }
        },
        { $sort: { count: -1 } },
        { $limit: 8 },
      ]),
      Article.aggregate([
        { $match: recentFilter },
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 8 },
      ]),
      Article.aggregate([
        {
          $addFields: {
            experimentDate: {
              $ifNull: [
                '$discovered_at',
                {
                  $ifNull: [
                    '$published_at',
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
            }
          }
        },
        { $match: { experimentDate: { $gte: since } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$experimentDate' } }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Article.aggregate([
        { $match: recentFilter },
        { $group: { _id: '$crawl_status', count: { $sum: 1 } } },
      ]),
      Article.aggregate([
        { $match: recentFilter },
        { $group: { _id: '$nlp_status', count: { $sum: 1 } } },
      ]),
      Article.aggregate([
        { $match: recentFilter },
        { $group: { _id: '$summary_status', count: { $sum: 1 } } },
      ]),
      CrawlQueue.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      CrawlerRun.find({ startedAt: { $gte: since } })
        .sort({ startedAt: -1 })
        .limit(8)
        .select('type triggerType status mode sourceName sourceKey startedAt endedAt durationMs stats errorMessage')
        .lean(),
      CrawlerRun.aggregate([
        { $match: { startedAt: { $gte: since } } },
        {
          $group: {
            _id: { type: '$type', status: '$status' },
            count: { $sum: 1 },
            avgDurationMs: { $avg: '$durationMs' },
            saved: { $sum: '$stats.saved' },
            processed: { $sum: '$stats.totalProcessed' },
            nlpProcessed: { $sum: '$stats.nlpProcessed' },
            summaries: { $sum: '$stats.summariesGenerated' },
          }
        },
      ]),
      buildSearchAnalytics(since),
      RecommendationEvent.aggregate([
        { $match: { occurredAt: { $gte: since } } },
        {
          $group: {
            _id: { model: '$recommendationModel', eventType: '$eventType' },
            count: { $sum: 1 },
            avgScore: { $avg: '$recommendationScore' },
          }
        },
        { $sort: { count: -1 } },
        { $limit: 12 },
      ]),
      SemanticSearchEvaluation.findOne()
        .sort({ createdAt: -1 })
        .select('_id name queryCount topK status queries createdAt updatedAt')
        .lean(),
      CrawlerSourceTestRun.findOne()
        .sort({ createdAt: -1 })
        .select('_id name sourceCount sampleSize status sources createdAt updatedAt')
        .lean(),
    ]);

    const quality = qualityRows[0] || {};
    const crawlStatus = distributionMap(crawlStatusRows);
    const nlpStatus = distributionMap(nlpStatusRows);
    const queueStatus = distributionMap(queueRows);
    const runStatus = runStatusRows.reduce((acc, row) => {
      const type = row._id?.type || 'unknown';
      const status = row._id?.status || 'unknown';
      acc[type] = acc[type] || {};
      acc[type][status] = {
        count: row.count,
        avgDurationSeconds: Math.round((row.avgDurationMs || 0) / 100) / 10,
        saved: row.saved || 0,
        processed: row.processed || 0,
        nlpProcessed: row.nlpProcessed || 0,
        summaries: row.summaries || 0,
      };
      return acc;
    }, {});

    const nlpDone = (nlpStatus.done || 0) + (nlpStatus.success || 0);
    const nlpFailed = nlpStatus.failed || 0;
    const nlpPending = (nlpStatus.pending || 0) + (nlpStatus.processing || 0);
    const failedQueue = (queueStatus.failed || 0) + (queueStatus.partial || 0);
    const crawlSuccess = (crawlStatus.success || 0) + (crawlStatus.done || 0);

    res.json({
      period: {
        days,
        since,
        until: new Date(),
      },
      crawl: {
        totalArticles,
        recentArticles,
        avgQuality: Math.round((quality.avgQuality || 0) * 10) / 10,
        imageCoverage: pct(quality.withImage || 0, recentArticles),
        contentCompleteness: pct(quality.contentOver200 || 0, recentArticles),
        longContentRate: pct(quality.contentOver500 || 0, recentArticles),
        successRate: pct(crawlSuccess, recentArticles),
        status: crawlStatus,
        queue: queueStatus,
        queueHealth: {
          pending: queueStatus.pending || 0,
          processing: queueStatus.processing || 0,
          failed: failedQueue,
        },
        daily: dailyRows.map(row => ({ date: row._id, count: row.count })),
        bySource: sourceRows.map(row => ({
          source: SOURCE_DISPLAY[row._id] || sourceDisplayName(row._id),
          sourceKey: row._id || 'unknown',
          count: row.count,
          avgQuality: Math.round((row.avgQuality || 0) * 10) / 10,
          imageCoverage: pct(row.withImage || 0, row.count),
          contentCompleteness: pct(row.contentOver200 || 0, row.count),
        })),
        byCategory: categoryRows.map(row => ({ category: row._id || 'Khác', count: row.count })),
        latestSourceTest: latestCrawlerSourceTest ? {
          id: latestCrawlerSourceTest._id,
          name: latestCrawlerSourceTest.name,
          sourceCount: latestCrawlerSourceTest.sourceCount,
          sampleSize: latestCrawlerSourceTest.sampleSize,
          status: latestCrawlerSourceTest.status,
          createdAt: latestCrawlerSourceTest.createdAt,
          sources: (latestCrawlerSourceTest.sources || []).map(item => ({
            sourceKey: item.sourceKey,
            name: item.name,
            status: item.status,
            rssAlive: item.rssAlive,
            urlCount: item.urlCount,
            scrapeSuccess: item.scrapeSuccess,
            sampleSize: item.sampleSize,
            titleSuccess: item.titleSuccess,
            contentSuccess: item.contentSuccess,
            imageSuccess: item.imageSuccess,
            errorRate: item.errorRate,
            error: item.error || '',
          })),
        } : null,
      },
      nlp: {
        status: nlpStatus,
        summaryStatus: distributionMap(summaryStatusRows),
        done: nlpDone,
        pending: nlpPending,
        failed: nlpFailed,
        completionRate: pct(nlpDone, recentArticles),
        failureRate: pct(nlpFailed, recentArticles),
      },
      runs: {
        status: runStatus,
        recent: runRows.map(run => ({
          id: run._id,
          type: run.type,
          triggerType: run.triggerType,
          status: run.status,
          mode: run.mode,
          sourceName: run.sourceName || sourceDisplayName(run.sourceKey),
          startedAt: run.startedAt,
          endedAt: run.endedAt,
          durationSeconds: Math.round((run.durationMs || 0) / 100) / 10,
          saved: run.stats?.saved || 0,
          processed: run.stats?.totalProcessed || run.stats?.nlpProcessed || 0,
          summaries: run.stats?.summariesGenerated || 0,
          errorMessage: run.errorMessage || '',
        })),
      },
      search: {
        ...searchAnalytics,
        queryCoverage: pct(searchAnalytics.searches - (searchAnalytics.noClickQueries?.length || 0), searchAnalytics.searches),
        latestEvaluation: latestSemanticEvaluation ? {
          id: latestSemanticEvaluation._id,
          name: latestSemanticEvaluation.name,
          queryCount: latestSemanticEvaluation.queryCount,
          topK: latestSemanticEvaluation.topK,
          status: latestSemanticEvaluation.status,
          createdAt: latestSemanticEvaluation.createdAt,
          queries: (latestSemanticEvaluation.queries || []).map(item => ({
            query: item.query,
            ranking: item.ranking,
            resultCount: item.results?.length || 0,
            topTitle: item.results?.[0]?.title || '',
            semanticError: item.semanticError || '',
          })),
        } : null,
      },
      recommendation: {
        events: recommendationRows.map(row => ({
          model: row._id?.model || 'unknown',
          eventType: row._id?.eventType || 'unknown',
          count: row.count,
          avgScore: Math.round((row.avgScore || 0) * 1000) / 1000,
        })),
      },
      generatedAt: new Date(),
    });
  } catch (err) {
    console.error('Reports experiments error:', err);
    res.status(500).json({ error: 'Lỗi lấy thống kê thực nghiệm', message: err.message });
  }
});

// GET /api/admin/reports/semantic-search-evaluations
router.get('/reports/semantic-search-evaluations', staffAccess, async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(20, parseInt(req.query.limit, 10) || 10));
    const evaluations = await SemanticSearchEvaluation.find()
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();
    res.json({
      defaultQueries: semanticSearchEvaluation.DEFAULT_QUERIES,
      evaluations,
    });
  } catch (err) {
    console.error('Semantic search evaluations list error:', err);
    res.status(500).json({ error: 'Lỗi lấy lịch sử đánh giá semantic search', message: err.message });
  }
});

// GET /api/admin/reports/semantic-search-evaluations/latest
router.get('/reports/semantic-search-evaluations/latest', staffAccess, async (req, res) => {
  try {
    const evaluation = await SemanticSearchEvaluation.findOne()
      .sort({ createdAt: -1 })
      .lean();
    res.json({
      defaultQueries: semanticSearchEvaluation.DEFAULT_QUERIES,
      evaluation,
    });
  } catch (err) {
    console.error('Semantic search evaluation latest error:', err);
    res.status(500).json({ error: 'Lỗi lấy đánh giá semantic search mới nhất', message: err.message });
  }
});

// POST /api/admin/reports/semantic-search-evaluations/run
router.post('/reports/semantic-search-evaluations/run', staffAccess, async (req, res) => {
  try {
    const queries = Array.isArray(req.body?.queries) && req.body.queries.length > 0
      ? req.body.queries
      : semanticSearchEvaluation.DEFAULT_QUERIES;
    const topK = Math.max(1, Math.min(20, parseInt(req.body?.topK, 10) || 10));
    const name = String(req.body?.name || 'semantic-search-evaluation').trim();
    const notes = String(req.body?.notes || '').trim();
    const modelKey = semanticSearchEvaluation.VECTOR_SEARCH_TARGETS[req.body?.model]
      ? req.body.model
      : semanticSearchEvaluation.DEFAULT_MODEL_KEY;
    const result = await semanticSearchEvaluation.runEvaluation({ queries, topK, modelKey });
    const evaluation = await SemanticSearchEvaluation.create({
      name,
      notes,
      ...result,
      createdBy: {
        userId: req.user?._id?.toString?.() || req.user?._id || '',
        email: req.user?.email || '',
      },
    });

    await log(req, 'reports.semantic_search.evaluate', 'SemanticSearchEvaluation', evaluation._id, {
      queryCount: evaluation.queryCount,
      topK: evaluation.topK,
      status: evaluation.status,
      modelKey: evaluation.modelKey,
    });

    res.status(201).json({
      message: 'Đã chạy bộ đánh giá semantic search',
      evaluation,
    });
  } catch (err) {
    console.error('Semantic search evaluation run error:', err);
    res.status(500).json({ error: 'Lỗi chạy đánh giá semantic search', message: err.message });
  }
});

// POST /api/admin/reports/semantic-search-evaluations/compare — chạy cùng 1 bộ query qua nhiều
// model embedding song song (mặc định tất cả model đã đăng ký: bkai + aiteamvn), trả kết quả
// gộp theo từng query để so sánh trực tiếp — KHÔNG lưu vào SemanticSearchEvaluation (đây là công
// cụ so sánh nhanh, không phải 1 lần đánh giá chính thức cần gán nhãn thủ công).
router.post('/reports/semantic-search-evaluations/compare', staffAccess, async (req, res) => {
  try {
    const queries = Array.isArray(req.body?.queries) && req.body.queries.length > 0
      ? req.body.queries
      : semanticSearchEvaluation.DEFAULT_QUERIES;
    const topK = Math.max(1, Math.min(20, parseInt(req.body?.topK, 10) || 10));
    const modelKeys = Array.isArray(req.body?.models) && req.body.models.length > 0
      ? req.body.models
      : undefined;
    const result = await semanticSearchEvaluation.runComparison({ queries, topK, modelKeys });
    res.json({
      message: 'Đã so sánh các model semantic search',
      ...result,
    });
  } catch (err) {
    console.error('Semantic search comparison error:', err);
    res.status(500).json({ error: 'Lỗi so sánh model semantic search', message: err.message });
  }
});

// GET /api/admin/reports/content?period=week|month|quarter|year
router.get('/reports/content', staffAccess, async (req, res) => {
  try {
    const { period = 'week' } = req.query;
    const days = periodDays(period);
    const since = new Date(Date.now() - days * 86400000);
    const prevSince = new Date(since.getTime() - days * 86400000);
    const currentFilter = { $or: [{ discovered_at: { $gte: since } }, { published_at: { $gte: since } }] };
    const previousFilter = {
      $or: [
        { discovered_at: { $gte: prevSince, $lt: since } },
        { published_at: { $gte: prevSince, $lt: since } },
      ],
    };

    const [
      total, periodCount,
      bySourceCurr, bySourcePrev,
      byCatRaw, dailyRaw,
      avgQArr, nlpArr, topRaw,
    ] = await Promise.all([
      Article.countDocuments(),
      Article.countDocuments(currentFilter),
      Article.aggregate([
        { $match: currentFilter },
        { $group: { _id: '$source', count: { $sum: 1 } } },
        { $sort: { count: -1 } }, { $limit: 10 },
      ]),
      Article.aggregate([
        { $match: previousFilter },
        { $group: { _id: '$source', count: { $sum: 1 } } },
      ]),
      Article.aggregate([
        { $match: currentFilter },
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $sort: { count: -1 } }, { $limit: 8 },
      ]),
      Article.aggregate([
        { $addFields: { reportDate: { $ifNull: ['$discovered_at', '$published_at'] } } },
        { $match: { reportDate: { $gte: since } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$reportDate' } }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Article.aggregate([{ $group: { _id: null, avg: { $avg: '$quality_score' } } }]),
      Article.aggregate([
        { $match: currentFilter },
        { $group: { _id: '$nlp_status', count: { $sum: 1 } } },
      ]),
      Article.find(currentFilter)
        .sort({ view_count: -1 }).limit(10)
        .select('title source view_count quality_score crawl_timestamp discovered_at published_at').lean(),
    ]);

    const prevMap = Object.fromEntries(bySourcePrev.map(s => [s._id, s.count]));
    const bySource = bySourceCurr.map(s => ({
      source: SOURCE_DISPLAY[s._id] || s._id || 'Khác',
      count: s.count,
      prev: prevMap[s._id] || 0,
    }));

    const catTotal = byCatRaw.reduce((sum, c) => sum + c.count, 0);
    const byCategory = byCatRaw.map(c => ({
      category: c._id || 'Khác',
      count: c.count,
      pct: catTotal > 0 ? +(c.count / catTotal).toFixed(4) : 0,
    }));

    const nlpTotal = nlpArr.reduce((sum, n) => sum + n.count, 0);
    const nlpSuccessCount = (nlpArr.find(n => n._id === 'done')?.count || 0) +
      (nlpArr.find(n => n._id === 'success')?.count || 0);
    const nlpSuccessRate = nlpTotal > 0 ? +(nlpSuccessCount / nlpTotal * 100).toFixed(1) : 0;

    const prevCount = await Article.countDocuments(previousFilter);
    const growth = prevCount > 0 ? Math.round(((periodCount - prevCount) / prevCount) * 100) : 0;

    const pad = x => String(x).padStart(2, '0');
    const topArticles = topRaw.map((a, i) => {
      const d = new Date(a.discovered_at || a.published_at || a.crawl_timestamp || Date.now());
      return {
        rank: i + 1,
        title: a.title || '',
        source: SOURCE_DISPLAY[a.source] || a.source || '',
        views: a.view_count || 0,
        quality: Math.round(Number(a.quality_score) || 0),
        date: `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`,
      };
    });

    res.json({
      totalArticles: total,
      activeSources: bySource.length,
      nlpSuccessRate,
      periodCount,
      growth,
      avgQuality: +(avgQArr[0]?.avg || 0).toFixed(1),
      daily: dailyRaw.map(d => ({ date: d._id, count: d.count })),
      bySource,
      byCategory,
      topArticles,
    });
  } catch (err) {
    console.error('Reports content error:', err);
    res.status(500).json({ error: 'Lỗi lấy báo cáo nội dung' });
  }
});

// GET /api/admin/reports/editors?period=week|month|quarter|year — KPI khối lượng công việc biên
// tập viên. chiefEditorAccess (TKTS trở lên) — xem toàn hệ thống, không lọc phạm vi.
router.get('/reports/editors', chiefEditorAccess, async (req, res) => {
  try {
    const { period = 'week' } = req.query;
    const days = periodDays(period);
    const since = new Date(Date.now() - days * 86400000);

    const matchStage = { moderated_by: { $ne: null }, moderated_at: { $gte: since } };

    const rows = await Article.aggregate([
      { $match: matchStage },
      {
        $addFields: {
          queuedAt: {
            $ifNull: [
              '$discovered_at',
              {
                $dateFromString: {
                  dateString: '$crawl_timestamp',
                  format: '%Y-%m-%d %H:%M:%S',
                  onError: null,
                  onNull: null,
                },
              },
            ],
          },
        },
      },
      {
        $addFields: {
          processingMinutes: {
            $cond: [
              { $and: [{ $ne: ['$queuedAt', null] }, { $ne: ['$moderated_at', null] }] },
              { $divide: [{ $subtract: ['$moderated_at', '$queuedAt'] }, 60000] },
              null,
            ],
          },
        },
      },
      {
        $group: {
          _id: '$moderated_by',
          approved: { $sum: { $cond: [{ $eq: ['$moderation_status', 'approved'] }, 1, 0] } },
          rejected: { $sum: { $cond: [{ $eq: ['$moderation_status', 'rejected'] }, 1, 0] } },
          unpublished: { $sum: { $cond: [{ $eq: ['$moderation_status', 'unpublished'] }, 1, 0] } },
          scheduled: { $sum: { $cond: [{ $eq: ['$moderation_status', 'scheduled'] }, 1, 0] } },
          total: { $sum: 1 },
          avgProcessingMinutes: { $avg: '$processingMinutes' },
        },
      },
      { $sort: { total: -1 } },
      { $limit: 50 },
    ]);

    const userIds = rows.map((r) => r._id).filter(Boolean);
    const users = userIds.length
      ? await User.find({ _id: { $in: userIds } }).select('name email role').lean()
      : [];
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    const editors = rows.map((r) => {
      const user = userMap.get(String(r._id));
      return {
        userId: String(r._id),
        name: user?.name || 'Người dùng đã xóa',
        email: user?.email || '',
        role: user?.role || 'unknown',
        approved: r.approved,
        rejected: r.rejected,
        unpublished: r.unpublished,
        scheduled: r.scheduled,
        total: r.total,
        avgProcessingMinutes: r.avgProcessingMinutes != null
          ? Math.round(r.avgProcessingMinutes * 10) / 10
          : null,
      };
    });

    res.json({
      period,
      since,
      editors,
      totalDecisions: editors.reduce((sum, e) => sum + e.total, 0),
    });
  } catch (err) {
    console.error('Reports editors error:', err);
    res.status(500).json({ error: 'Lỗi lấy báo cáo hiệu suất biên tập viên', message: err.message });
  }
});

// GET /api/admin/reports/royalty?period=week|month|quarter|year
// Chỉ tính toán/báo cáo nội bộ — không chuyển tiền thật. Chỉ tính bài BTV tự soạn đã xuất bản
// (is_manual=true, moderation_status=approved) — bài crawl từ nguồn khác không tính nhuận bút.
router.get('/reports/royalty', chiefEditorAccess, async (req, res) => {
  try {
    const { period = 'month' } = req.query;
    const days = periodDays(period);
    const since = new Date(Date.now() - days * 86400000);
    const settings = await getSettings();
    const ratePerArticle = Number(settings.royalty?.ratePerArticle ?? 50000);
    const ratePerThousandViews = Number(settings.royalty?.ratePerThousandViews ?? 5000);

    const rows = await Article.aggregate([
      {
        $match: {
          is_manual: true,
          moderation_status: 'approved',
          created_by: { $ne: null },
          moderated_at: { $gte: since },
        },
      },
      {
        $group: {
          _id: '$created_by',
          articleCount: { $sum: 1 },
          totalViews: { $sum: { $ifNull: ['$view_count', 0] } },
        },
      },
      { $sort: { articleCount: -1 } },
      { $limit: 100 },
    ]);

    const userIds = rows.map((r) => r._id).filter(Boolean);
    const users = userIds.length
      ? await User.find({ _id: { $in: userIds } }).select('name email role').lean()
      : [];
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    const writers = rows.map((r) => {
      const user = userMap.get(String(r._id));
      const amount = Math.round(
        r.articleCount * ratePerArticle + (r.totalViews / 1000) * ratePerThousandViews
      );
      return {
        userId: String(r._id),
        name: user?.name || 'Người dùng đã xóa',
        email: user?.email || '',
        role: user?.role || 'unknown',
        articleCount: r.articleCount,
        totalViews: r.totalViews,
        amount,
      };
    });

    res.json({
      period,
      since,
      ratePerArticle,
      ratePerThousandViews,
      writers,
      totalAmount: writers.reduce((sum, w) => sum + w.amount, 0),
    });
  } catch (err) {
    console.error('Reports royalty error:', err);
    res.status(500).json({ error: 'Lỗi lấy báo cáo nhuận bút', message: err.message });
  }
});

// GET /api/admin/reports/users?period=week|month|quarter|year
router.get('/reports/users', staffAccess, async (req, res) => {
  try {
    const { period = 'week' } = req.query;
    const days = periodDays(period);
    const since = new Date(Date.now() - days * 86400000);
    const prevSince = new Date(since.getTime() - days * 86400000);

    const [total, newUsers, activeUsers, byRole, dailyRaw] = await Promise.all([
      User.countDocuments(),
      User.countDocuments({ createdAt: { $gte: since } }),
      User.countDocuments({ 'stats.lastActiveAt': { $gte: since } }),
      User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      User.aggregate([
        { $match: { createdAt: { $gte: since } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
    ]);

    const prevNew = await User.countDocuments({ createdAt: { $gte: prevSince, $lt: since } });
    const growth = prevNew > 0 ? Math.round(((newUsers - prevNew) / prevNew) * 100) : 0;

    const roleTotal = byRole.reduce((s, r) => s + r.count, 0);
    const byRoleFmt = byRole.map(r => ({
      role: r._id || 'user',
      count: r.count,
      pct: roleTotal > 0 ? +(r.count / roleTotal).toFixed(4) : 0,
    }));

    res.json({
      totalUsers: total,
      newUsers,
      activeUsers,
      growth,
      daily: dailyRaw.map(d => ({ date: d._id, count: d.count })),
      byRole: byRoleFmt,
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy báo cáo người dùng' });
  }
});

module.exports = router;
