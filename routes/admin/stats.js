// routes/admin/stats.js — Dashboard tổng quan (GET /api/admin/stats). Tách từ routes/admin.js
// (đã là 1 file 4393 dòng/87 route) — mỗi domain giờ có file riêng, mount lại ở routes/admin/index.js.
//
// Mount tại '/' (không phải '/stats') và giữ nguyên path đầy đủ '/stats' trong route bên dưới —
// một vài domain khác (vd. sources.js) có route trải trên nhiều prefix khác nhau (/sources VÀ
// /crawler), nên mount thống nhất mọi domain ở '/' rồi giữ path gốc là cách an toàn nhất, tránh
// rủi ro viết sai khi phải cắt/ghép lại prefix cho từng domain.
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const User = require('../../models/User');
const Feedback = require('../../models/Feedback');
const { staffAccess } = require('../../middleware/roleGates');
const { localDateTimeString, sourceDisplayName } = require('./_lib/format');
const { buildSearchAnalytics } = require('./_lib/searchAnalytics');

// GET /api/admin/stats
router.get('/stats', staffAccess, async (req, res) => {
  try {
    const now = new Date();
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const todayString = localDateTimeString(today);
    const todayFilter = {
      $or: [
        { discovered_at: { $gte: today } },
        { published_at: { $gte: today } },
        { createdAt: { $gte: today } },
        { crawl_timestamp: { $gte: todayString } },
      ],
    };

    const [
      totalArticles,
      todayArticles,
      nlpPending,
      nlpDone,
      totalUsers,
      activeUsers,
      weeklyUsers,
      newFeedback,
      totalFeedback,
      queuePending,
      queueFailed,
      queueProcessing,
      categoryBreakdown,
      sourceBreakdown,
      recentArticles,
      recentFeedback,
      crawlChart,
      searchAnalytics,
    ] = await Promise.all([
      Article.countDocuments(),
      Article.countDocuments(todayFilter),
      Article.countDocuments({ nlp_status: { $in: ['pending', 'processing'] } }),
      Article.countDocuments({ nlp_status: 'done' }),
      User.countDocuments(),
      User.countDocuments({ isActive: true }),
      User.countDocuments({ 'stats.lastActiveAt': { $gte: sevenDaysAgo } }),
      Feedback.countDocuments({ status: 'new' }),
      Feedback.countDocuments(),
      Article.countDocuments({ nlp_status: 'pending' }),
      Article.countDocuments({ nlp_status: 'failed' }),
      Article.countDocuments({ nlp_status: 'processing' }),
      Article.aggregate([{ $group: { _id: '$category', count: { $sum: 1 } } }, { $sort: { count: -1 } }, { $limit: 8 }]),
      Article.aggregate([{ $group: { _id: '$source', count: { $sum: 1 } } }]),
      Article.find().sort({ discovered_at: -1, published_at: -1, createdAt: -1, crawl_timestamp: -1 }).limit(10)
        .select('title source category crawl_timestamp publish_date discovered_at published_at createdAt quality_score crawl_status nlp_status'),
      Feedback.find().sort({ createdAt: -1 }).limit(5)
        .select('userName contactEmail subject message status type createdAt'),
      Article.aggregate([
        {
          $addFields: {
            dashboardDate: {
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
            },
          }
        },
        { $match: { dashboardDate: { $gte: today } } },
        {
          $bucket: {
            groupBy: { $hour: '$dashboardDate' },
            boundaries: [0, 4, 8, 12, 16, 20, 24],
            default: 'other',
            output: { count: { $sum: 1 } }
          }
        }
      ]),
      buildSearchAnalytics(sevenDaysAgo),
    ]);

    const categoryTotal = categoryBreakdown.reduce((sum, item) => sum + item.count, 0) || 1;
    const categoryColors = [0xFF041627, 0xFFB02D21, 0xFF1A2B3C, 0xFF004491, 0xFFFC6451, 0xFF8192A7, 0xFFD2E4FB, 0xFF74777D];
    const categoryList = categoryBreakdown.map((item, index) => ({
      label: item._id || 'Khác',
      count: item.count,
      pct: Math.round((item.count / categoryTotal) * 100),
      color: categoryColors[index % categoryColors.length],
    }));
    const chartMap = new Map(crawlChart.map(item => [String(item._id), item.count]));
    const chartData = ['0', '4', '8', '12', '16', '20'].map(key => chartMap.get(key) || 0);

    res.json({
      todayArticles,
      nlpPending,
      weeklyUsers,
      newFeedback,
      pipeline: {
        crawler: { status: queueFailed > 0 ? 'warn' : 'ok', rate: `${todayArticles} bài hôm nay` },
        queue: { status: queuePending > 0 ? 'busy' : 'ok', delay: `${queuePending} pending` },
        nlp: {
          status: nlpPending > 0 ? 'busy' : 'ok',
          load: `${nlpPending} pending`,
          pending: nlpPending,
        },
        done: { status: 'ok', total: nlpDone },
      },
      crawlChart: chartData,
      recentArticles: recentArticles.map(article => ({
        id: article._id,
        title: article.title,
        source: sourceDisplayName(article.source),
        category: article.category,
        time: article.discovered_at || article.published_at || article.publish_date || article.crawl_timestamp || article.createdAt,
        status: article.nlp_status || article.crawl_status || 'unknown',
        quality_score: article.quality_score,
      })),
      recentFeedback: recentFeedback.map(item => ({
        id: item._id,
        user: item.userName || item.contactEmail || 'Ẩn danh',
        time: item.createdAt,
        message: item.subject || item.message,
        status: item.status,
        type: item.type,
      })),
      articles: { total: totalArticles, recentArticles },
      users: { total: totalUsers, active: activeUsers },
      feedback: { new: newFeedback, total: totalFeedback },
      crawlQueue: { pending: queuePending, processing: queueProcessing, failed: queueFailed },
      categoryBreakdown: Object.fromEntries(categoryBreakdown.map(c => [c._id || 'Khác', c.count])),
      categoryList,
      sourceBreakdown: Object.fromEntries(sourceBreakdown.map(s => [s._id || 'unknown', s.count])),
      searchAnalytics,
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy thống kê', message: err.message });
  }
});

module.exports = router;
