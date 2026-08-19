// routes/events.js

const express = require('express');
const router = express.Router();
const EventCluster = require('../models/EventCluster');
const Article = require('../models/Article');
const { optionalAuth } = require('../middleware/auth');

router.get('/', async (req, res) => {
  try {
    const { page = 1, limit = 20, category } = req.query;
    const pageNumber = Math.max(1, parseInt(page));
    const pageSize = Math.min(50, Math.max(1, parseInt(limit)));
    const query = {};

    if (category && category !== 'Tất cả') {
      query.category = category;
    }

    const [events, total] = await Promise.all([
      EventCluster.find(query)
        .sort({ last_updated_at: -1, createdAt: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      EventCluster.countDocuments(query)
    ]);

    res.json({
      events,
      currentPage: pageNumber,
      totalPages: Math.ceil(total / pageSize),
      total,
      hasMore: pageNumber < Math.ceil(total / pageSize)
    });
  } catch (error) {
    console.error('Error fetching events:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy danh sách sự kiện',
      message: error.message
    });
  }
});

router.get('/:id/articles', optionalAuth, async (req, res) => {
  try {
    const event = await EventCluster.findById(req.params.id).lean();
    if (!event) {
      return res.status(404).json({ error: 'Không tìm thấy sự kiện' });
    }

    // includePending chỉ có hiệu lực với tài khoản staff — xem ghi chú ở routes/articles.js GET /
    const isStaff = !!(req.user && ['admin', 'moderator', 'chief_editor'].includes(req.user.role));
    const includePending = isStaff && req.query.includePending === 'true';
    const query = includePending
      ? { _id: { $in: event.article_ids || [] } }
      : Article.publishableQuery({ _id: { $in: event.article_ids || [] } });

    // .select(...) ẩn field nội bộ tòa soạn — trước đây route này trả nguyên document
    const articles = await Article.find(query)
      .select(Article.PUBLIC_FIELD_EXCLUSION)
      .sort({ crawl_timestamp: -1 })
      .lean();

    res.json({
      event,
      articles
    });
  } catch (error) {
    console.error('Error fetching event articles:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy bài viết cùng sự kiện',
      message: error.message
    });
  }
});

module.exports = router;
