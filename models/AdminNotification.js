// models/AdminNotification.js — push notifications sent by admin
const mongoose = require('mongoose');

const adminNotificationSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true },
  body: { type: String, required: true, trim: true },
  type: {
    type: String,
    // 'escalation': BTV chuyển bài lên cấp cao duyệt (routes/admin.js POST /moderation/:id/escalate)
    // — luôn dùng kèm targetUsers (chief_editor/admin), không bao giờ audience='all'.
    // 'revision_request': TBT yêu cầu BTV chỉnh sửa bài / BTV gửi lại để TBT duyệt (routes/admin/
    // revisionRequests.js) — cũng luôn nhắm đúng 1 người qua targetUsers. Đây là nơi DUY NHẤT TBT
    // giao việc cho BTV — đã bỏ hẳn kiểu 'assignment' (giao việc đơn giản qua Kiểm duyệt, không có
    // tiến độ) từng có trước đây, xem routes/admin/moderation.js.
    enum: [
      'breaking', 'update', 'promotion', 'system', 'escalation', 'revision_request',
    ],
    default: 'update',
  },
  audience: {
    type: String,
    enum: ['all', 'category', 'role', 'active', 'inactive', 'premium'],
    default: 'all',
  },
  // Giá trị cụ thể đi kèm audience='category' (tên danh mục, vd "Thời sự") hoặc audience='role'
  // (tên role, vd "moderator") — trước đây audience='category'/'role' không đi kèm giá trị cụ
  // thể nào, nên buildAudienceQuery() không có gì để lọc và âm thầm gửi cho MỌI user đang hoạt
  // động thay vì đúng danh mục/vai trò đã chọn. Xem services/pushNotificationService.js.
  audienceValue: { type: String, trim: true, default: '' },
  scheduledAt: { type: Date },
  sentAt: { type: Date },
  status: {
    type: String,
    enum: ['draft', 'scheduled', 'sent', 'failed'],
    default: 'draft',
  },
  targetCount: { type: Number, default: 0 },
  readCount: { type: Number, default: 0 },
  readBy: [{
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    readAt: { type: Date, default: Date.now },
  }],
  targetUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  articleId: { type: String, trim: true, default: null },
  meta: { type: mongoose.Schema.Types.Mixed, default: {} },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

adminNotificationSchema.index({ status: 1, createdAt: -1 });
adminNotificationSchema.index({ _id: 1, 'readBy.userId': 1 });
adminNotificationSchema.index({ status: 1, sentAt: -1, targetUsers: 1 });
adminNotificationSchema.index({ 'meta.digest': 1, articleId: 1, sentAt: -1 });

module.exports = mongoose.model('AdminNotification', adminNotificationSchema);
