// models/Bookmark.js - Bookmark model

const mongoose = require('mongoose');

const bookmarkSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  articleId: {
    type: String,
    required: true,
    index: true
  },
  // Cache article info for faster retrieval
  articleData: {
    title: String,
    summary: String,
    imageUrl: String,
    category: String,
    source: String,
    tags: [String],
    publishDate: String
  },
  // Optional note from user
  note: {
    type: String,
    maxlength: 500
  },
  // Folder/collection for organization
  folder: {
    type: String,
    default: 'default',
    maxlength: 50
  },
  // Tags for organization
  tags: [{
    type: String,
    maxlength: 30
  }]
}, {
  timestamps: true,
  collection: 'bookmarks'
});

// Compound index for unique bookmark per user per article
bookmarkSchema.index({ userId: 1, articleId: 1 }, { unique: true });

// Index for sorting
bookmarkSchema.index({ userId: 1, createdAt: -1 });
bookmarkSchema.index({ userId: 1, folder: 1, createdAt: -1 });

// Static method: Get user bookmarks with pagination
bookmarkSchema.statics.getUserBookmarks = async function(userId, options = {}) {
  const {
    page = 1,
    limit = 20,
    folder = null,
    sortBy = 'createdAt',
    sortOrder = 'desc'
  } = options;

  const skip = (page - 1) * limit;

  const query = { userId };
  if (folder && folder !== 'all') {
    query.folder = folder;
  }

  const sortOptions = {};
  sortOptions[sortBy] = sortOrder === 'desc' ? -1 : 1;

  const [bookmarks, total] = await Promise.all([
    this.find(query)
      .sort(sortOptions)
      .skip(skip)
      .limit(parseInt(limit))
      .lean(),
    this.countDocuments(query)
  ]);

  return {
    bookmarks,
    pagination: {
      currentPage: page,
      totalPages: Math.ceil(total / limit),
      total,
      hasMore: page < Math.ceil(total / limit)
    }
  };
};

// Static method: Check if article is bookmarked
bookmarkSchema.statics.isBookmarked = async function(userId, articleId) {
  const bookmark = await this.findOne({ userId, articleId });
  return !!bookmark;
};

// Static method: Get bookmark count for user
bookmarkSchema.statics.getBookmarkCount = async function(userId) {
  return await this.countDocuments({ userId });
};

// Static method: Get folders for user
bookmarkSchema.statics.getUserFolders = async function(userId) {
  const folders = await this.distinct('folder', { userId });
  const counts = await Promise.all(
    folders.map(async (folder) => ({
      name: folder,
      count: await this.countDocuments({ userId, folder })
    }))
  );
  return counts;
};

// Instance method: Update article data cache
bookmarkSchema.methods.updateArticleData = function(articleData) {
  this.articleData = {
    title: articleData.title,
    summary: articleData.summary,
    imageUrl: articleData.image_url || articleData.imageUrl,
    category: articleData.category,
    source: articleData.source,
    publishDate: articleData.publish_date || articleData.publishDate
  };
  return this.save();
};

const Bookmark = mongoose.model('Bookmark', bookmarkSchema);

module.exports = Bookmark;
