// models/Conversation.js — Chat nội bộ nhân sự biên tập. 1 schema thống nhất cho cả 2 hình thức
// chat (tránh rẽ nhánh logic đọc/ghi khác nhau giữa 2 loại):
//   - type 'team': phòng chung — CHỈ 1 document duy nhất (singleton), tự tạo lười biếng ở lần
//     gọi API đầu tiên (xem routes/admin/chat.js). Không lưu participants — MỌI user staffAccess
//     đều truy cập được, kiểm tra ở tầng route chứ không phải DB.
//   - type 'direct': nhắn riêng 1-1 — participants LUÔN đúng 2 phần tử.
const mongoose = require('mongoose');

const conversationSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['team', 'direct'],
      required: true,
      index: true,
    },
    participants: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    lastMessageAt: {
      type: Date,
      index: true,
    },
    lastMessagePreview: {
      type: String,
      trim: true,
      maxlength: 200,
    },
  },
  {
    timestamps: true,
    collection: 'conversations',
  }
);

// Tra hội thoại riêng giữa 2 người cụ thể — dùng ở POST /chat/conversations để idempotent
// (không tạo trùng nếu đã có sẵn).
conversationSchema.index({ type: 1, participants: 1 });

module.exports = mongoose.model('Conversation', conversationSchema);
