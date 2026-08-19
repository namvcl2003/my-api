// models/ChatReadState.js — Theo dõi "đã đọc tới đâu" của từng user với từng Conversation (kể cả
// phòng chung) — dùng tính số tin chưa đọc mà không cần mảng readBy phình to trên từng Message.
const mongoose = require('mongoose');

const chatReadStateSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
    },
    lastReadAt: {
      type: Date,
      required: true,
    },
  },
  {
    timestamps: true,
    collection: 'chat_read_states',
  }
);

chatReadStateSchema.index({ userId: 1, conversationId: 1 }, { unique: true });

module.exports = mongoose.model('ChatReadState', chatReadStateSchema);
