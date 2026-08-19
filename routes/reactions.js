// routes/reactions.js - Reactions routes

const express = require('express');
const router = express.Router();
const Reaction = require('../models/Reaction');
const { authMiddleware } = require('../middleware/auth');
const RecommendationEventService = require('../services/recommendationEventService');

// All routes require authentication
router.use(authMiddleware);

/**
 * @route   POST /api/reactions
 * @desc    Add or toggle reaction
 * @access  Private
 */
router.post('/', async (req, res) => {
  try {
    const {
      articleId,
      reactionType,
      metadata = {},
    } = req.body;

    if (!articleId || !reactionType) {
      return res.status(400).json({ error: 'articleId và reactionType là bắt buộc' });
    }

    if (!['like', 'love', 'dislike', 'share'].includes(reactionType)) {
      return res.status(400).json({ error: 'reactionType không hợp lệ' });
    }

    const result = await Reaction.toggleReaction(
      req.user._id,
      articleId,
      reactionType
    );

    // Update metadata if provided and reaction was added
    if (result.action === 'added' && Object.keys(metadata).length > 0) {
      result.reaction.metadata = metadata;
      await result.reaction.save();
    }

    if (result.action === 'added') {
      RecommendationEventService.log({
        userId: req.user._id,
        articleId,
        eventType: 'reaction',
        source: 'article_detail',
        recommendationModel: 'behavior_log',
        engagement: {
          reactionType
        }
      });
    }

    res.json({
      message: result.action === 'added' ? 'Đã thêm reaction' : 'Đã xóa reaction',
      action: result.action,
      reaction: result.reaction,
    });
  } catch (error) {
    console.error('Add/toggle reaction error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   GET /api/reactions/article/:articleId
 * @desc    Get reaction counts for an article
 * @access  Public (but behind auth for now)
 */
router.get('/article/:articleId', async (req, res) => {
  try {
    const { articleId } = req.params;

    const counts = await Reaction.getArticleReactionCounts(articleId);

    res.json(counts);
  } catch (error) {
    console.error('Get article reactions error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   GET /api/reactions/article/:articleId/user
 * @desc    Get user's reactions for an article
 * @access  Private
 */
router.get('/article/:articleId/user', async (req, res) => {
  try {
    const { articleId } = req.params;

    const reactions = await Reaction.getUserReactionsForArticle(
      req.user._id,
      articleId
    );

    res.json({ reactions });
  } catch (error) {
    console.error('Get user article reactions error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   GET /api/reactions/user
 * @desc    Get user's all reactions
 * @access  Private
 */
router.get('/user', async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      reactionType = null,
    } = req.query;

    const result = await Reaction.getUserReactions(req.user._id, {
      page: parseInt(page),
      limit: parseInt(limit),
      reactionType,
    });

    res.json(result);
  } catch (error) {
    console.error('Get user reactions error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   GET /api/reactions/stats
 * @desc    Get user's reaction statistics
 * @access  Private
 */
router.get('/stats', async (req, res) => {
  try {
    const stats = await Reaction.getUserStats(req.user._id);

    res.json(stats);
  } catch (error) {
    console.error('Get reaction stats error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   GET /api/reactions/trending
 * @desc    Get trending articles by reactions
 * @access  Private
 */
router.get('/trending', async (req, res) => {
  try {
    const {
      limit = 10,
      days = 7,
      reactionType = null,
    } = req.query;

    const trending = await Reaction.getTrendingArticles({
      limit: parseInt(limit),
      days: parseInt(days),
      reactionType,
    });

    res.json({ trending });
  } catch (error) {
    console.error('Get trending error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   DELETE /api/reactions/:articleId/:reactionType
 * @desc    Remove specific reaction
 * @access  Private
 */
router.delete('/:articleId/:reactionType', async (req, res) => {
  try {
    const { articleId, reactionType } = req.params;

    await Reaction.removeUserReactionType(
      req.user._id,
      articleId,
      reactionType
    );

    res.json({ message: 'Đã xóa reaction' });
  } catch (error) {
    console.error('Delete reaction error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   DELETE /api/reactions/:articleId
 * @desc    Remove all reactions for an article
 * @access  Private
 */
router.delete('/:articleId', async (req, res) => {
  try {
    const { articleId } = req.params;

    await Reaction.deleteMany({
      userId: req.user._id,
      articleId,
    });

    res.json({ message: 'Đã xóa tất cả reactions' });
  } catch (error) {
    console.error('Delete all reactions error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

/**
 * @route   POST /api/reactions/batch-check
 * @desc    Batch check reactions for multiple articles
 * @access  Private
 */
router.post('/batch-check', async (req, res) => {
  try {
    const { articleIds } = req.body;

    if (!Array.isArray(articleIds) || articleIds.length === 0) {
      return res.status(400).json({ error: 'articleIds phải là một mảng không rỗng' });
    }

    const reactions = await Reaction.batchCheckReactions(
      req.user._id,
      articleIds
    );

    res.json({ reactions });
  } catch (error) {
    console.error('Batch check reactions error:', error);
    res.status(500).json({ error: 'Lỗi server' });
  }
});

module.exports = router;
