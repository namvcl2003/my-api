// models/SystemAlertAck.js
// Lưu trạng thái "đã xác nhận" cho các cảnh báo hệ thống dạng tổng hợp (synthetic alerts).
// Khớp theo alertKey + message hiện tại: nếu điều kiện đổi (vd. số lỗi tăng thêm) thì message
// khác đi, ack cũ không còn khớp nữa và cảnh báo tự động hiện lại như một sự cố mới.
const mongoose = require('mongoose');

const systemAlertAckSchema = new mongoose.Schema({
  alertKey: { type: String, required: true, index: true },
  message: { type: String, required: true },
  acknowledgedAt: { type: Date, default: Date.now },
  acknowledgedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
});

systemAlertAckSchema.index({ alertKey: 1, message: 1 });

module.exports = mongoose.model('SystemAlertAck', systemAlertAckSchema);
