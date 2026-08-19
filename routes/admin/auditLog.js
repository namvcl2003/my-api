// routes/admin/auditLog.js — Trình xem nhật ký audit (GET /api/admin/audit-log), chỉ đọc. Tách từ
// routes/admin.js. Đặt tên khác utils/auditLog.js (helper ghi log) để tránh nhầm route file với
// helper module.
const express = require('express');
const router = express.Router();

const AuditLog = require('../../models/AuditLog');
const { systemAdminAccess } = require('../../middleware/roleGates');
const { escapeRegex } = require('./_lib/text');
const { localDateString, relativeTimeVi } = require('./_lib/format');

// GET /api/admin/audit-log
router.get('/audit-log', systemAdminAccess, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 30));
    const skip = (page - 1) * limit;
    const filter = {};
    if (req.query.action) filter.action = req.query.action;
    if (req.query.actionGroup) {
      const groups = {
        CREATE: [/\.create$/, /^user\.create$/],
        UPDATE: [/\.update$/, /role_change$/, /toggle$/, /merge$/, /bulk_status$/, /schedule\.update$/],
        DELETE: [/\.delete$/, /bulk_delete$/],
        MODERATION: [/approve$/, /reject$/, /escalate$/],
        SYSTEM: [/^crawler\./, /^nlp\./, /^settings\./, /^alerts\./],
        USER: [/^user\./],
      };
      const patterns = groups[String(req.query.actionGroup).toUpperCase()];
      if (patterns) filter.$or = patterns.map((pattern) => ({ action: pattern }));
    }
    if (req.query.userId) filter.userId = req.query.userId;
    if (req.query.user) filter.userEmail = { $regex: escapeRegex(req.query.user), $options: 'i' };
    if (req.query.targetType) filter.targetType = req.query.targetType;
    if (req.query.search) {
      const rx = { $regex: escapeRegex(req.query.search), $options: 'i' };
      filter.$and = [
        ...(filter.$and || []),
        { $or: [{ action: rx }, { targetType: rx }, { targetId: rx }, { userEmail: rx }, { 'details.title': rx }, { 'details.email': rx }, { 'details.name': rx }] },
      ];
    }
    if (req.query.dateFrom || req.query.dateTo) {
      filter.createdAt = {};
      if (req.query.dateFrom) filter.createdAt.$gte = new Date(req.query.dateFrom);
      if (req.query.dateTo) {
        const to = new Date(req.query.dateTo);
        to.setHours(23, 59, 59, 999);
        filter.createdAt.$lte = to;
      }
    }

    const today = new Date(); today.setHours(0, 0, 0, 0);
    const [logs, total, todayTotal, groupStats, targetStats, userStats] = await Promise.all([
      AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit)
        .populate('userId', 'email name role')
        .lean(),
      AuditLog.countDocuments(filter),
      AuditLog.countDocuments({ createdAt: { $gte: today } }),
      AuditLog.aggregate([
        { $match: filter },
        { $group: { _id: '$action', count: { $sum: 1 } } },
      ]),
      AuditLog.aggregate([
        { $match: filter },
        { $group: { _id: '$targetType', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 8 },
      ]),
      AuditLog.aggregate([
        { $match: filter },
        { $group: { _id: '$userEmail', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 8 },
      ]),
    ]);

    function actionGroup(action) {
      if (/^user\./.test(action)) return 'USER';
      if (/approve$|reject$|escalate$/.test(action)) return 'MODERATION';
      if (/\.create$/.test(action)) return 'CREATE';
      if (/\.delete$|bulk_delete$/.test(action)) return 'DELETE';
      if (/^crawler\.|^nlp\.|^settings\.|^alerts\./.test(action)) return 'SYSTEM';
      return 'UPDATE';
    }

    function actionStatus(action) {
      if (/delete$|reject$|lock$/.test(action)) return 'warning';
      return 'success';
    }

    function detailText(item) {
      const details = item.details || {};
      if (typeof details === 'string') return details;
      const pairs = Object.entries(details)
        .filter(([, value]) => value !== undefined && value !== null && value !== '')
        .slice(0, 6)
        .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`);
      return pairs.join(' | ') || 'Không có chi tiết bổ sung';
    }

    function fmtLog(item) {
      const createdAt = item.createdAt ? new Date(item.createdAt) : null;
      const userDoc = item.userId && typeof item.userId === 'object' ? item.userId : null;
      const user = userDoc?.email || item.userEmail || 'system';
      const target = [item.targetType, item.targetId].filter(Boolean).join(' #') || item.targetType || 'System';
      const group = actionGroup(item.action);
      return {
        _id: item._id,
        createdAt: item.createdAt,
        date: localDateString(createdAt),
        time: createdAt ? createdAt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '--',
        relativeTime: relativeTimeVi(createdAt),
        user,
        userName: userDoc?.name || user,
        userRole: userDoc?.role || '',
        userId: userDoc?._id || item.userId,
        action: item.action,
        actionGroup: group,
        target,
        targetType: item.targetType || '',
        targetId: item.targetId || '',
        ip: item.ip || '',
        details: detailText(item),
        rawDetails: item.details || {},
        status: actionStatus(item.action),
      };
    }

    const grouped = {};
    for (const row of groupStats) {
      const group = actionGroup(row._id || '');
      grouped[group] = (grouped[group] || 0) + row.count;
    }

    res.json({
      logs: logs.map(fmtLog),
      total,
      page,
      hasMore: page * limit < total,
      stats: {
        total,
        todayTotal,
        adminActions: total - (grouped.SYSTEM || 0),
        systemActions: grouped.SYSTEM || 0,
        warnings: grouped.DELETE || 0,
        byActionGroup: grouped,
        byTargetType: targetStats.map((item) => ({ targetType: item._id || 'unknown', count: item.count })),
        byUser: userStats.map((item) => ({ user: item._id || 'system', count: item.count })),
      },
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy audit log', message: err.message });
  }
});

module.exports = router;
