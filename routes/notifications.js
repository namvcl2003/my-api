// routes/notifications.js - FCM token registration và notification management

const express = require('express');
const router = express.Router();
const User = require('../models/User');
const AdminNotification = require('../models/AdminNotification');
const Article = require('../models/Article');
const { authMiddleware } = require('../middleware/auth');

// ── FCM Token model (lưu inline vào User) ──────────────────────────────────
// FCM tokens được thêm vào User document dưới dạng mảng fcmTokens

// POST /api/notifications/register-token - Đăng ký FCM token
router.post('/register-token', authMiddleware, async (req, res) => {
  try {
    const { fcmToken, platform } = req.body;

    if (!fcmToken) {
      return res.status(400).json({
        error: 'FCM token là bắt buộc',
        code: 'MISSING_FCM_TOKEN'
      });
    }

    // Upsert token: nếu token đã tồn tại thì cập nhật updatedAt, nếu chưa thì thêm mới
    const user = await User.findByIdAndUpdate(
      req.userId,
      {
        $pull: { fcmTokens: { token: fcmToken } } // Xóa token cũ nếu có
      },
      { new: false }
    );

    await User.findByIdAndUpdate(
      req.userId,
      {
        $push: {
          fcmTokens: {
            $each: [{ token: fcmToken, platform: platform || 'unknown', updatedAt: new Date() }],
            $slice: -10 // Giữ tối đa 10 token gần nhất
          }
        }
      }
    );

    res.json({
      success: true,
      message: 'Đã đăng ký FCM token'
    });

  } catch (error) {
    console.error('Register FCM token error:', error);
    res.status(500).json({
      error: 'Lỗi khi đăng ký token',
      code: 'REGISTER_TOKEN_ERROR'
    });
  }
});

// DELETE /api/notifications/unregister-token - Hủy đăng ký FCM token
router.delete('/unregister-token', authMiddleware, async (req, res) => {
  try {
    const { fcmToken } = req.body;

    if (!fcmToken) {
      return res.status(400).json({
        error: 'FCM token là bắt buộc',
        code: 'MISSING_FCM_TOKEN'
      });
    }

    await User.findByIdAndUpdate(
      req.userId,
      { $pull: { fcmTokens: { token: fcmToken } } }
    );

    res.json({
      success: true,
      message: 'Đã hủy đăng ký FCM token'
    });

  } catch (error) {
    console.error('Unregister FCM token error:', error);
    res.status(500).json({
      error: 'Lỗi khi hủy đăng ký token',
      code: 'UNREGISTER_TOKEN_ERROR'
    });
  }
});

// GET /api/notifications/settings - Lấy cài đặt thông báo của user
router.get('/settings', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.userId).select('preferences.notifications');

    if (!user) {
      return res.status(404).json({
        error: 'Không tìm thấy người dùng',
        code: 'USER_NOT_FOUND'
      });
    }

    res.json({
      success: true,
      settings: user.preferences.notifications
    });

  } catch (error) {
    console.error('Get notification settings error:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy cài đặt thông báo',
      code: 'GET_SETTINGS_ERROR'
    });
  }
});

// PUT /api/notifications/settings - Cập nhật cài đặt thông báo
router.put('/settings', authMiddleware, async (req, res) => {
  try {
    const { pushEnabled, emailEnabled, breakingNews, categories } = req.body;

    const update = {};
    if (pushEnabled !== undefined) update['preferences.notifications.pushEnabled'] = pushEnabled;
    if (emailEnabled !== undefined) update['preferences.notifications.emailEnabled'] = emailEnabled;
    if (breakingNews !== undefined) update['preferences.notifications.breakingNews'] = breakingNews;
    if (categories !== undefined) update['preferences.notifications.categories'] = categories;

    const user = await User.findByIdAndUpdate(
      req.userId,
      { $set: update },
      { new: true, select: 'preferences.notifications' }
    );

    if (!user) {
      return res.status(404).json({
        error: 'Không tìm thấy người dùng',
        code: 'USER_NOT_FOUND'
      });
    }

    res.json({
      success: true,
      message: 'Đã cập nhật cài đặt thông báo',
      settings: user.preferences.notifications
    });

  } catch (error) {
    console.error('Update notification settings error:', error);
    res.status(500).json({
      error: 'Lỗi khi cập nhật cài đặt thông báo',
      code: 'UPDATE_SETTINGS_ERROR'
    });
  }
});

