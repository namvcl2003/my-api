// models/Feedback.js
const mongoose = require('mongoose');

const feedbackSchema = new mongoose.Schema(
  {
    ticketId: {
      type: String,
      unique: true,
      default: () =>
        'TK-' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase(),
    },
    type: {
      type: String,
      enum: ['bug', 'feature', 'content', 'other'],
      default: 'other',
    },
    subject: { type: String, required: true, trim: true, maxlength: 200 },
    message: { type: String, required: true, trim: true, maxlength: 5000 },
    contactEmail: { type: String, trim: true, default: '' },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    userName: { type: String, default: 'Ẩn danh' },
    appVersion: { type: String, default: '' },
    platform: { type: String, default: '' },
    status: {
      type: String,
      enum: ['new', 'read', 'in_progress', 'resolved', 'closed'],
      default: 'new',
    },
    // BTV tự gắn mức ưu tiên khi triage (không tự suy luận từ type — 'bug' hay 'content' đều có
    // thể khẩn cấp hoặc không tuỳ nội dung cụ thể, phải do người đọc).
    priority: {
      type: String,
      enum: ['low', 'medium', 'high'],
      default: 'medium',
    },
    // Set khi phản hồi gửi từ nút "Báo lỗi" trên trang chi tiết bài viết (article_detail_screen.dart)
    // — cho phép BTV bấm thẳng tới bài viết đang bị báo cáo thay vì phải tự tìm theo tiêu đề nhắc
    // trong message. null với phản hồi chung (Trợ giúp & Hỗ trợ) không gắn với bài viết cụ thể nào.
    articleId: { type: mongoose.Schema.Types.ObjectId, ref: 'Article', default: null },
    adminNote: { type: String, default: '' },
    adminReply: { type: String, default: '' },
    repliedAt: { type: Date, default: null },
    repliedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rating: { type: Number, min: 1, max: 5, default: null },
  },
  { timestamps: true }
);

feedbackSchema.index({ status: 1, createdAt: -1 });
feedbackSchema.index({ userId: 1 });
feedbackSchema.index({ type: 1 });
feedbackSchema.index({ articleId: 1 });

module.exports = mongoose.model('Feedback', feedbackSchema);
