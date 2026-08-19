// routes/bookmarks.js - Bookmark routes

const express = require('express');
const router = express.Router();
const Bookmark = require('../models/Bookmark');
const Article = require('../models/Article');
const User = require('../models/User');
const { authMiddleware } = require('../middleware/auth');
const RecommendationEventService = require('../services/recommendationEventService');

// All bookmark routes require authentication
router.use(authMiddleware);

// GET /api/bookmarks - Get user's bookmarks
router.get('/', async (req, res) => {
  try {
    const { page = 1, limit = 20, folder, sortBy, sortOrder } = req.query;

    const result = await Bookmark.getUserBookmarks(req.userId, {
      page: parseInt(page),
      limit: Math.min(100, parseInt(limit)),
      folder,
      sortBy,
      sortOrder
    });

    res.json({
      success: true,
      bookmarks: result.bookmarks,
      ...result.pagination
    });

  } catch (error) {
    console.error('Get bookmarks error:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy danh sách đã lưu',
      code: 'GET_BOOKMARKS_ERROR'
    });
  }
});

// GET /api/bookmarks/folders - Get user's folders
router.get('/folders', async (req, res) => {
  try {
    const folders = await Bookmark.getUserFolders(req.userId);

    res.json({
      success: true,
      folders
    });

  } catch (error) {
    console.error('Get folders error:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy danh sách thư mục',
      code: 'GET_FOLDERS_ERROR'
    });
  }
});

// GET /api/bookmarks/check/:articleId - Check if article is bookmarked
router.get('/check/:articleId', async (req, res) => {
  try {
    const { articleId } = req.params;

    const isBookmarked = await Bookmark.isBookmarked(req.userId, articleId);

    res.json({
      success: true,
      isBookmarked
    });

  } catch (error) {
    console.error('Check bookmark error:', error);
    res.status(500).json({
      error: 'Lỗi khi kiểm tra bookmark',
      code: 'CHECK_BOOKMARK_ERROR'
    });
  }
});

// POST /api/bookmarks - Create bookmark
router.post('/', async (req, res) => {
  try {
    const { articleId, note, folder, tags } = req.body;

    if (!articleId) {
      return res.status(400).json({
        error: 'ArticleId là bắt buộc',
        code: 'MISSING_ARTICLE_ID'
      });
    }

    // Check if already bookmarked
    const existing = await Bookmark.findOne({
      userId: req.userId,
      articleId
    });

    if (existing) {
      return res.status(409).json({
        error: 'Bài viết đã được lưu',
        code: 'ALREADY_BOOKMARKED',
        bookmark: existing
      });
    }

    // Get article data for cache
    const article = await Article.findById(articleId);
    if (!article) {
      return res.status(404).json({
        error: 'Không tìm thấy bài viết',
        code: 'ARTICLE_NOT_FOUND'
      });
    }

    // Create bookmark
    const bookmark = new Bookmark({
      userId: req.userId,
      articleId,
      articleData: {
        title: article.title,
        summary: article.summary,
        imageUrl: article.image_url,
        category: article.category,
        source: article.source,
        tags: article.tags || [],
        publishDate: article.publish_date
      },
      note,
      folder: folder || 'default',
      tags: tags || []
    });

    await bookmark.save();

    // Update user bookmark count
    await User.findByIdAndUpdate(req.userId, {
      $inc: { 'stats.bookmarksCount': 1 }
    });

    RecommendationEventService.log({
      userId: req.userId,
      articleId,
      eventType: 'bookmark',
      source: 'article_detail',
      recommendationModel: 'behavior_log',
      context: {
        category: article.category,
        articleSource: article.source
      }
    });

    res.status(201).json({
      success: true,
      message: 'Đã lưu bài viết',
      bookmark
    });

  } catch (error) {
    console.error('Create bookmark error:', error);

    if (error.code === 11000) {
      return res.status(409).json({
        error: 'Bài viết đã được lưu',
        code: 'ALREADY_BOOKMARKED'
      });
    }

    res.status(500).json({
      error: 'Lỗi khi lưu bài viết',
      code: 'CREATE_BOOKMARK_ERROR'
    });
  }
});

