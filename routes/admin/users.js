// routes/admin/users.js — Quản lý người dùng (GET /users, POST /users, PATCH /users/:id/role,
// PATCH /users/:id/lock, POST /users/:id/reset-password). Tách từ routes/admin.js.
const express = require('express');
const router = express.Router();
const crypto = require('crypto');

const User = require('../../models/User');
const Article = require('../../models/Article');
const Bookmark = require('../../models/Bookmark');
const ReadingHistory = require('../../models/ReadingHistory');
const Feedback = require('../../models/Feedback');
const ArticleComment = require('../../models/ArticleComment');
const RecommendationEvent = require('../../models/RecommendationEvent');
const AuditLog = require('../../models/AuditLog');
const { staffAccess, systemAdminAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const { escapeRegex } = require('./_lib/text');
const { localDateString, localDateTimeVi, relativeTimeVi } = require('./_lib/format');

// GET /api/admin/users
router.get('/users', staffAccess, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    const filter = {};
    if (req.query.role) filter.role = req.query.role;
    if (req.query.status === 'locked') filter.locked = true;
    if (req.query.status === 'active') {
      filter.locked = { $ne: true };
      filter.isActive = { $ne: false };
    }
    if (req.query.status === 'disabled') filter.isActive = false;
    if (req.query.search) {
      const searchRx = escapeRegex(req.query.search);
      filter.$or = [
        { email: { $regex: searchRx, $options: 'i' } },
        { name: { $regex: searchRx, $options: 'i' } },
      ];
    }

    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const [users, total, totalAll, activeCount, newThisWeek, suspendedCount] = await Promise.all([
      User.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit)
        .select('_id name email role locked isActive isVerified provider avatar createdAt updatedAt stats'),
      User.countDocuments(filter),
      User.countDocuments(),
      User.countDocuments({ isActive: { $ne: false }, locked: { $ne: true } }),
      User.countDocuments({ createdAt: { $gte: sevenDaysAgo } }),
      User.countDocuments({ locked: true }),
    ]);

    const userIds = users.map((user) => user._id);
    const userIdStrings = userIds.map((id) => id.toString());
    const [articleCounts, bookmarkCounts, readingCounts, feedbackCounts, commentCounts, eventCounts, recentAudit] = await Promise.all([
      Article.aggregate([
        { $match: { $or: [{ submitted_by: { $in: userIds } }, { created_by: { $in: userIds } }] } },
        { $group: { _id: { $ifNull: ['$submitted_by', '$created_by'] }, count: { $sum: 1 } } },
      ]),
      Bookmark.aggregate([
        { $match: { userId: { $in: userIds } } },
        { $group: { _id: '$userId', count: { $sum: 1 } } },
      ]),
      ReadingHistory.aggregate([
        { $match: { userId: { $in: userIds } } },
        { $group: { _id: '$userId', count: { $sum: 1 }, totalTimeSpent: { $sum: '$timeSpent' } } },
      ]),
      Feedback.aggregate([
        { $match: { userId: { $in: userIds } } },
        { $group: { _id: '$userId', count: { $sum: 1 } } },
      ]),
      ArticleComment.aggregate([
        { $match: { userId: { $in: userIds }, status: { $ne: 'deleted' } } },
        { $group: { _id: '$userId', count: { $sum: 1 } } },
      ]),
      RecommendationEvent.aggregate([
        { $match: { userId: { $in: userIds } } },
        { $group: { _id: '$userId', count: { $sum: 1 }, lastEventAt: { $max: '$occurredAt' } } },
      ]),
      AuditLog.find({ userId: { $in: userIds } })
        .sort({ createdAt: -1 })
        .limit(Math.max(50, users.length * 3))
        .select('userId action createdAt targetType')
        .lean(),
    ]);

    const toCountMap = (rows, field = 'count') => new Map(rows.map((row) => [row._id?.toString(), row[field] || 0]));
    const articleMap = toCountMap(articleCounts);
    const bookmarkMap = toCountMap(bookmarkCounts);
    const readingMap = toCountMap(readingCounts);
    const readingTimeMap = toCountMap(readingCounts, 'totalTimeSpent');
    const feedbackMap = toCountMap(feedbackCounts);
    const commentMap = toCountMap(commentCounts);
    const eventMap = toCountMap(eventCounts);
    const eventLastMap = new Map(eventCounts.map((row) => [row._id?.toString(), row.lastEventAt]));
    const auditByUser = new Map();
    for (const item of recentAudit) {
      const key = item.userId?.toString();
      if (!key) continue;
      if (!auditByUser.has(key)) auditByUser.set(key, []);
      if (auditByUser.get(key).length < 5) {
        auditByUser.get(key).push({
          action: item.action,
          time: relativeTimeVi(item.createdAt),
        });
      }
    }

    const normalizedUsers = users.map((user) => {
      const id = user._id.toString();
      const lastActiveAt = eventLastMap.get(id) || user.stats?.lastActiveAt || user.updatedAt;
      return {
        _id: id,
        name: user.name,
        email: user.email,
        role: user.role,
        locked: user.locked === true,
        isActive: user.isActive !== false,
        isVerified: user.isVerified === true,
        provider: user.provider || 'local',
        avatar: user.avatar || null,
        status: user.locked ? 'locked' : (user.isActive === false ? 'disabled' : 'active'),
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
        joinDate: localDateString(user.createdAt),
        lastLogin: localDateTimeVi(lastActiveAt),
        lastActiveAt,
        articleCount: articleMap.get(id) || 0,
        bookmarkCount: bookmarkMap.get(id) || user.stats?.bookmarksCount || 0,
        readingCount: readingMap.get(id) || user.stats?.articlesRead || 0,
        commentCount: commentMap.get(id) || 0,
        reportCount: feedbackMap.get(id) || 0,
        eventCount: eventMap.get(id) || 0,
        totalReadingSeconds: readingTimeMap.get(id) || 0,
        activity: auditByUser.get(id) || [
          { action: 'Tài khoản được tạo', time: relativeTimeVi(user.createdAt) },
        ],
      };
    });

    res.json({
      users: normalizedUsers,
      total,
      page,
      hasMore: page * limit < total,
      stats: {
        total: totalAll,
        active: activeCount,
        newThisWeek,
        suspended: suspendedCount,
      },
      totalAll,
      activeCount,
      newThisWeek,
      suspendedCount,
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy danh sách người dùng', message: err.message });
  }
});

