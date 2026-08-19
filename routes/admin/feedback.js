// routes/admin/feedback.js — Quản lý phản hồi người dùng (GET/PUT/DELETE /api/admin/feedback).
// Tách từ routes/admin.js — xem routes/admin/stats.js để biết lý do mount tại '/'.
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const Feedback = require('../../models/Feedback');
const { staffAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');

function fmtFeedback(f, articleTitle) {
  const obj = typeof f.toObject === 'function' ? f.toObject() : f;
  const nameParts = (obj.userName || '').trim().split(/\s+/).filter(Boolean);
  const initials = nameParts.length >= 2
    ? (nameParts[0][0] + nameParts[nameParts.length - 1][0]).toUpperCase()
    : (obj.userName || 'A')[0].toUpperCase();
  const d = new Date(obj.createdAt);
  const pad = n => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}, ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
  return {
    _id: obj._id.toString(),
    ticketId: obj.ticketId || '',
    userName: obj.userName || 'Ẩn danh',
    userEmail: obj.contactEmail || '',
    userInitials: initials,
    type: obj.type || 'other',
    subject: obj.subject || '',
    message: obj.message || '',
    time,
    status: obj.status || 'new',
    priority: obj.priority || 'medium',
    articleId: obj.articleId ? obj.articleId.toString() : null,
    articleTitle: articleTitle || null,
    device: [obj.platform, obj.appVersion].filter(Boolean).join(' / ') || '—',
    adminNote: obj.adminNote || '',
    reply: obj.adminReply || '',
    repliedAt: obj.repliedAt || null,
    rating: obj.rating || null,
  };
}

// GET /api/admin/feedback
router.get('/feedback', staffAccess, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip = (page - 1) * limit;
    const filter = {};
    if (req.query.status) filter.status = req.query.status;
    if (req.query.type) filter.type = req.query.type;
    if (req.query.priority) filter.priority = req.query.priority;

    const [items, total] = await Promise.all([
      Feedback.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
      Feedback.countDocuments(filter),
    ]);
    const counts = await Feedback.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]);
    const statusCounts = Object.fromEntries(counts.map(c => [c._id, c.count]));

    // Gộp 1 lần tiêu đề bài viết cho các feedback có articleId (nút "Báo lỗi" trên trang chi tiết
    // bài viết) — tránh N+1 query khi liệt kê cả trang.
    const articleIds = items.map((f) => f.articleId).filter(Boolean);
    const articles = articleIds.length
      ? await Article.find({ _id: { $in: articleIds } }).select('_id title').lean()
      : [];
    const titleMap = new Map(articles.map((a) => [a._id.toString(), a.title]));

    res.json({
      feedback: items.map((f) => fmtFeedback(f, f.articleId ? titleMap.get(f.articleId.toString()) : null)),
      total, page, totalPages: Math.ceil(total / limit), statusCounts,
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy danh sách phản hồi' });
  }
});

// PUT /api/admin/feedback/:id
router.put('/feedback/:id', staffAccess, async (req, res) => {
  try {
    const { status, adminNote, adminReply, priority } = req.body;
    const update = {};
    if (status) update.status = status;
    if (priority) update.priority = priority;
    if (adminNote !== undefined) update.adminNote = adminNote;
    if (adminReply !== undefined) {
      update.adminReply = adminReply;
      if (String(adminReply).trim()) {
        update.repliedAt = new Date();
        update.repliedBy = req.user?._id;
      }
    }
    const item = await Feedback.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!item) return res.status(404).json({ error: 'Không tìm thấy phản hồi' });
    await log(req, 'feedback.update', 'Feedback', req.params.id, update);
    const articleTitle = item.articleId
      ? (await Article.findById(item.articleId).select('title').lean())?.title
      : null;
    res.json({ success: true, feedback: fmtFeedback(item, articleTitle) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi cập nhật phản hồi' });
  }
});

// DELETE /api/admin/feedback/:id
router.delete('/feedback/:id', staffAccess, async (req, res) => {
  try {
    await Feedback.findByIdAndDelete(req.params.id);
    await log(req, 'feedback.delete', 'Feedback', req.params.id, {});
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi xóa phản hồi' });
  }
});

module.exports = router;
