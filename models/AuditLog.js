// models/AuditLog.js
const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  userEmail: { type: String },
  action: {
    type: String,
    required: true,
    // Trước đây danh sách này lệch với chuỗi action thực tế truyền vào log() ở nhiều nơi — vì
    // enum là closed set và log() nuốt lỗi validation, ~1/3 lời gọi "tưởng đã log" thực ra rớt
    // âm thầm. Danh sách dưới đây đã đối chiếu trực tiếp với từng lời gọi `log(req, '...')` trong
    // routes/admin.js (kể cả nhánh ternary/template string) — không chỉ theo suy đoán.
    enum: [
      'article.create', 'article.update', 'article.delete', 'article.approve', 'article.reject', 'article.escalate',
      'article.bulk_delete', 'article.bulk_nlp', 'article.bulk_status',
      'article.draft_create', 'article.submit', 'article.correct',
      'article.unpublish', 'article.republish', 'article.schedule', 'article.cancel_schedule',
      'article.assign', 'article.unassign', 'article.breaking_news.update', 'article.nlp_trigger',
      'homepage.article.update',
      'comment.hide', 'comment.restore', 'comment.delete',
      'user.create', 'user.role_change', 'user.lock', 'user.unlock', 'user.reset_password',
      'source.create', 'source.update', 'source.delete', 'source.toggle', 'source.test_run',
      'cluster.create', 'cluster.update', 'cluster.delete', 'cluster.bulkArchive', 'cluster.bulkDelete',
      'duplicate.merge', 'duplicate.split',
      'feedback.update', 'feedback.delete',
      'settings.update', 'alerts.update', 'alert.acknowledge',
      'crawler.schedule.update', 'crawler.trigger', 'crawler.stop', 'crawler.restart', 'crawler.retryErrors',
      'nlp.stop', 'nlp.run', 'nlp.retry_errors',
      'tag.create', 'tag.update', 'tag.merge', 'tag.delete', 'tag.bulkDelete',
      'category.create', 'category.update', 'category.delete',
      'notification.create', 'notification.send', 'notification.read', 'notification.delete', 'notification.digest',
      'image.upload', 'image.delete',
      'reports.semantic_search.evaluate',
      'revision_request.create', 'revision_request.submit', 'revision_request.approve',
      'revision_request.request_changes', 'revision_request.cancel',
    ],
  },
  targetType: { type: String },
  targetId: { type: String },
  details: { type: mongoose.Schema.Types.Mixed },
  ip: { type: String },
}, { timestamps: true });

auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ userId: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model('AuditLog', auditLogSchema);
