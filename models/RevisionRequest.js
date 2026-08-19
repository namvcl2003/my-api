// models/RevisionRequest.js — TBT yêu cầu BTV chỉnh sửa lại 1 bài viết cụ thể, kèm hạn chót, rồi
// BTV gửi lại để TBT duyệt/xuất bản. Khác assigned_to (Article) — cái đó là giao 1 bài ĐANG CHỜ
// DUYỆT cho ai xử lý, không có hướng dẫn/hạn chót/vòng gửi lại. Cũng khác correction_history/
// edit_history (Article) — 2 field đó chỉ ghi lại thụ động sau khi đã sửa xong, không phải lời
// yêu cầu chủ động trước khi BTV bắt tay vào sửa. Vì vậy tách hẳn thành 1 collection riêng, có
// vòng đời (status) và lịch sử trao đổi (thread) của chính nó — không gắn thêm field vào Article.
const mongoose = require('mongoose');

const revisionRequestSchema = new mongoose.Schema({
  article_id: { type: String, required: true, index: true },
  article_title: { type: String, trim: true }, // chụp lại tại thời điểm tạo — bài có thể bị sửa/xoá sau đó
  requested_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  assigned_to: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  instructions: { type: String, required: true, trim: true, maxlength: 2000 },
  deadline: { type: Date, required: true },
  status: {
    type: String,
    enum: ['open', 'submitted', 'approved', 'cancelled'],
    default: 'open',
    index: true,
  },
  // Lịch sử qua lại — mỗi vòng "gửi lại" / "cần sửa thêm" thêm 1 phần tử, cùng mẫu với
  // Article.edit_history (ai, khi nào, ghi chú gì) để màn chi tiết dựng lại toàn bộ luồng trao đổi.
  thread: {
    type: [{
      action: { type: String, enum: ['create', 'submit', 'request_changes', 'approve', 'cancel'], required: true },
      note: { type: String, trim: true, maxlength: 2000 },
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      at: { type: Date, default: Date.now },
    }],
    default: [],
  },
}, { timestamps: true });

revisionRequestSchema.index({ status: 1, deadline: 1 });
revisionRequestSchema.index({ assigned_to: 1, status: 1, createdAt: -1 });
revisionRequestSchema.index({ article_id: 1, createdAt: -1 });

module.exports = mongoose.model('RevisionRequest', revisionRequestSchema);
