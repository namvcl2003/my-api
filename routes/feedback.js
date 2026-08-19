// routes/feedback.js
const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Feedback = require('../models/Feedback');
const { authMiddleware, optionalAuth } = require('../middleware/auth');

// POST /api/feedback — gửi phản hồi (không bắt buộc đăng nhập)
router.post('/', optionalAuth, async (req, res) => {
  try {
    const { type, subject, message, contactEmail, appVersion, platform, rating, articleId } = req.body;

    if (!subject?.trim() || !message?.trim()) {
      return res.status(400).json({ error: 'Tiêu đề và nội dung không được để trống' });
    }

    const feedback = await Feedback.create({
      type: type || 'other',
      subject: subject.trim(),
      message: message.trim(),
      contactEmail: contactEmail?.trim() || '',
      userId: req.user?._id || null,
      userName: req.user?.name || 'Ẩn danh',
      appVersion: appVersion || '',
      platform: platform || '',
      rating: rating || null,
      // Gửi kèm từ nút "Báo lỗi" trên trang chi tiết bài viết — bỏ qua âm thầm nếu không phải
      // ObjectId hợp lệ thay vì trả lỗi 500, vì đây chỉ là metadata phụ trợ cho BTV, không nên
      // chặn việc ghi nhận phản hồi chỉ vì field này sai định dạng.
      articleId: articleId && mongoose.isValidObjectId(articleId) ? articleId : null,
    });

    res.status(201).json({
      success: true,
      ticketId: feedback.ticketId,
      message: 'Phản hồi đã được ghi nhận',
    });
  } catch (err) {
    console.error('Submit feedback error:', err);
    res.status(500).json({ error: 'Lỗi khi gửi phản hồi' });
  }
});

// GET /api/feedback/my — lấy phản hồi của user hiện tại
router.get('/my', authMiddleware, async (req, res) => {
  try {
    const items = await Feedback.find({ userId: req.userId })
      .select('ticketId type subject status createdAt adminNote')
      .sort({ createdAt: -1 })
      .limit(20);
    res.json({ feedback: items });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi khi lấy phản hồi' });
  }
});

module.exports = router;
