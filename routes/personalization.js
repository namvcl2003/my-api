// routes/personalization.js - Personalization and recommendation endpoints

const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');
const UserPreference = require('../models/UserPreference');
const RecommendationService = require('../services/recommendationService');

/**
 * @route   GET /api/personalization/recommendations
 * @desc    Get personalized article recommendations
 * @access  Private
 */
router.get('/recommendations', authMiddleware, async (req, res) => {
  try {
    const {
      limit = 20,
      excludeRead = 'true',
      minScore = 20,
      categories,
      sources
    } = req.query;

    const options = {
      limit: parseInt(limit),
      excludeRead: excludeRead === 'true',
      minScore: parseFloat(minScore),
      categories: categories ? categories.split(',') : null,
      sources: sources ? sources.split(',') : null
    };

    const recommendations = await RecommendationService.getRecommendations(
      req.userId,
      options
    );

    res.json({
      recommendations: recommendations.map(r => ({
        article: r.article,
        scores: r.scores
      })),
      count: recommendations.length,
      settings: {
        excludeRead: options.excludeRead,
        minScore: options.minScore
      }
    });
  } catch (error) {
    console.error('Get recommendations error:', error);
    res.status(500).json({ error: 'Không thể lấy đề xuất bài viết' });
  }
});

/**
 * @route   GET /api/personalization/interests
 * @desc    Get user's interest profile
 * @access  Private
 */
router.get('/interests', authMiddleware, async (req, res) => {
  try {
    // Get or create and update preferences from recent activity
    const preferences = await UserPreference.updateFromHistory(req.userId);

    const topInterests = preferences.getTopInterests(20);

    res.json({
      interests: {
        categories: Object.fromEntries(preferences.categoryInterests),
        sources: Object.fromEntries(preferences.sourceInterests),
        tags: Object.fromEntries(preferences.tagInterests)
      },
      topInterests,
      behavior: preferences.behavior,
      settings: preferences.settings,
      explicitPreferences: preferences.explicitPreferences
    });
  } catch (error) {
    console.error('Get interests error:', error);
    res.status(500).json({ error: 'Không thể lấy thông tin sở thích' });
  }
});

/**
 * @route   PUT /api/personalization/preferences
 * @desc    Update explicit user preferences
 * @access  Private
 */
router.put('/preferences', authMiddleware, async (req, res) => {
  try {
    const {
      favoriteCategories,
      favoriteSources,
      blockedCategories,
      blockedSources
    } = req.body;

    const preferences = await UserPreference.getOrCreate(req.userId);

    if (favoriteCategories !== undefined) {
      preferences.explicitPreferences.favoriteCategories = favoriteCategories;
    }
    if (favoriteSources !== undefined) {
      preferences.explicitPreferences.favoriteSources = favoriteSources;
    }
    if (blockedCategories !== undefined) {
      preferences.explicitPreferences.blockedCategories = blockedCategories;
    }
    if (blockedSources !== undefined) {
      preferences.explicitPreferences.blockedSources = blockedSources;
    }

    await preferences.save();

    res.json({
      message: 'Đã cập nhật sở thích',
      preferences: preferences.explicitPreferences
    });
  } catch (error) {
    console.error('Update preferences error:', error);
    res.status(500).json({ error: 'Không thể cập nhật sở thích' });
  }
});

/**
 * @route   PUT /api/personalization/settings
 * @desc    Update personalization settings
 * @access  Private
 */