// POST /api/admin/users
router.post('/users', systemAdminAccess, async (req, res) => {
  try {
    const { name, email, password, role = 'user', isVerified = true } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Thiếu name, email hoặc password' });
    }
    if (!['user', 'moderator', 'chief_editor', 'editor_in_chief', 'admin'].includes(role)) {
      return res.status(400).json({ error: 'Role không hợp lệ' });
    }
    const user = await User.create({
      name,
      email,
      password,
      role,
      isVerified: isVerified === true,
      provider: 'local',
    });
    await log(req, 'user.create', 'User', user._id, { email: user.email, role: user.role });
    res.status(201).json({
      success: true,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        locked: user.locked,
        isActive: user.isActive,
        isVerified: user.isVerified,
        joinDate: localDateString(user.createdAt),
        lastLogin: localDateTimeVi(user.stats?.lastActiveAt || user.createdAt),
        articleCount: 0,
        bookmarkCount: 0,
        readingCount: 0,
        reportCount: 0,
        activity: [{ action: 'Tài khoản được tạo bởi admin', time: 'vừa xong' }],
      },
    });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'Email đã tồn tại' });
    res.status(500).json({ error: 'Lỗi tạo người dùng', message: err.message });
  }
});

// PATCH /api/admin/users/:id/role
router.patch('/users/:id/role', systemAdminAccess, async (req, res) => {
  try {
    const { role } = req.body;
    const validRoles = ['user', 'moderator', 'chief_editor', 'editor_in_chief', 'admin'];
    if (!validRoles.includes(role)) return res.status(400).json({ error: 'Role không hợp lệ' });
    if (req.params.id === req.user?._id?.toString() && role !== 'admin') {
      return res.status(400).json({ error: 'Không thể tự hạ quyền admin của chính mình' });
    }
    const user = await User.findByIdAndUpdate(req.params.id, { role }, { new: true });
    if (!user) return res.status(404).json({ error: 'Không tìm thấy người dùng' });
    await log(req, 'user.role_change', 'User', req.params.id, { role, email: user.email });
    res.json({
      success: true,
      user: {
        _id: user._id, name: user.name, email: user.email, role: user.role,
        locked: user.locked, isActive: user.isActive,
      },
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi đổi role' });
  }
});

// PATCH /api/admin/users/:id/lock
router.patch('/users/:id/lock', systemAdminAccess, async (req, res) => {
  try {
    const { locked } = req.body;
    const normalizedLocked = locked === true;
    if (req.params.id === req.user?._id?.toString() && normalizedLocked) {
      return res.status(400).json({ error: 'Không thể tự khóa tài khoản đang đăng nhập' });
    }
    const user = await User.findByIdAndUpdate(req.params.id, { locked: normalizedLocked }, { new: true });
    if (!user) return res.status(404).json({ error: 'Không tìm thấy người dùng' });
    await log(req, normalizedLocked ? 'user.lock' : 'user.unlock', 'User', req.params.id, { email: user.email });
    res.json({ success: true, user: { _id: user._id, name: user.name, email: user.email, role: user.role, locked: user.locked, isActive: user.isActive } });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi khóa/mở tài khoản' });
  }
});

// POST /api/admin/users/:id/reset-password
router.post('/users/:id/reset-password', systemAdminAccess, async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'Không tìm thấy người dùng' });
    const token = crypto.randomBytes(32).toString('hex');
    user.passwordResetToken = crypto.createHash('sha256').update(token).digest('hex');
    user.passwordResetExpires = new Date(Date.now() + 3600000);
    await user.save();
    await log(req, 'user.reset_password', 'User', req.params.id, { email: user.email });
    res.json({ success: true, message: `Link reset đã được tạo cho ${user.email}` });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi reset mật khẩu' });
  }
});

module.exports = router;
