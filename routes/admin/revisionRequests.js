// routes/admin/revisionRequests.js — TBT yêu cầu BTV chỉnh sửa lại 1 bài viết cụ thể (xem
// models/RevisionRequest.js cho lý do tách riêng khỏi assigned_to/correction_history).
//
// Vòng đời: open (chờ BTV) → submitted (BTV gửi lại, chờ TBT) → approved (TBT duyệt, đóng) hoặc
// quay lại open (TBT bấm "Cần sửa thêm", lặp lại) hoặc cancelled (TBT huỷ) ở bất kỳ bước nào.
//
// Phân quyền: tạo/duyệt/yêu cầu sửa thêm/huỷ dùng editorInChiefAccess (chỉ TBT/Admin — đúng theo
// yêu cầu nghiệp vụ "TBT yêu cầu BTV chỉnh sửa"). Xem danh sách dùng staffAccess (BTV cần thấy
// việc được giao cho mình). Gửi lại (submit) dùng staffAccess nhưng chặn nội bộ nếu người gọi
// không đúng là assigned_to của chính yêu cầu đó.
//
// Quyết định thiết kế đã chốt (xem đề xuất đã duyệt): bài viết KHÔNG tự động gỡ khỏi công khai khi
// đang chờ sửa — TBT tự bấm "Gỡ bài" (route riêng, đã có) nếu thấy cần thiết.
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const User = require('../../models/User');
const RevisionRequest = require('../../models/RevisionRequest');
const AdminNotification = require('../../models/AdminNotification');
const { staffAccess, editorInChiefAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');

const POPULATE_FIELDS = 'name email role';

function fmtRevisionRequest(r) {
  const obj = typeof r.toObject === 'function' ? r.toObject() : r;
  return {
    _id: obj._id.toString(),
    article_id: obj.article_id,
    article_title: obj.article_title || '',
    requested_by: obj.requested_by
      ? { _id: obj.requested_by._id?.toString?.() ?? obj.requested_by, name: obj.requested_by.name, email: obj.requested_by.email }
      : null,
    assigned_to: obj.assigned_to
      ? { _id: obj.assigned_to._id?.toString?.() ?? obj.assigned_to, name: obj.assigned_to.name, email: obj.assigned_to.email }
      : null,
    instructions: obj.instructions,
    deadline: obj.deadline,
    status: obj.status,
    thread: (obj.thread || []).map((t) => ({
      action: t.action,
      note: t.note || '',
      by: t.by ? { _id: t.by._id?.toString?.() ?? t.by, name: t.by.name, email: t.by.email } : null,
      at: t.at,
    })),
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };
}

async function notifyStaff({ userId, title, body, articleId, meta }) {
  await AdminNotification.create({
    title,
    body,
    type: 'revision_request',
    audience: 'role',
    status: 'sent',
    sentAt: new Date(),
    articleId: articleId || null,
    targetUsers: [userId],
    targetCount: 1,
    meta: meta || {},
  });
}

// POST /api/admin/articles/:id/revision-requests — TBT tạo yêu cầu
router.post('/articles/:id/revision-requests', editorInChiefAccess, async (req, res) => {
  try {
    const article = await Article.findById(req.params.id).select('_id title');
    if (!article) return res.status(404).json({ error: 'Không tìm thấy bài viết' });

    const instructions = String(req.body?.instructions || '').trim();
    if (!instructions) return res.status(400).json({ error: 'Cần nhập nội dung cần sửa' });

    const deadline = new Date(req.body?.deadline);
    if (!req.body?.deadline || Number.isNaN(deadline.getTime())) {
      return res.status(400).json({ error: 'Hạn chót không hợp lệ' });
    }
    if (deadline.getTime() <= Date.now()) {
      return res.status(400).json({ error: 'Hạn chót phải ở trong tương lai' });
    }

    const assigneeId = req.body?.assignedTo;
    if (!assigneeId) return res.status(400).json({ error: 'Thiếu người được giao' });
    // Chỉ moderator/chief_editor — TBT/Admin là người giao việc, không tự giao cho chính cấp mình.
    const assignee = await User.findOne({
      _id: assigneeId,
      role: { $in: ['moderator', 'chief_editor'] },
      isActive: { $ne: false },
    });
    if (!assignee) return res.status(400).json({ error: 'Người được giao không hợp lệ hoặc không thuộc đội biên tập' });

    const created = await RevisionRequest.create({
      article_id: String(article._id),
      article_title: article.title,
      requested_by: req.user._id,
      assigned_to: assignee._id,
      instructions,
      deadline,
      status: 'open',
      thread: [{ action: 'create', note: instructions, by: req.user._id, at: new Date() }],
    });

    await notifyStaff({
      userId: assignee._id,
      title: `[Yêu cầu chỉnh sửa] ${article.title}`,
      body: instructions,
      articleId: String(article._id),
      meta: { revisionRequestId: created._id.toString(), deadline },
    });

    await log(req, 'revision_request.create', 'RevisionRequest', created._id, {
      articleId: String(article._id),
      assignedTo: String(assignee._id),
      deadline,
    });

    const populated = await created.populate([
      { path: 'requested_by', select: POPULATE_FIELDS },
      { path: 'assigned_to', select: POPULATE_FIELDS },
    ]);
    res.status(201).json({ success: true, revisionRequest: fmtRevisionRequest(populated) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi tạo yêu cầu chỉnh sửa', message: err.message });
  }
});

// GET /api/admin/revision-requests — ?status=open|submitted|approved|cancelled, ?mine=true (giao
// cho chính mình), ?createdByMe=true, ?assignedTo=<userId>, ?requestedBy=<userId>,
// ?deadlineFrom=ISO, ?deadlineTo=ISO — 4 tham số lọc thêm dùng cho thanh lọc trong tab của
// admin_revision_requests_screen.dart (khác mine/createdByMe: lọc theo 1 người CỤ THỂ do người
// dùng chọn, không phải luôn luôn là chính mình).
router.get('/revision-requests', staffAccess, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const filter = {};
    // ?status=open hoặc ?status=open,submitted (nhiều trạng thái cùng lúc — dùng cho 2 tab
    // "Đã giao"/"Đã xử lý" của TBT ở Flutter: mỗi tab gộp 2 trạng thái).
    if (req.query.status) {
      const statuses = String(req.query.status).split(',').map((s) => s.trim()).filter(Boolean);
      if (statuses.length > 1) filter.status = { $in: statuses };
      else if (statuses.length === 1) filter.status = statuses[0];
    }
    // ?mine=true — BTV chỉ xem yêu cầu giao cho chính mình
    if (req.query.mine === 'true') filter.assigned_to = req.user._id;
    // ?createdByMe=true — TBT chỉ xem yêu cầu do chính mình tạo (tab "Công việc của tôi" phía TBT)
    if (req.query.createdByMe === 'true') filter.requested_by = req.user._id;
    // ?assignedTo/?requestedBy — lọc theo 1 người cụ thể do người dùng chọn ở thanh lọc, ghi đè
    // mine/createdByMe nếu cả 2 cùng gửi (không xảy ra trong luồng UI hiện tại, nhưng ưu tiên rõ
    // ràng cho an toàn).
    if (req.query.assignedTo) filter.assigned_to = req.query.assignedTo;
    if (req.query.requestedBy) filter.requested_by = req.query.requestedBy;
    // ?deadlineFrom/?deadlineTo — lọc theo khoảng hạn chót (vd. "Quá hạn" = chỉ deadlineTo=hiện
    // tại, "Hôm nay"/"7 ngày tới" = cả 2 mốc) — Flutter tự tính mốc, route chỉ áp khoảng nhận được.
    if (req.query.deadlineFrom || req.query.deadlineTo) {
      const deadlineFilter = {};
      if (req.query.deadlineFrom) {
        const from = new Date(req.query.deadlineFrom);
        if (!Number.isNaN(from.getTime())) deadlineFilter.$gte = from;
      }
      if (req.query.deadlineTo) {
        const to = new Date(req.query.deadlineTo);
        if (!Number.isNaN(to.getTime())) deadlineFilter.$lte = to;
      }
      if (Object.keys(deadlineFilter).length > 0) filter.deadline = deadlineFilter;
    }

    const [items, total, openCount, submittedCount, overdueCount] = await Promise.all([
      RevisionRequest.find(filter)
        .sort({ deadline: 1 })
        .skip(skip)
        .limit(limit)
        .populate('requested_by assigned_to thread.by', POPULATE_FIELDS),
      RevisionRequest.countDocuments(filter),
      RevisionRequest.countDocuments({ ...filter, status: 'open' }),
      RevisionRequest.countDocuments({ ...filter, status: 'submitted' }),
      RevisionRequest.countDocuments({ ...filter, status: 'open', deadline: { $lt: new Date() } }),
    ]);

    res.json({
      revisionRequests: items.map(fmtRevisionRequest),
      total,
      page,
      hasMore: skip + items.length < total,
      stats: { open: openCount, submitted: submittedCount, overdue: overdueCount },
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy danh sách yêu cầu chỉnh sửa', message: err.message });
  }
});

// POST /api/admin/revision-requests/:id/submit — BTV gửi lại sau khi đã sửa
router.post('/revision-requests/:id/submit', staffAccess, async (req, res) => {
  try {
    const rr = await RevisionRequest.findById(req.params.id);
    if (!rr) return res.status(404).json({ error: 'Không tìm thấy yêu cầu chỉnh sửa' });
    if (String(rr.assigned_to) !== String(req.user._id)) {
      return res.status(403).json({ error: 'Bạn không phải người được giao yêu cầu này' });
    }
    if (rr.status !== 'open') {
      return res.status(400).json({ error: 'Yêu cầu không ở trạng thái chờ xử lý' });
    }

    const note = String(req.body?.note || '').trim();
    if (!note) return res.status(400).json({ error: 'Cần tóm tắt đã sửa gì trước khi gửi lại' });

    rr.status = 'submitted';
    rr.thread.push({ action: 'submit', note, by: req.user._id, at: new Date() });
    await rr.save();

    await notifyStaff({
      userId: rr.requested_by,
      title: `[Đã sửa xong] ${rr.article_title}`,
      body: note,
      articleId: rr.article_id,
      meta: { revisionRequestId: rr._id.toString() },
    });

    await log(req, 'revision_request.submit', 'RevisionRequest', rr._id, { note });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi gửi lại yêu cầu chỉnh sửa', message: err.message });
  }
});

// POST /api/admin/revision-requests/:id/approve — TBT duyệt bản sửa, đóng yêu cầu
router.post('/revision-requests/:id/approve', editorInChiefAccess, async (req, res) => {
  try {
    const rr = await RevisionRequest.findById(req.params.id);
    if (!rr) return res.status(404).json({ error: 'Không tìm thấy yêu cầu chỉnh sửa' });
    if (rr.status !== 'submitted') {
      return res.status(400).json({ error: 'Chỉ duyệt được yêu cầu đã được BTV gửi lại' });
    }

    const note = String(req.body?.note || '').trim();
    rr.status = 'approved';
    rr.thread.push({ action: 'approve', note, by: req.user._id, at: new Date() });
    await rr.save();

    await log(req, 'revision_request.approve', 'RevisionRequest', rr._id, { note });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi duyệt yêu cầu chỉnh sửa', message: err.message });
  }
});

// POST /api/admin/revision-requests/:id/request-changes — TBT chưa hài lòng, gửi lại cho BTV
router.post('/revision-requests/:id/request-changes', editorInChiefAccess, async (req, res) => {
  try {
    const rr = await RevisionRequest.findById(req.params.id);
    if (!rr) return res.status(404).json({ error: 'Không tìm thấy yêu cầu chỉnh sửa' });
    if (rr.status !== 'submitted') {
      return res.status(400).json({ error: 'Chỉ yêu cầu sửa thêm được khi BTV đã gửi lại' });
    }

    const note = String(req.body?.note || '').trim();
    if (!note) return res.status(400).json({ error: 'Cần nêu rõ cần sửa thêm gì' });

    if (req.body?.deadline) {
      const deadline = new Date(req.body.deadline);
      if (Number.isNaN(deadline.getTime()) || deadline.getTime() <= Date.now()) {
        return res.status(400).json({ error: 'Hạn chót mới không hợp lệ' });
      }
      rr.deadline = deadline;
    }

    rr.status = 'open';
    rr.thread.push({ action: 'request_changes', note, by: req.user._id, at: new Date() });
    await rr.save();

    await notifyStaff({
      userId: rr.assigned_to,
      title: `[Cần sửa thêm] ${rr.article_title}`,
      body: note,
      articleId: rr.article_id,
      meta: { revisionRequestId: rr._id.toString(), deadline: rr.deadline },
    });

    await log(req, 'revision_request.request_changes', 'RevisionRequest', rr._id, { note, deadline: rr.deadline });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi yêu cầu sửa thêm', message: err.message });
  }
});

// POST /api/admin/revision-requests/:id/cancel — TBT huỷ yêu cầu (không còn cần thiết)
router.post('/revision-requests/:id/cancel', editorInChiefAccess, async (req, res) => {
  try {
    const rr = await RevisionRequest.findById(req.params.id);
    if (!rr) return res.status(404).json({ error: 'Không tìm thấy yêu cầu chỉnh sửa' });
    if (!['open', 'submitted'].includes(rr.status)) {
      return res.status(400).json({ error: 'Yêu cầu đã đóng, không thể huỷ' });
    }

    const note = String(req.body?.note || '').trim();
    rr.status = 'cancelled';
    rr.thread.push({ action: 'cancel', note, by: req.user._id, at: new Date() });
    await rr.save();

    await log(req, 'revision_request.cancel', 'RevisionRequest', rr._id, { note });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi huỷ yêu cầu chỉnh sửa', message: err.message });
  }
});

module.exports = router;
