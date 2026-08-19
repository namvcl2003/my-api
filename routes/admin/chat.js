// routes/admin/chat.js — Chat nội bộ nhân sự biên tập: 1 phòng chung (singleton, type 'team') +
// nhắn riêng 1-1 (type 'direct'). Cập nhật qua polling (client tự gọi lại định kỳ với ?since=),
// không dùng WebSocket — khớp hạ tầng REST thuần hiện có của toàn hệ thống.
const express = require('express');
const router = express.Router();

const Conversation = require('../../models/Conversation');
const Message = require('../../models/Message');
const ChatReadState = require('../../models/ChatReadState');
const User = require('../../models/User');
const { staffAccess } = require('../../middleware/roleGates');

// Đúng danh sách role tạo nên staffAccess (middleware/roleGates.js) — dùng để lọc "nhân sự biên
// tập" khi liệt kê người có thể bắt đầu chat riêng. Không export sẵn dạng mảng thô từ
// roleGates.js nên khai báo lại đúng y hệt ở đây.
const STAFF_ROLES = ['admin', 'editor_in_chief', 'chief_editor', 'moderator'];

router.use(staffAccess);

function fmtMessage(msg, currentUserId) {
  const obj = msg.toObject ? msg.toObject() : msg;
  const sender = obj.senderId && typeof obj.senderId === 'object' ? obj.senderId : null;
  return {
    _id: obj._id.toString(),
    conversationId: obj.conversationId.toString(),
    content: obj.content,
    senderId: sender ? sender._id.toString() : obj.senderId?.toString(),
    senderName: sender?.name || 'Người dùng',
    senderAvatar: sender?.avatar || null,
    isMine: String(sender ? sender._id : obj.senderId) === String(currentUserId),
    createdAt: obj.createdAt,
  };
}

async function findOrCreateTeamConversation() {
  let conversation = await Conversation.findOne({ type: 'team' });
  if (!conversation) {
    conversation = await Conversation.create({ type: 'team' });
  }
  return conversation;
}

async function unreadCountFor(userId, conversationId, lastMessageAt) {
  if (!lastMessageAt) return 0;
  const readState = await ChatReadState.findOne({ userId, conversationId }).lean();
  const since = readState?.lastReadAt || new Date(0);
  return Message.countDocuments({ conversationId, createdAt: { $gt: since }, senderId: { $ne: userId } });
}

// GET /api/admin/chat/team/messages?since=&limit=50
router.get('/chat/team/messages', async (req, res) => {
  try {
    const conversation = await findOrCreateTeamConversation();
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 50));
    const filter = { conversationId: conversation._id };
    if (req.query.since) filter.createdAt = { $gt: new Date(req.query.since) };

    const messages = await Message.find(filter)
      .sort({ createdAt: 1 })
      .limit(limit)
      .populate('senderId', 'name avatar')
      .lean();

    res.json({
      conversationId: conversation._id.toString(),
      messages: messages.map((m) => fmtMessage(m, req.user._id)),
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy tin nhắn phòng chung', message: err.message });
  }
});

