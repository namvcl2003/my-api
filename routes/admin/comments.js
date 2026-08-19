// routes/admin/comments.js — Kiểm duyệt bình luận (GET/PUT/DELETE /api/admin/comments). Tách từ
// routes/admin.js — 3 action comment.hide/comment.restore/comment.delete trước đây KHÔNG có
// trong enum AuditLog nên bị nuốt lỗi im lặng, đã bổ sung enum ở models/AuditLog.js (Giai đoạn 1
// §A3) nên giờ audit log domain này hoạt động đúng.
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const ArticleComment = require('../../models/ArticleComment');
const { staffAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const { escapeRegex } = require('./_lib/text');

function fmtAdminComment(c) {
  const obj = c.toObject ? c.toObject() : c;
  const user = obj.userId && typeof obj.userId === 'object' ? obj.userId : null;
  return {
    _id: obj._id?.toString?.() || String(obj._id),
    articleId: obj.articleId,
    articleTitle: obj.articleTitle || null,
    parentId: obj.parentId?.toString?.() || obj.parentId || null,
    content: obj.content,
    status: obj.status,
    likeCount: obj.likeCount || 0,
    replyCount: obj.replyCount || 0,
    reportCount: obj.reportCount || 0,
    user: user
      ? { _id: user._id?.toString?.() || user._id, name: user.name || 'Người dùng', avatar: user.avatar || null }
      : null,
    createdAt: obj.createdAt,
    moderatedAt: obj.moderatedAt || null,
    moderatedBy: obj.moderatedBy || null,
  };
}

// GET /api/admin/comments — hàng đợi kiểm duyệt bình luận
router.get('/comments', staffAccess, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    const status = req.query.status; // visible | hidden | deleted | reported
    const search = String(req.query.search || '').trim();

    const filter = {};
    if (status === 'reported') {
      filter.reportCount = { $gt: 0 };
      filter.status = 'visible';
    } else if (status && ['visible', 'hidden', 'deleted'].includes(status)) {
      filter.status = status;
    }
    if (search) {
      filter.content = { $regex: escapeRegex(search), $options: 'i' };
    }

    const [comments, total, reportedCount, hiddenCount] = await Promise.all([
      ArticleComment.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('userId', 'name avatar')
        .lean(),
      ArticleComment.countDocuments(filter),
      ArticleComment.countDocuments({ reportCount: { $gt: 0 }, status: 'visible' }),
      ArticleComment.countDocuments({ status: 'hidden' }),
    ]);

    const articleIds = [...new Set(comments.map((c) => c.articleId).filter(Boolean))];
    const articles = articleIds.length
      ? await Article.find({ _id: { $in: articleIds } }).select('_id title').lean()
      : [];
    const titleMap = new Map(articles.map((a) => [String(a._id), a.title]));

    const items = comments.map((c) => fmtAdminComment({ ...c, articleTitle: titleMap.get(String(c.articleId)) || null }));

    res.json({
      comments: items,
      total,
      page,
      hasMore: page * limit < total,
      stats: { reported: reportedCount, hidden: hiddenCount },
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy danh sách bình luận', message: err.message });
  }
});

// PUT /api/admin/comments/:id — ẩn hoặc khôi phục bình luận
router.put('/comments/:id', staffAccess, async (req, res) => {
  try {
    const { status } = req.body;
    if (!['visible', 'hidden'].includes(status)) {
      return res.status(400).json({ error: 'Trạng thái không hợp lệ' });
    }
    const comment = await ArticleComment.findByIdAndUpdate(
      req.params.id,
      {
        status,
        moderatedAt: new Date(),
        moderatedBy: req.user?._id,
        // Khôi phục hiển thị = coi như đã xử lý xong đợt báo cáo trước — reset cả count lẫn danh sách người báo cáo
        ...(status === 'visible' ? { reportCount: 0, reportedBy: [] } : {}),
      },
      { new: true }
    ).populate('userId', 'name avatar');

    if (!comment) return res.status(404).json({ error: 'Không tìm thấy bình luận' });

    await log(req, status === 'hidden' ? 'comment.hide' : 'comment.restore', 'ArticleComment', req.params.id, {});
    res.json({ success: true, comment: fmtAdminComment(comment) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi cập nhật bình luận', message: err.message });
  }
});

// DELETE /api/admin/comments/:id — xóa vĩnh viễn bình luận vi phạm
router.delete('/comments/:id', staffAccess, async (req, res) => {
  try {
    const comment = await ArticleComment.findByIdAndUpdate(
      req.params.id,
      { status: 'deleted', moderatedAt: new Date(), moderatedBy: req.user?._id },
      { new: true }
    );
    if (!comment) return res.status(404).json({ error: 'Không tìm thấy bình luận' });

    await log(req, 'comment.delete', 'ArticleComment', req.params.id, {});
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi xóa bình luận', message: err.message });
  }
});

module.exports = router;
