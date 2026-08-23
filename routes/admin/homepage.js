// routes/admin/homepage.js — Điều phối trang chủ (pin/boost/hide) + cờ Breaking News thủ công.
// Tách từ routes/admin.js. Fix đi kèm: action 'article.breaking_news.update' trước đây KHÔNG có
// trong enum AuditLog nên bị nuốt lỗi im lặng, đã bổ sung ở Giai đoạn 1 §A3.
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const AdminNotification = require('../../models/AdminNotification');
const { invalidateHomeCandidatePoolCache } = require('../articles');
const { staffAccess, chiefEditorAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const { escapeRegex } = require('./_lib/text');
const { getSettings } = require('./_lib/settings');
const { sendPushToAudience } = require('./_lib/push');

router.get('/homepage', staffAccess, async (req, res) => {
  try {
    const limit = Math.min(50, parseInt(req.query.limit) || 30);
    const previewSize = Math.min(50, parseInt(req.query.previewSize) || 30);
    const search = req.query.search?.trim();

    const publishable = Article.publishableQuery();
    const manualFilter = search
      ? {
          $or: [
            { title: { $regex: escapeRegex(search), $options: 'i' } },
            { source: { $regex: escapeRegex(search), $options: 'i' } },
            { category: { $regex: escapeRegex(search), $options: 'i' } },
          ],
        }
      : {};

    const [homepageFeed, pinned, boosted, hidden, candidates, counts] = await Promise.all([
      Article.buildHomepageFeed(publishable, previewSize),
      Article.find({ homepage_pinned: true })
        .sort({ homepage_pin_order: 1, crawl_timestamp: -1 })
        .limit(20)
        .select('_id title source category publish_date crawl_timestamp view_count quality_score homepage_pinned homepage_pin_order homepage_boost homepage_hidden image_url is_breaking_news')
        .lean(),
      Article.find({ homepage_boost: { $gt: 0 }, homepage_pinned: { $ne: true } })
        .sort({ homepage_boost: -1, crawl_timestamp: -1 })
        .limit(20)
        .select('_id title source category publish_date crawl_timestamp view_count quality_score homepage_pinned homepage_pin_order homepage_boost homepage_hidden image_url is_breaking_news')
        .lean(),
      Article.find({ homepage_hidden: true })
        .sort({ homepage_updated_at: -1, crawl_timestamp: -1 })
        .limit(20)
        .select('_id title source category publish_date crawl_timestamp view_count quality_score homepage_pinned homepage_pin_order homepage_boost homepage_hidden image_url is_breaking_news')
        .lean(),
      Article.find({ ...publishable, ...manualFilter })
        .sort({ homepage_pinned: -1, homepage_pin_order: 1, homepage_boost: -1, crawl_timestamp: -1 })
        .limit(limit)
        .select('_id title source category publish_date crawl_timestamp view_count quality_score nlp_status homepage_pinned homepage_pin_order homepage_boost homepage_hidden homepage_note image_url is_breaking_news')
        .lean(),
      Promise.all([
        Article.countDocuments({ homepage_pinned: true }),
        Article.countDocuments({ homepage_boost: { $gt: 0 } }),
        Article.countDocuments({ homepage_hidden: true }),
      ]),
    ]);

    res.json({
      preview: homepageFeed.articles,
      pinned,
      boosted,
      hidden,
      candidates,
      stats: {
        pinned: counts[0],
        boosted: counts[1],
        hidden: counts[2],
        previewSize: homepageFeed.articles.length,
        ranking: 'pinned_first_then_recency_popularity_quality_boost_source_balanced',
      },
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy cấu hình trang chủ', message: err.message });
  }
});

router.patch('/articles/:id/homepage', chiefEditorAccess, async (req, res) => {
  try {
    const update = {};
    if (req.body.homepage_pinned !== undefined) update.homepage_pinned = req.body.homepage_pinned === true;
    if (req.body.homepage_pin_order !== undefined) {
      update.homepage_pin_order = Math.max(1, Math.min(9999, parseInt(req.body.homepage_pin_order) || 1000));
    }
    if (req.body.homepage_boost !== undefined) {
      update.homepage_boost = Math.max(0, Math.min(100, parseInt(req.body.homepage_boost) || 0));
    }
    if (req.body.homepage_hidden !== undefined) update.homepage_hidden = req.body.homepage_hidden === true;
    if (req.body.homepage_note !== undefined) update.homepage_note = String(req.body.homepage_note || '').slice(0, 500);

    update.homepage_updated_at = new Date();
    update.homepage_updated_by = req.user?._id;

    if (update.homepage_pinned === false && req.body.homepage_pin_order === undefined) {
      update.homepage_pin_order = 1000;
    }

    const article = await Article.findByIdAndUpdate(req.params.id, { $set: update }, { new: true })
      .select('_id title source category publish_date crawl_timestamp view_count quality_score homepage_pinned homepage_pin_order homepage_boost homepage_hidden homepage_note')
      .lean();
    if (!article) return res.status(404).json({ error: 'Không tìm thấy bài viết' });

    // Ghim/boost đã tự động luôn-mới ở routes/articles.js's getHomeCandidatePool() (không cần
    // invalidate cache ở đây nữa) — chỉ còn "Ẩn khỏi trang chủ" là cần buộc nạp lại pool 3 phút
    // ngay lập tức, vì 1 bài THƯỜNG (không ghim/không boost) vừa bị ẩn không nằm trong nhóm
    // luôn-mới đó, có thể còn sót lại trong cache tới hết TTL nếu không invalidate.
    if (update.homepage_hidden !== undefined) {
      invalidateHomeCandidatePoolCache();
    }

    await log(req, 'homepage.article.update', 'Article', req.params.id, update);
    res.json({ success: true, article });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi cập nhật homepage article', message: err.message });
  }
});

// PATCH /api/admin/articles/:id/breaking-news — gắn/gỡ cờ breaking news thủ công.
// Khác isBreakingNews (virtual, chỉ tính theo giờ publish_date) — cờ này do chief_editor/admin
// chủ động gắn, kích hoạt gửi thông báo đẩy ngay lập tức tới toàn bộ user active.
router.patch('/articles/:id/breaking-news', chiefEditorAccess, async (req, res) => {
  try {
    const turningOn = req.body.is_breaking_news === true;
    const article = await Article.findById(req.params.id)
      .select('_id title summary ai_summary image_url category moderation_status is_breaking_news');
    if (!article) return res.status(404).json({ error: 'Không tìm thấy bài viết' });

    // Chỉ được gắn cờ cho bài đã duyệt/đang công khai — gỡ cờ thì luôn cho phép (sửa sai)
    if (turningOn && article.moderation_status !== 'approved') {
      return res.status(400).json({
        error: 'Chỉ có thể đánh dấu Breaking News cho bài đã duyệt và đang công khai',
      });
    }

    // Chống spam: chỉ kiểm khi BẬT cờ, và bỏ qua nếu bài này vốn đã đang breaking (double-submit)
    if (turningOn && article.is_breaking_news !== true) {
      const settings = await getSettings();
      const cooldownMinutes = Number(settings.thresholds?.breakingNewsCooldownMinutes ?? 30);
      const lastBreaking = await Article.findOne({ is_breaking_news: true })
        .sort({ breaking_news_at: -1 })
        .select('breaking_news_at');
      if (lastBreaking?.breaking_news_at) {
        const elapsedMs = Date.now() - lastBreaking.breaking_news_at.getTime();
        const remainingMs = cooldownMinutes * 60000 - elapsedMs;
        if (remainingMs > 0) {
          return res.status(429).json({
            error: `Vừa có bài được đánh dấu Breaking News gần đây — vui lòng đợi thêm ${Math.ceil(remainingMs / 60000)} phút`,
            code: 'BREAKING_NEWS_COOLDOWN',
            retryAfterSeconds: Math.ceil(remainingMs / 1000),
          });
        }
      }
    }

    const update = {
      is_breaking_news: turningOn,
      breaking_news_at: turningOn ? new Date() : null,
      breaking_news_by: turningOn ? req.user?._id : null,
    };
    const updated = await Article.findByIdAndUpdate(req.params.id, update, { new: true })
      .select('_id title is_breaking_news breaking_news_at');
    await log(req, 'article.breaking_news.update', 'Article', req.params.id, update);

    let pushSent = false;
    let targetCount = 0;
    if (turningOn) {
      const notif = await AdminNotification.create({
        title: `[Breaking] ${article.title}`,
        body: article.summary || article.ai_summary || article.title,
        type: 'breaking',
        audience: 'all',
        status: 'sent',
        sentAt: new Date(),
        articleId: article._id,
        meta: { imageUrl: article.image_url || '', category: article.category || '' },
        createdBy: req.user?._id,
      });
      const pushResult = await sendPushToAudience({
        audience: 'all',
        title: notif.title,
        body: notif.body,
        type: 'breaking',
        articleId: article._id,
        imageUrl: article.image_url,
        category: article.category,
        notifId: notif._id,
      });
      targetCount = pushResult.targetCount;
      await AdminNotification.findByIdAndUpdate(notif._id, { targetCount });
      pushSent = true;
    }

    res.json({ success: true, article: updated, pushSent, targetCount });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi cập nhật breaking news', message: err.message });
  }
});

module.exports = router;