// POST /api/admin/chat/team/messages
router.post('/chat/team/messages', async (req, res) => {
  try {
    const content = String(req.body?.content || '').trim();
    if (!content) return res.status(400).json({ error: 'Nội dung tin nhắn không được để trống' });

    const conversation = await findOrCreateTeamConversation();
    const message = await Message.create({
      conversationId: conversation._id,
      senderId: req.user._id,
      content,
    });
    await Conversation.findByIdAndUpdate(conversation._id, {
      lastMessageAt: message.createdAt,
      lastMessagePreview: content.slice(0, 200),
    });
    await message.populate('senderId', 'name avatar');

    res.status(201).json({ message: fmtMessage(message, req.user._id) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi gửi tin nhắn', message: err.message });
  }
});

// GET /api/admin/chat/conversations — danh sách hội thoại riêng của user hiện tại
router.get('/chat/conversations', async (req, res) => {
  try {
    const conversations = await Conversation.find({
      type: 'direct',
      participants: req.user._id,
    })
      .sort({ lastMessageAt: -1 })
      .populate('participants', 'name avatar role')
      .lean();

    const items = await Promise.all(
      conversations.map(async (c) => {
        const other = (c.participants || []).find(
          (p) => String(p._id) !== String(req.user._id)
        );
        const unread = await unreadCountFor(req.user._id, c._id, c.lastMessageAt);
        return {
          _id: c._id.toString(),
          otherUser: other
            ? { _id: other._id.toString(), name: other.name, avatar: other.avatar || null, role: other.role }
            : null,
          lastMessagePreview: c.lastMessagePreview || '',
          lastMessageAt: c.lastMessageAt || null,
          unreadCount: unread,
        };
      })
    );

    res.json({ conversations: items });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy danh sách hội thoại', message: err.message });
  }
});

// POST /api/admin/chat/conversations — bắt đầu (hoặc lấy lại) hội thoại riêng với 1 nhân sự khác
router.post('/chat/conversations', async (req, res) => {
  try {
    const targetUserId = req.body?.targetUserId;
    if (!targetUserId) return res.status(400).json({ error: 'Thiếu targetUserId' });
    if (String(targetUserId) === String(req.user._id)) {
      return res.status(400).json({ error: 'Không thể tự chat với chính mình' });
    }

    const target = await User.findById(targetUserId).select('role name avatar').lean();
    if (!target || !STAFF_ROLES.includes(target.role)) {
      return res.status(404).json({ error: 'Không tìm thấy nhân sự biên tập này' });
    }

    // Idempotent — 2 người chỉ có đúng 1 hội thoại riêng, tìm lại nếu đã tồn tại thay vì tạo trùng.
    let conversation = await Conversation.findOne({
      type: 'direct',
      participants: { $all: [req.user._id, targetUserId], $size: 2 },
    });
    if (!conversation) {
      conversation = await Conversation.create({
        type: 'direct',
        participants: [req.user._id, targetUserId],
      });
    }

    res.status(201).json({
      conversation: {
        _id: conversation._id.toString(),
        otherUser: { _id: target._id.toString(), name: target.name, avatar: target.avatar || null, role: target.role },
      },
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi tạo hội thoại', message: err.message });
  }
});

// GET /api/admin/chat/conversations/:id/messages?since=&limit=50
router.get('/chat/conversations/:id/messages', async (req, res) => {
  try {
    const conversation = await Conversation.findOne({
      _id: req.params.id,
      type: 'direct',
      participants: req.user._id,
    });
    if (!conversation) return res.status(404).json({ error: 'Không tìm thấy hội thoại' });

    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 50));
    const filter = { conversationId: conversation._id };
    if (req.query.since) filter.createdAt = { $gt: new Date(req.query.since) };

    const messages = await Message.find(filter)
      .sort({ createdAt: 1 })
      .limit(limit)
      .populate('senderId', 'name avatar')
      .lean();

    res.json({ messages: messages.map((m) => fmtMessage(m, req.user._id)) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy tin nhắn', message: err.message });
  }
});

// POST /api/admin/chat/conversations/:id/messages
router.post('/chat/conversations/:id/messages', async (req, res) => {
  try {
    const content = String(req.body?.content || '').trim();
    if (!content) return res.status(400).json({ error: 'Nội dung tin nhắn không được để trống' });

    const conversation = await Conversation.findOne({
      _id: req.params.id,
      type: 'direct',
      participants: req.user._id,
    });
    if (!conversation) return res.status(404).json({ error: 'Không tìm thấy hội thoại' });

    const message = await Message.create({
      conversationId: conversation._id,
      senderId: req.user._id,
      content,
    });
    await Conversation.findByIdAndUpdate(conversation._id, {
      lastMessageAt: message.createdAt,
      lastMessagePreview: content.slice(0, 200),
    });
    await message.populate('senderId', 'name avatar');

    res.status(201).json({ message: fmtMessage(message, req.user._id) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi gửi tin nhắn', message: err.message });
  }
});

// POST /api/admin/chat/read — body { conversationId } — nhận cả id phòng chung lẫn hội thoại riêng
router.post('/chat/read', async (req, res) => {
  try {
    const conversationId = req.body?.conversationId;
    if (!conversationId) return res.status(400).json({ error: 'Thiếu conversationId' });

    const conversation = await Conversation.findOne({
      _id: conversationId,
      $or: [{ type: 'team' }, { type: 'direct', participants: req.user._id }],
    });
    if (!conversation) return res.status(404).json({ error: 'Không tìm thấy hội thoại' });

    await ChatReadState.findOneAndUpdate(
      { userId: req.user._id, conversationId },
      { lastReadAt: new Date() },
      { upsert: true }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi đánh dấu đã đọc', message: err.message });
  }
});

// GET /api/admin/chat/unread-summary — tổng số tin chưa đọc (phòng chung + mọi hội thoại riêng)
router.get('/chat/unread-summary', async (req, res) => {
  try {
    const team = await Conversation.findOne({ type: 'team' }).lean();
    const directs = await Conversation.find({ type: 'direct', participants: req.user._id }).lean();

    let total = 0;
    if (team) total += await unreadCountFor(req.user._id, team._id, team.lastMessageAt);
    for (const c of directs) {
      total += await unreadCountFor(req.user._id, c._id, c.lastMessageAt);
    }

    res.json({ totalUnread: total });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy số tin chưa đọc', message: err.message });
  }
});

// GET /api/admin/chat/staff — danh sách nhân sự biên tập khác để bắt đầu chat riêng
router.get('/chat/staff', async (req, res) => {
  try {
    const staff = await User.find({
      role: { $in: STAFF_ROLES },
      _id: { $ne: req.user._id },
      isActive: { $ne: false },
    })
      .select('name email avatar role')
      .sort({ name: 1 })
      .lean();

    res.json({ staff: staff.map((u) => ({ ...u, _id: u._id.toString() })) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy danh sách nhân sự', message: err.message });
  }
});

module.exports = router;