// PUT /api/bookmarks/:id - Update bookmark
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { note, folder, tags } = req.body;

    const bookmark = await Bookmark.findOne({
      _id: id,
      userId: req.userId
    });

    if (!bookmark) {
      return res.status(404).json({
        error: 'Không tìm thấy bookmark',
        code: 'BOOKMARK_NOT_FOUND'
      });
    }

    // Update fields
    if (note !== undefined) bookmark.note = note;
    if (folder !== undefined) bookmark.folder = folder;
    if (tags !== undefined) bookmark.tags = tags;

    await bookmark.save();

    res.json({
      success: true,
      message: 'Cập nhật thành công',
      bookmark
    });

  } catch (error) {
    console.error('Update bookmark error:', error);
    res.status(500).json({
      error: 'Lỗi khi cập nhật bookmark',
      code: 'UPDATE_BOOKMARK_ERROR'
    });
  }
});

// DELETE /api/bookmarks/:articleId - Remove bookmark by articleId
router.delete('/:articleId', async (req, res) => {
  try {
    const { articleId } = req.params;

    const bookmark = await Bookmark.findOneAndDelete({
      userId: req.userId,
      articleId
    });

    if (!bookmark) {
      return res.status(404).json({
        error: 'Không tìm thấy bookmark',
        code: 'BOOKMARK_NOT_FOUND'
      });
    }

    // Update user bookmark count
    await User.findByIdAndUpdate(req.userId, {
      $inc: { 'stats.bookmarksCount': -1 }
    });

    res.json({
      success: true,
      message: 'Đã xóa khỏi danh sách lưu'
    });

  } catch (error) {
    console.error('Delete bookmark error:', error);
    res.status(500).json({
      error: 'Lỗi khi xóa bookmark',
      code: 'DELETE_BOOKMARK_ERROR'
    });
  }
});

// POST /api/bookmarks/batch - Batch check bookmarks
router.post('/batch/check', async (req, res) => {
  try {
    const { articleIds } = req.body;

    if (!Array.isArray(articleIds)) {
      return res.status(400).json({
        error: 'articleIds phải là array',
        code: 'INVALID_INPUT'
      });
    }

    const bookmarks = await Bookmark.find({
      userId: req.userId,
      articleId: { $in: articleIds }
    }).select('articleId');

    const bookmarkedIds = bookmarks.map(b => b.articleId);

    res.json({
      success: true,
      bookmarkedIds
    });

  } catch (error) {
    console.error('Batch check error:', error);
    res.status(500).json({
      error: 'Lỗi khi kiểm tra bookmarks',
      code: 'BATCH_CHECK_ERROR'
    });
  }
});

// DELETE /api/bookmarks - Clear all bookmarks (with confirmation)
router.delete('/', async (req, res) => {
  try {
    const { confirm } = req.body;

    if (confirm !== 'DELETE_ALL') {
      return res.status(400).json({
        error: 'Yêu cầu xác nhận',
        code: 'CONFIRMATION_REQUIRED',
        message: 'Gửi {confirm: "DELETE_ALL"} để xác nhận xóa'
      });
    }

    const result = await Bookmark.deleteMany({ userId: req.userId });

    // Reset user bookmark count
    await User.findByIdAndUpdate(req.userId, {
      $set: { 'stats.bookmarksCount': 0 }
    });

    res.json({
      success: true,
      message: `Đã xóa ${result.deletedCount} bookmarks`
    });

  } catch (error) {
    console.error('Clear bookmarks error:', error);
    res.status(500).json({
      error: 'Lỗi khi xóa bookmarks',
      code: 'CLEAR_BOOKMARKS_ERROR'
    });
  }
});

module.exports = router;
