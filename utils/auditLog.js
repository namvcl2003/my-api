// utils/auditLog.js — ghi audit log dùng chung cho mọi route mutate dữ liệu quan trọng. Trước đây
// hàm này sống trong routes/admin.js và nuốt mọi lỗi ghi bằng `catch (_) {}` — nếu `action` không
// khớp enum của models/AuditLog.js (Mongoose validation lỗi), bản ghi biến mất hoàn toàn, không
// log, không cảnh báo. ~36% lời gọi log() từng bị rơi rớt kiểu này mà không ai biết. Giờ lỗi ghi
// audit log được in ra console.error để không còn im lặng.
const AuditLog = require('../models/AuditLog');

async function log(req, action, targetType, targetId, details) {
  try {
    await AuditLog.create({
      userId: req.user?._id,
      userEmail: req.user?.email,
      action,
      targetType,
      targetId: targetId?.toString(),
      details,
      ip: req.ip,
    });
  } catch (err) {
    console.error('[auditLog] failed to persist:', action, '—', err.message);
  }
}

module.exports = { log };
