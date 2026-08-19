// models/Message.js — Tin nhắn chat nội bộ (thuộc 1 Conversation — phòng chung hoặc nhắn riêng).
// Không kiểm duyệt nội dung như ArticleComment (đây là công cụ nội bộ nhân sự biên tập, không
// phải nội dung công khai) — chỉ validate độ dài/không rỗng ở tầng schema + route.
const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema(
  {
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
      index: true,
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    content: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 2000,
    },
  },
  {
    timestamps: true,
    collection: 'chat_messages',
  }
);

// Đúng truy vấn polling: tin nhắn của 1 hội thoại, mới hơn mốc "since", sắp theo thời gian.
messageSchema.index({ conversationId: 1, createdAt: 1 });

module.exports = mongoose.model('Message', messageSchema);
