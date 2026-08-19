// routes/stats.js
const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const Article = require('../models/Article');
const CrawlQueue = require('../models/CrawlQueue');
const RecommendationEvent = require('../models/RecommendationEvent');

router.get('/', async (req, res) => {
  try {
    const stats = await Article.getStats();
    res.json(stats);
  } catch (error) {
    console.error('Error fetching stats:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy thống kê',
      message: error.message
    });
  }
});

router.get('/crawler', async (req, res) => {
  try {
    const [
      queueByStatus,
      queueBySource,
      articleByCrawlStatus,
      qualityStats,
      recentFailures,
      pendingCount
    ] = await Promise.all([
      CrawlQueue.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } },
        { $sort: { count: -1 } }
      ]),
      CrawlQueue.aggregate([
        { $group: { _id: { source: '$source', status: '$status' }, count: { $sum: 1 } } },
        { $sort: { '_id.source': 1, count: -1 } }
      ]),
      Article.aggregate([
        { $group: { _id: '$crawl_status', count: { $sum: 1 } } },
        { $sort: { count: -1 } }
      ]),
      Article.aggregate([
        {
          $group: {
            _id: null,
            avgQuality: { $avg: '$quality_score' },
            minQuality: { $min: '$quality_score' },
            maxQuality: { $max: '$quality_score' }
          }
        }
      ]),
      CrawlQueue.find({ status: 'failed' })
        .sort({ last_attempt_at: -1, updatedAt: -1 })
        .limit(10)
        .lean(),
      CrawlQueue.countDocuments({ status: 'pending' })
    ]);

    const byQueueStatus = {};
    queueByStatus.forEach(item => {
      byQueueStatus[item._id || 'unknown'] = item.count;
    });

    const bySource = {};
    queueBySource.forEach(item => {
      const source = item._id.source || 'unknown';
      const status = item._id.status || 'unknown';
      bySource[source] = bySource[source] || {};
      bySource[source][status] = item.count;
    });

    const byArticleCrawlStatus = {};
    articleByCrawlStatus.forEach(item => {
      byArticleCrawlStatus[item._id || 'unknown'] = item.count;
    });

    res.json({
      queue: {
        pending: pendingCount,
        byStatus: byQueueStatus,
        bySource
      },
      articles: {
        byCrawlStatus: byArticleCrawlStatus,
        quality: qualityStats[0] || {
          avgQuality: 0,
          minQuality: 0,
          maxQuality: 0
        }
      },
      recentFailures
    });
  } catch (error) {
    console.error('Error fetching crawler stats:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy thống kê crawler',
      message: error.message
    });
  }
});

router.get('/recommendation', async (req, res) => {
  try {
    const twoTowerModelPath = process.env.TWO_TOWER_MODEL_PATH ||
      path.join(process.cwd(), 'models/recommender-two-tower/model.pt');
    const evaluationPath = path.join(process.cwd(), 'models/recommender-evaluation.json');

    const [
      totalEvents,
      eventsByType,
      eventsByModel,
      articlesWithEmbedding,
      totalArticles,
      recentEvents,
      userCount
    ] = await Promise.all([
      RecommendationEvent.countDocuments(),
      RecommendationEvent.aggregate([
        { $group: { _id: '$eventType', count: { $sum: 1 } } },
        { $sort: { count: -1 } }
      ]),
      RecommendationEvent.aggregate([
        { $group: { _id: '$recommendationModel', count: { $sum: 1 } } },
        { $sort: { count: -1 } }
      ]),
      Article.countDocuments({ embedding: { $exists: true, $ne: [] } }),
      Article.countDocuments(),
      RecommendationEvent.find()
        .sort({ occurredAt: -1, createdAt: -1 })
        .limit(10)
        .lean(),
      RecommendationEvent.distinct('userId').then(users => users.length)
    ]);

    const byType = {};
    eventsByType.forEach(item => {
      byType[item._id || 'unknown'] = item.count;
    });

    const byModel = {};
    eventsByModel.forEach(item => {
      byModel[item._id || 'unknown'] = item.count;
    });

    let latestEvaluation = null;
    if (fs.existsSync(evaluationPath)) {
      try {
        latestEvaluation = JSON.parse(fs.readFileSync(evaluationPath, 'utf8'));
      } catch (error) {
        latestEvaluation = { error: 'Cannot parse recommender evaluation file' };
      }
    }

    res.json({
      events: {
        total: totalEvents,
        users: userCount,
        byType,
        byModel,
        recent: recentEvents
      },
      embeddings: {
        articlesWithEmbedding,
        totalArticles,
        coverage: totalArticles ? articlesWithEmbedding / totalArticles : 0
      },
      models: {
        twoTowerReady: fs.existsSync(twoTowerModelPath),
        twoTowerModelPath,
        latestEvaluation
      }
    });
  } catch (error) {
    console.error('Error fetching recommendation stats:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy thống kê recommendation',
      message: error.message
    });
  }
});

module.exports = router;