router.put('/settings', authMiddleware, async (req, res) => {
  try {
    const {
      enablePersonalization,
      diversityFactor,
      recencyWeight,
      popularityWeight
    } = req.body;

    const preferences = await UserPreference.getOrCreate(req.userId);

    if (enablePersonalization !== undefined) {
      preferences.settings.enablePersonalization = enablePersonalization;
    }
    if (diversityFactor !== undefined) {
      preferences.settings.diversityFactor = Math.min(1, Math.max(0, diversityFactor));
    }
    if (recencyWeight !== undefined) {
      preferences.settings.recencyWeight = Math.min(1, Math.max(0, recencyWeight));
    }
    if (popularityWeight !== undefined) {
      preferences.settings.popularityWeight = Math.min(1, Math.max(0, popularityWeight));
    }

    await preferences.save();

    res.json({
      message: 'Đã cập nhật cài đặt',
      settings: preferences.settings
    });
  } catch (error) {
    console.error('Update settings error:', error);
    res.status(500).json({ error: 'Không thể cập nhật cài đặt' });
  }
});

/**
 * @route   GET /api/personalization/trending
 * @desc    Get trending articles
 * @access  Public
 */
router.get('/trending', async (req, res) => {
  try {
    const { limit = 10, category } = req.query;

    const trending = await RecommendationService.getTrending({
      limit: parseInt(limit),
      category
    });

    res.json({
      trending: trending.map(t => ({
        article: t.article,
        score: t.score
      })),
      count: trending.length
    });
  } catch (error) {
    console.error('Get trending error:', error);
    res.status(500).json({ error: 'Không thể lấy bài viết thịnh hành' });
  }
});

/**
 * @route   GET /api/personalization/similar/:articleId
 * @desc    Get similar articles
 * @access  Public
 */
router.get('/similar/:articleId', async (req, res) => {
  try {
    const { articleId } = req.params;
    const { limit = 5 } = req.query;

    const similar = await RecommendationService.getSimilar(
      articleId,
      parseInt(limit)
    );

    res.json({
      similar: similar.map(s => ({
        article: s.article,
        score: s.score
      })),
      count: similar.length
    });
  } catch (error) {
    console.error('Get similar error:', error);
    res.status(500).json({ error: 'Không thể lấy bài viết tương tự' });
  }
});

/**
 * @route   POST /api/personalization/refresh
 * @desc    Refresh user preferences from activity
 * @access  Private
 */
router.post('/refresh', authMiddleware, async (req, res) => {
  try {
    const preferences = await UserPreference.updateFromHistory(req.userId);

    res.json({
      message: 'Đã làm mới sở thích từ hoạt động',
      behavior: preferences.behavior,
      topInterests: preferences.getTopInterests(10)
    });
  } catch (error) {
    console.error('Refresh preferences error:', error);
    res.status(500).json({ error: 'Không thể làm mới sở thích' });
  }
});

/**
 * @route   GET /api/personalization/feed
 * @desc    Get personalized feed with pagination
 * @access  Private
 */
router.get('/feed', authMiddleware, async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      excludeRead = 'true'
    } = req.query;

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const recommendations = await RecommendationService.getRecommendations(
      req.userId,
      {
        limit: parseInt(limit) * 2, // Get more for pagination
        excludeRead: excludeRead === 'true',
        minScore: 15
      }
    );

    // Paginate
    const paginatedResults = recommendations.slice(skip, skip + parseInt(limit));

    res.json({
      articles: paginatedResults.map(r => ({
        ...r.article,
        recommendationScore: r.scores.adjusted
      })),
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: recommendations.length,
        hasMore: skip + parseInt(limit) < recommendations.length
      }
    });
  } catch (error) {
    console.error('Get feed error:', error);
    res.status(500).json({ error: 'Không thể lấy bảng tin' });
  }
});

/**
 * @route   DELETE /api/personalization/reset
 * @desc    Reset all personalization data
 * @access  Private
 */
router.delete('/reset', authMiddleware, async (req, res) => {
  try {
    await UserPreference.findOneAndDelete({ userId: req.userId });

    res.json({ message: 'Đã xóa dữ liệu cá nhân hóa' });
  } catch (error) {
    console.error('Reset preferences error:', error);
    res.status(500).json({ error: 'Không thể xóa dữ liệu' });
  }
});

module.exports = router;