// GET /api/notifications/inbox - Lấy thông báo đã gửi cho người dùng (from admin broadcasts)
router.get('/inbox', authMiddleware, async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 30, 50);
    const since = req.query.since ? new Date(req.query.since) : null;

    const query = {
      status: 'sent',
      // 'escalation'/'revision_request' là kênh trao đổi công việc NỘI BỘ giữa TBT/BTV (xem
      // routes/admin/notifications.js's /internal-notifications + admin_notif_bell.dart) — luôn
      // nhắm targetUsers đúng 1 người nên trước đây lọt qua $or bên dưới, khiến tài khoản nào vừa
      // là BTV/TBT vừa dùng app đọc tin thường cũng thấy các thông báo "[Đã sửa xong]...",
      // "[Yêu cầu chỉnh sửa]..." lẫn trong hộp thư của độc giả. Loại hẳn 2 type này khỏi /inbox.
      type: { $nin: ['escalation', 'revision_request'] },
      $or: [
        { targetUsers: { $exists: false } },
        { targetUsers: { $size: 0 } },
        { targetUsers: req.userId }
      ],
      // Không hiển thị thông báo đã gửi TRƯỚC KHI tài khoản này được tạo — trước đây thiếu
      // điều kiện này nên tài khoản mới lập vẫn thấy toàn bộ lịch sử broadcast cũ (kể cả những
      // thông báo audience='all'/'category'/... không set targetUsers cụ thể).
      sentAt: { $gte: req.user.createdAt },
    };
    if (since) query.sentAt.$gt = since;

    const items = await AdminNotification.find(query)
      .sort({ sentAt: -1 })
      .limit(limit)
      .select('_id title body type sentAt createdAt articleId meta readBy')
      .lean();

    const articleIds = [...new Set(
      items
        .map((n) => n.articleId ? n.articleId.toString() : '')
        .filter(Boolean)
    )];
    const articleRows = articleIds.length > 0
      ? await Article.find({ _id: { $in: articleIds } })
          .select('_id image_url category')
          .lean()
      : [];
    const articleMap = new Map(articleRows.map((a) => [a._id.toString(), a]));

    // Map to AppNotification-compatible shape
    const typeMap = { breaking: 'breaking', update: 'article', promotion: 'system', system: 'system' };
    const userIdStr = req.userId.toString();
    const notifications = items.map((n) => {
      const articleId = n.articleId ? n.articleId.toString() : null;
      const article = articleId ? articleMap.get(articleId) : null;
      const isSystem = ['promotion', 'system'].includes(n.type);
      // Trạng thái đã đọc phải lấy từ server (readBy), không để client tự suy luận — trước đây
      // /inbox không trả field này nên app chỉ nhớ "đã đọc" trong cache cục bộ (SharedPreferences).
      // Cache đó bị xoá khi đăng xuất (NotificationProvider.clearAll(), xem settings_screen.dart),
      // nên đăng nhập lại sẽ nạp lại y hệt các thông báo cũ từ /inbox nhưng luôn mặc định isRead:
      // false vì thiếu field này — hiện y hệt như chưa từng đọc dù đã đọc trước đó.
      const isRead = (n.readBy || []).some(
        (item) => item.userId?.toString() === userIdStr
      );
      return {
        id: n._id.toString(),
        title: n.title,
        body: n.body,
        type: typeMap[n.type] ?? 'system',
        createdAt: (n.sentAt || n.createdAt).toISOString(),
        articleId,
        category: article?.category || n.meta?.category || '',
        imageUrl: isSystem ? null : (n.meta?.imageUrl || article?.image_url || null),
        isRead,
      };
    });

    res.json({ success: true, notifications });
  } catch (err) {
    console.error('Inbox error:', err);
    res.status(500).json({ error: 'Lỗi lấy thông báo' });
  }
});

// POST /api/notifications/read/:id — user marks a server notification as read (increments readCount)
router.post('/read/:id', authMiddleware, async (req, res) => {
  try {
    const notification = await AdminNotification.findById(req.params.id);
    if (!notification) return res.status(404).json({ error: 'Không tìm thấy thông báo' });

    const userId = req.userId;
    const alreadyRead = (notification.readBy || []).some(
      (item) => item.userId?.toString() === userId?.toString()
    );

    if (!alreadyRead) {
      notification.readBy.push({ userId, readAt: new Date() });
      notification.readCount = notification.readBy.length;
      await notification.save();
    }

    res.json({
      success: true,
      readCount: notification.readCount,
      targetCount: notification.targetCount,
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi cập nhật' });
  }
});

module.exports = router;
