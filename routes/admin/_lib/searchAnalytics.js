// routes/admin/_lib/searchAnalytics.js — dùng chung bởi domain stats (GET /stats) và reports
// (GET /reports/experiments) — tránh copy 160 dòng aggregation này 2 lần khi tách domain.
const RecommendationEvent = require('../../../models/RecommendationEvent');
const { sourceDisplayName } = require('./format');

async function buildSearchAnalytics(since) {
  const baseMatch = {
    source: 'search',
    occurredAt: { $gte: since },
    'context.query': { $type: 'string', $ne: '' },
  };

  const [sessionRows, clickRows, clickedArticles, noClickRows] = await Promise.all([
    RecommendationEvent.aggregate([
      { $match: baseMatch },
      {
        $group: {
          _id: { sessionId: '$sessionId', query: '$context.query' },
          query: { $first: '$context.query' },
          firstAt: { $min: '$occurredAt' },
          impressions: { $sum: { $cond: [{ $eq: ['$eventType', 'impression'] }, 1, 0] } },
          clicks: { $sum: { $cond: [{ $eq: ['$eventType', 'click'] }, 1, 0] } },
        }
      },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                searches: { $sum: 1 },
                sessionsWithClick: { $sum: { $cond: [{ $gt: ['$clicks', 0] }, 1, 0] } },
                impressions: { $sum: '$impressions' },
                clicks: { $sum: '$clicks' },
              }
            }
          ],
          topQueries: [
            {
              $group: {
                _id: '$query',
                searches: { $sum: 1 },
                clicks: { $sum: '$clicks' },
                lastAt: { $max: '$firstAt' },
              }
            },
            { $sort: { searches: -1, clicks: -1, lastAt: -1 } },
            { $limit: 8 },
          ],
        }
      }
    ]),
    RecommendationEvent.aggregate([
      { $match: { ...baseMatch, eventType: 'click' } },
      {
        $group: {
          _id: '$context.query',
          clicks: { $sum: 1 },
          avgPosition: { $avg: '$position' },
          lastAt: { $max: '$occurredAt' },
        }
      },
      { $sort: { clicks: -1, lastAt: -1 } },
      { $limit: 8 },
    ]),
    RecommendationEvent.aggregate([
      { $match: { ...baseMatch, eventType: 'click' } },
      {
        $group: {
          _id: '$articleId',
          clicks: { $sum: 1 },
          querySamples: { $addToSet: '$context.query' },
          avgPosition: { $avg: '$position' },
          lastAt: { $max: '$occurredAt' },
        }
      },
      { $sort: { clicks: -1, lastAt: -1 } },
      { $limit: 8 },
      {
        $lookup: {
          from: 'news_articles',
          localField: '_id',
          foreignField: '_id',
          as: 'article',
        }
      },
      { $unwind: { path: '$article', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          articleId: '$_id',
          title: '$article.title',
          source: '$article.source',
          category: '$article.category',
          clicks: 1,
          avgPosition: 1,
          querySamples: { $slice: ['$querySamples', 3] },
        }
      }
    ]),
    RecommendationEvent.aggregate([
      { $match: baseMatch },
      {
        $group: {
          _id: { sessionId: '$sessionId', query: '$context.query' },
          query: { $first: '$context.query' },
          firstAt: { $min: '$occurredAt' },
          clicks: { $sum: { $cond: [{ $eq: ['$eventType', 'click'] }, 1, 0] } },
        }
      },
      { $match: { clicks: 0 } },
      {
        $group: {
          _id: '$query',
          searches: { $sum: 1 },
          lastAt: { $max: '$firstAt' },
        }
      },
      { $sort: { searches: -1, lastAt: -1 } },
      { $limit: 8 },
    ]),
  ]);

  const facet = sessionRows[0] || {};
  const totals = facet.totals?.[0] || {};
  const searches = totals.searches || 0;
  const sessionsWithClick = totals.sessionsWithClick || 0;
  const clicks = totals.clicks || 0;
  const impressions = totals.impressions || 0;

  return {
    periodDays: Math.round((Date.now() - since.getTime()) / (24 * 60 * 60 * 1000)),
    searches,
    impressions,
    clicks,
    sessionsWithClick,
    ctr: searches > 0 ? Math.round((sessionsWithClick / searches) * 1000) / 10 : 0,
    clickPerSearch: searches > 0 ? Math.round((clicks / searches) * 100) / 100 : 0,
    topQueries: (facet.topQueries || []).map(item => ({
      query: item._id,
      searches: item.searches,
      clicks: item.clicks,
      ctr: item.searches > 0 ? Math.round((item.clicks / item.searches) * 1000) / 10 : 0,
      lastAt: item.lastAt,
    })),
    clickedQueries: clickRows.map(item => ({
      query: item._id,
      clicks: item.clicks,
      avgPosition: Math.round((item.avgPosition || 0) * 10) / 10,
      lastAt: item.lastAt,
    })),
    noClickQueries: noClickRows.map(item => ({
      query: item._id,
      searches: item.searches,
      lastAt: item.lastAt,
    })),
    clickedArticles: clickedArticles.map(item => ({
      articleId: item.articleId,
      title: item.title || 'Bài viết không còn tồn tại',
      source: sourceDisplayName(item.source || ''),
      category: item.category || 'Khác',
      clicks: item.clicks,
      avgPosition: Math.round((item.avgPosition || 0) * 10) / 10,
      querySamples: item.querySamples || [],
    })),
  };
}

module.exports = { buildSearchAnalytics };
