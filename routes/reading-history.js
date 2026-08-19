// routes/reading-history.js - Reading History routes

const express = require('express');
const router = express.Router();
const ReadingHistory = require('../models/ReadingHistory');
const User = require('../models/User');
const { authMiddleware } = require('../middleware/auth');
const RecommendationEventService = require('../services/recommendationEventService');

// All routes require authentication
router.use(authMiddleware);

/**
 * @route   POST /api/reading-history
 * @desc    Create or update reading history
 * @access  Private
 */
router.post('/', async (req, res) => {
  try {
    const {
      articleId,
      articleData,
      readingProgress = 0,
      scrollPosition = 0,
      timeSpent = 0,
      device = 'unknown',
    } = req.body;

    if (!articleId) {
      return res.status(400).json({ error: 'Article ID là bắt buộc' });
    }

    const progressValue = Math.max(0, Math.min(100, Number(readingProgress) || 0));
    const scrollValue = Number(scrollPosition) || 0;
    const deltaSeconds = Math.max(0, Math.min(300, Number(timeSpent) || 0));

    // Try to find existing history
    let history = await ReadingHistory.findOne({
      userId: req.user._id,
      articleId,
    });

    if (history) {
      // Update existing record
      history.readingProgress = Math.max(history.readingProgress, progressValue);
      history.scrollPosition = scrollValue;
      history.timeSpent += deltaSeconds;
      history.lastReadAt = new Date();
      history.readCount++;
      history.device = device;

      // Update article data if provided
      if (articleData) {
        history.articleData = { ...history.articleData, ...articleData };
      }

      // Mark as completed if progress >= 90%
      if (progressValue >= 90 && !history.completedReading) {
        history.completedReading = true;
      }

      await history.save();
    } else {
      // Create new record
      history = new ReadingHistory({
        userId: req.user._id,
        articleId,
        articleData,
        readingProgress: progressValue,
        scrollPosition: scrollValue,
        timeSpent: deltaSeconds,
        device,
        completedReading: progressValue >= 90,
      });

      await history.save();

      // stats.articlesRead đếm số bài KHÁC NHAU đã đọc — chỉ tăng khi tạo record mới (giống hệt
      // cách stats.bookmarksCount được $inc trong routes/bookmarks.js), không tăng khi cùng 1 bài
      // được cập nhật tiến độ đọc nhiều lần.
      await User.findByIdAndUpdate(req.user._id, {
        $inc: { 'stats.articlesRead': 1 },
      });
    }

    RecommendationEventService.log({
      userId: req.user._id,
      articleId,
      eventType: history.completedReading ? 'read' : 'click',
      source: 'article_detail',
      recommendationModel: 'behavior_log',
      context: {
        category: history.articleData?.category,
        articleSource: history.articleData?.source
      },
      engagement: {
        dwellTimeSeconds: history.timeSpent,
        scrollDepth: history.readingProgress,
        completedReading: history.completedReading
      }
    });

    res.status(200).json({
      message: 'Lịch sử đọc đã được cập nhật',
      history,
    });
  } catch (error) {
    console.error('Create/Update reading history error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   GET /api/reading-history
 * @desc    Get user's reading history
 * @access  Private
 */
router.get('/', async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      completedOnly = false,
      startDate,
      endDate,
    } = req.query;

    const result = await ReadingHistory.getUserHistory(req.user._id, {
      page: parseInt(page),
      limit: parseInt(limit),
      completedOnly: completedOnly === 'true',
      startDate,
      endDate,
    });

    res.json(result);
  } catch (error) {
    console.error('Get reading history error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   GET /api/reading-history/stats
 * @desc    Get reading statistics
 * @access  Private
 */
router.get('/stats', async (req, res) => {
  try {
    const stats = await ReadingHistory.getUserStats(req.user._id);
    const streak = await ReadingHistory.getReadingStreak(req.user._id);

    res.json({
      ...stats,
      currentStreak: streak,
    });
  } catch (error) {
    console.error('Get reading stats error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   GET /api/reading-history/recent
 * @desc    Get recently read articles
 * @access  Private
 */
router.get('/recent', async (req, res) => {
  try {
    const { limit = 10 } = req.query;
    const recent = await ReadingHistory.getRecentlyRead(
      req.user._id,
      parseInt(limit)
    );

    res.json({ recent });
  } catch (error) {
    console.error('Get recent reading error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   GET /api/reading-history/:articleId
 * @desc    Get reading history for specific article
 * @access  Private
 */
router.get('/:articleId', async (req, res) => {
  try {
    const { articleId } = req.params;

    const history = await ReadingHistory.findOne({
      userId: req.user._id,
      articleId,
    });

    if (!history) {
      return res.status(404).json({ error: 'Không tìm thấy lịch sử đọc' });
    }

    res.json(history);
  } catch (error) {
    console.error('Get article reading history error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   PUT /api/reading-history/:articleId/progress
 * @desc    Update reading progress for article
 * @access  Private
 */
router.put('/:articleId/progress', async (req, res) => {
  try {
    const { articleId } = req.params;
    const { progress, scrollPosition, timeSpent = 0 } = req.body;

    if (progress === undefined) {
      return res.status(400).json({ error: 'Progress là bắt buộc' });
    }

    let history = await ReadingHistory.findOne({
      userId: req.user._id,
      articleId,
    });

    if (!history) {
      return res.status(404).json({ error: 'Không tìm thấy lịch sử đọc' });
    }

    await history.updateProgress(progress, scrollPosition, timeSpent);

    if (progress >= 90 || timeSpent >= 30) {
      RecommendationEventService.log({
        userId: req.user._id,
        articleId,
        eventType: progress >= 90 ? 'read' : 'click',
        source: 'article_detail',
        recommendationModel: 'behavior_log',
        engagement: {
          dwellTimeSeconds: history.timeSpent,
          scrollDepth: history.readingProgress,
          completedReading: history.completedReading
        }
      });
    }

    res.json({
      message: 'Cập nhật tiến độ đọc thành công',
      history,
    });
  } catch (error) {
    console.error('Update reading progress error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   DELETE /api/reading-history/:articleId
 * @desc    Delete specific reading history
 * @access  Private
 */
router.delete('/:articleId', async (req, res) => {
  try {
    const { articleId } = req.params;

    const result = await ReadingHistory.findOneAndDelete({
      userId: req.user._id,
      articleId,
    });

    if (!result) {
      return res.status(404).json({ error: 'Không tìm thấy lịch sử đọc' });
    }

    res.json({ message: 'Đã xóa lịch sử đọc' });
  } catch (error) {
    console.error('Delete reading history error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   DELETE /api/reading-history
 * @desc    Clear all reading history
 * @access  Private
 */
router.delete('/', async (req, res) => {
  try {
    const result = await ReadingHistory.deleteMany({
      userId: req.user._id,
    });

    res.json({
      message: 'Đã xóa tất cả lịch sử đọc',
      deletedCount: result.deletedCount,
    });
  } catch (error) {
    console.error('Clear reading history error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   POST /api/reading-history/batch-check
 * @desc    Check if multiple articles were read
 * @access  Private
 */
router.post('/batch-check', async (req, res) => {
  try {
    const { articleIds } = req.body;

    if (!Array.isArray(articleIds) || articleIds.length === 0) {
      return res.status(400).json({ error: 'articleIds phải là một mảng không rỗng' });
    }

    const histories = await ReadingHistory.find({
      userId: req.user._id,
      articleId: { $in: articleIds },
    }).select('articleId readingProgress completedReading');

    // Create a map of articleId -> reading info
    const readMap = {};
    histories.forEach(h => {
      readMap[h.articleId] = {
        isRead: true,
        progress: h.readingProgress,
        completed: h.completedReading,
      };
    });

    res.json({ readMap });
  } catch (error) {
    console.error('Batch check reading history error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

module.exports = router;
