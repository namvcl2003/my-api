// routes/admin/notifications.js — Thông báo đẩy quản trị (/user-notifications/*). Tách từ
// routes/admin.js. Fix đi kèm:
//  - 'notification.send' trước đây KHÔNG có trong enum AuditLog (nuốt lỗi im lặng) — đã bổ sung
//    ở Giai đoạn 1 §A3.
//  - POST /user-notifications (tạo + gửi broadcast), PATCH /:id/read, DELETE /:id trước đây
//    KHÔNG hề gọi log() (không phải lỗi enum — thiếu hẳn lời gọi) — đã thêm log() ở đây với các
//    action 'notification.create'/'notification.read'/'notification.delete' (đã có sẵn trong enum).
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const AdminNotification = require('../../models/AdminNotification');
const notificationDigestService = require('../../services/notificationDigestService');
const notificationDigestScheduler = require('../../services/notificationDigestSchedulerService');
const { staffAccess, chiefEditorAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const { sendPushToAudience } = require('./_lib/push');

async function articleNotificationMeta(articleId) {
  if (!articleId) return {};
  try {
    const article = await Article.findById(articleId)
      .select('_id image_url category')
      .lean();
    if (!article) return {};
    return {
      imageUrl: article.image_url || '',
      category: article.category || '',
    };
  } catch (_) {
    return {};
  }
}

// Bài gắn vào thông báo phải đã duyệt/công khai — route công khai GET /api/articles/:id chỉ trả
// bài đạt publishableQuery() (models/Article.js), nên nếu gửi thông báo trỏ tới bài chưa duyệt
// (hoặc đã bị gỡ sau khi tạo thông báo), người dùng bấm vào thông báo sẽ luôn gặp "Không tìm
// thấy bài viết" — chặn ngay lúc tạo/gửi thay vì để lỗi xảy ra phía người đọc.
async function assertArticlePublishable(articleId) {
  const article = await Article.findById(articleId).select('_id moderation_status').lean();
  if (!article) throw new Error('Không tìm thấy bài viết được gắn vào thông báo');
  if (article.moderation_status !== 'approved') {
    throw new Error('Bài viết gắn vào thông báo chưa được duyệt/công khai — không thể gửi thông báo trỏ tới bài này');
  }
}

// Format a notification document for the client
function fmtNotif(n) {
  const sentAt = n.sentAt || n.createdAt;
  const d = new Date(sentAt);
  const pad = (x) => String(x).padStart(2, '0');
  const sentAtStr = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const reach = n.targetCount || 0;
  const readCount = n.readCount || (Array.isArray(n.readBy) ? n.readBy.length : 0) || 0;
  const openRate = reach > 0 ? +((readCount / reach) * 100).toFixed(1) : 0;
  return {
    _id: n._id,
    title: n.title,
    body: n.body,
    type: n.type,
    audience: n.audience,
    audienceValue: n.audienceValue || '',
    status: n.status,
    sentAt: sentAtStr,
    sentAtIso: sentAt,
    reach,
    targetCount: reach,
    readCount,
    openRate,
    scheduledAt: n.scheduledAt,
    articleId: n.articleId ? n.articleId.toString() : null,
    meta: n.meta || {},
  };
}

// GET /api/admin/user-notifications
router.get('/user-notifications', staffAccess, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = parseInt(req.query.limit) || 20;
    const skip = (page - 1) * limit;

    const [items, total, sentCount, pendingCount] = await Promise.all([
      AdminNotification.find().sort({ createdAt: -1 }).skip(skip).limit(limit),
      AdminNotification.countDocuments(),
      AdminNotification.countDocuments({ status: 'sent' }),
      AdminNotification.countDocuments({ status: { $in: ['draft', 'scheduled'] } }),
    ]);
    res.json({
      notifications: items.map(fmtNotif),
      total, page, hasMore: page * limit < total,
      stats: { total, sent: sentCount, pending: pendingCount },
      notificationDigest: notificationDigestScheduler.getStatus(),
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy thông báo' });
  }
});

// GET /api/admin/internal-notifications — thông báo nội bộ nhắm tới CHÍNH admin đang đăng nhập
// (khác /user-notifications vốn là lịch sử broadcast gửi ra ngoài cho độc giả/FCM). 2 loại:
// 'escalation' (BTV chuyển bài lên cấp cao duyệt), 'revision_request' (TBT yêu cầu BTV chỉnh sửa /
// BTV gửi lại). Cả 2 luôn có targetUsers=[đúng 1 người], không bao giờ audience='all', nên lọc
// trực tiếp theo targetUsers chứa userId hiện tại là đủ, không cần xét audience/role riêng. Trả
// kèm `type` để Flutter (admin_notif_bell.dart) tự chọn icon/màu/điều hướng đúng loại.
router.get('/internal-notifications', staffAccess, async (req, res) => {
  try {
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
    const userId = req.user?._id;
    const items = await AdminNotification.find({
      type: { $in: ['escalation', 'revision_request'] },
      targetUsers: userId,
    }).sort({ createdAt: -1 }).limit(limit).lean();

    const notifications = items.map((n) => ({
      _id: n._id.toString(),
      type: n.type,
      title: n.title,
      body: n.body,
      articleId: n.articleId ? n.articleId.toString() : null,
      createdAt: n.createdAt,
      read: (n.readBy || []).some((r) => String(r.userId) === String(userId)),
    }));
    res.json({
      notifications,
      unread: notifications.filter((n) => !n.read).length,
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy thông báo nội bộ' });
  }
});

// POST /api/admin/internal-notifications/:id/read
router.post('/internal-notifications/:id/read', staffAccess, async (req, res) => {
  try {
    const userId = req.user?._id;
    await AdminNotification.updateOne(
      { _id: req.params.id, 'readBy.userId': { $ne: userId } },
      { $push: { readBy: { userId, readAt: new Date() } } }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi cập nhật thông báo nội bộ' });
  }
});

// POST /api/admin/user-notifications
router.post('/user-notifications', chiefEditorAccess, async (req, res) => {
  try {
    const {
      title, body, type, targeting, audience: rawAudience, audienceValue: rawAudienceValue,
      scheduledAt, status, articleId, imageUrl,
    } = req.body;
    if (!title || !body) return res.status(400).json({ error: 'Thiếu tiêu đề hoặc nội dung' });

    // 'targeting' from Flutter UI maps to 'audience'; accept both
    const audience = rawAudience || (targeting === 'category' || targeting === 'role' ? targeting : 'all') || 'all';
    const audienceValue = typeof rawAudienceValue === 'string' ? rawAudienceValue.trim() : '';

    // audience='category'/'role' PHẢI đi kèm giá trị cụ thể — chặn ngay lúc tạo thay vì âm thầm
    // rơi vào NEVER_MATCH_QUERY (gửi cho 0 người) hoặc tệ hơn là gửi nhầm cho tất cả.
    if (audience === 'category' && !audienceValue) {
      return res.status(400).json({ error: 'Vui lòng chọn danh mục cụ thể khi gửi theo danh mục' });
    }
    if (audience === 'role') {
      const validRoles = require('../../models/User').schema.path('role').enumValues;
      if (!validRoles.includes(audienceValue)) {
        return res.status(400).json({ error: 'Vui lòng chọn vai trò hợp lệ khi gửi theo vai trò' });
      }
    }

    const isScheduled = !!scheduledAt;
    const isDraft = status === 'draft';

    // Nháp có thể soạn trước khi bài được duyệt (sẽ gửi sau) — chỉ chặn lúc gửi ngay/đặt lịch,
    // không chặn lúc lưu nháp.
    if (articleId && !isDraft) {
      try {
        await assertArticlePublishable(articleId);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
    }
    const articleMeta = {
      ...(await articleNotificationMeta(articleId)),
      ...(imageUrl ? { imageUrl } : {}),
    };

    const notif = await AdminNotification.create({
      title, body,
      type: type || 'update',
      audience,
      audienceValue,
      scheduledAt: isScheduled ? new Date(scheduledAt) : null,
      status: isDraft ? 'draft' : (isScheduled ? 'scheduled' : 'sent'),
      sentAt: isDraft || isScheduled ? null : new Date(),
      articleId: articleId || null,
      meta: articleMeta,
      createdBy: req.user?._id,
    });

    // Send FCM immediately if not scheduled
    if (!isScheduled && !isDraft) {
      const pushResult = await sendPushToAudience({
        audience, audienceValue, title, body, type,
        articleId, imageUrl: articleMeta.imageUrl, category: articleMeta.category,
        notifId: notif._id,
      });

      // audience !== 'all' -> lưu đúng danh sách người nhận, để Inbox không hiện nhầm cho
      // người ngoài audience (vd audience='premium' thì user thường không được thấy trong Inbox,
      // dù trước đây targetUsers để trống khiến mọi user đều thấy do fallback ở /inbox).
      const update = { targetCount: pushResult.targetCount };
      if (audience !== 'all') update.targetUsers = pushResult.userIds;

      await AdminNotification.findByIdAndUpdate(notif._id, update);
      notif.targetCount = pushResult.targetCount;
    }

    await log(req, 'notification.create', 'AdminNotification', notif._id, {
      title, audience, status: notif.status,
    });
    res.status(201).json({ success: true, notification: fmtNotif(notif) });
  } catch (err) {
    console.error('Send notification error:', err);
    res.status(500).json({ error: 'Lỗi gửi thông báo' });
  }
});

// POST /api/admin/user-notifications/:id/send — send a draft or scheduled notification immediately
router.post('/user-notifications/:id/send', chiefEditorAccess, async (req, res) => {
  try {
    const notif = await AdminNotification.findById(req.params.id);
    if (!notif) return res.status(404).json({ error: 'Không tìm thấy thông báo' });
    if (notif.status === 'sent') return res.status(400).json({ error: 'Thông báo đã được gửi' });

    // Kiểm tra lại lúc gửi thật (không chỉ lúc tạo/đặt lịch) — bài có thể đã bị gỡ/từ chối
    // trong lúc chờ tới giờ gửi.
    if (notif.articleId) {
      try {
        await assertArticlePublishable(notif.articleId);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
    }

    const articleMeta = {
      ...(notif.meta || {}),
      ...(await articleNotificationMeta(notif.articleId)),
    };
    const pushResult = await sendPushToAudience({
      audience: notif.audience,
      audienceValue: notif.audienceValue,
      title: notif.title,
      body: notif.body,
      type: notif.type,
      articleId: notif.articleId,
      imageUrl: articleMeta.imageUrl,
      category: articleMeta.category,
      notifId: notif._id,
    });

    const update = { status: 'sent', sentAt: new Date(), targetCount: pushResult.targetCount, meta: articleMeta };
    if (notif.audience !== 'all') update.targetUsers = pushResult.userIds;
    const updated = await AdminNotification.findByIdAndUpdate(
      req.params.id,
      update,
      { new: true }
    );
    await log(req, 'notification.send', 'AdminNotification', notif._id, { title: notif.title });
    res.json({ success: true, notification: fmtNotif(updated) });
  } catch (err) {
    console.error('Send draft error:', err);
    res.status(500).json({ error: 'Lỗi gửi thông báo' });
  }
});

// POST /api/admin/user-notifications/digest/run — build and optionally send hot-news digest
router.post('/user-notifications/digest/run', chiefEditorAccess, async (req, res) => {
  try {
    const options = {
      dryRun: req.body.dryRun !== false,
      createdBy: req.user?._id,
    };
    for (const key of ['lookbackHours', 'maxArticles', 'minScore', 'cooldownMinutes']) {
      if (req.body[key] !== undefined) options[key] = req.body[key];
    }
    const result = options.dryRun
      ? await notificationDigestService.runNotificationDigest(options)
      : await notificationDigestScheduler.runOnce('manual', options);
    await log(req, 'notification.digest', 'AdminNotification', result.notificationId || 'dry-run', {
      dryRun: result.options?.dryRun,
      sent: result.sent,
      candidateCount: result.candidateCount,
      targetUserCount: result.targetUserCount,
      notificationId: result.notificationId,
    });
    res.json({ success: true, digest: result });
  } catch (err) {
    console.error('Notification digest error:', err);
    res.status(500).json({ error: 'Lỗi chạy digest thông báo', message: err.message });
  }
});

// PATCH /api/admin/user-notifications/:id/read — increment readCount
router.patch('/user-notifications/:id/read', staffAccess, async (req, res) => {
  try {
    await AdminNotification.findByIdAndUpdate(req.params.id, { $inc: { readCount: 1 } });
    await log(req, 'notification.read', 'AdminNotification', req.params.id, {});
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi cập nhật' });
  }
});

// DELETE /api/admin/user-notifications/:id
router.delete('/user-notifications/:id', staffAccess, async (req, res) => {
  try {
    await AdminNotification.findByIdAndDelete(req.params.id);
    await log(req, 'notification.delete', 'AdminNotification', req.params.id, {});
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi xóa thông báo' });
  }
});

module.exports = router;
