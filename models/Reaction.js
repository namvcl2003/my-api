// models/Reaction.js - Reaction model

const mongoose = require('mongoose');

const reactionSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  articleId: {
    type: String,
    required: true,
    index: true,
  },

  // Reaction type: 'like', 'love', 'dislike', 'share'
  reactionType: {
    type: String,
    required: true,
    enum: ['like', 'love', 'dislike', 'share'],
    index: true,
  },

  // Metadata
  metadata: {
    // For shares: platform shared to
    platform: {
      type: String,
      enum: ['facebook', 'twitter', 'telegram', 'copy_link', 'other'],
    },
    // For future use
    note: String,
  },
}, {
  timestamps: true,
});

// Compound index: one reaction type per user per article
reactionSchema.index({ userId: 1, articleId: 1, reactionType: 1 }, { unique: true });

// Index for querying by article
reactionSchema.index({ articleId: 1, reactionType: 1 });

// Static methods

// Get reaction counts for an article
reactionSchema.statics.getArticleReactionCounts = async function(articleId) {
  const counts = await this.aggregate([
    { $match: { articleId } },
    {
      $group: {
        _id: '$reactionType',
        count: { $sum: 1 },
      },
    },
  ]);

  // Convert to object format
  const result = {
    like: 0,
    love: 0,
    dislike: 0,
    share: 0,
    total: 0,
  };

  counts.forEach(item => {
    result[item._id] = item.count;
    result.total += item.count;
  });

  return result;
};

// Get user's reactions for an article
reactionSchema.statics.getUserReactionsForArticle = async function(userId, articleId) {
  const reactions = await this.find({ userId, articleId });
  return reactions.map(r => r.reactionType);
};

// Get all user's reactions
reactionSchema.statics.getUserReactions = async function(userId, options = {}) {
  const {
    page = 1,
    limit = 20,
    reactionType = null,
  } = options;

  const query = { userId };
  if (reactionType) {
    query.reactionType = reactionType;
  }

  const total = await this.countDocuments(query);
  const reactions = await this.find(query)
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .lean();

  return {
    reactions,
    pagination: {
      currentPage: page,
      totalPages: Math.ceil(total / limit),
      total,
      hasMore: page * limit < total,
    },
  };
};

// Toggle reaction (add if not exists, remove if exists)
reactionSchema.statics.toggleReaction = async function(userId, articleId, reactionType) {
  const existing = await this.findOne({ userId, articleId, reactionType });

  if (existing) {
    // Remove reaction
    await existing.deleteOne();
    return { action: 'removed', reaction: null };
  } else {
    // Add reaction
    const reaction = await this.create({
      userId,
      articleId,
      reactionType,
    });
    return { action: 'added', reaction };
  }
};

// Remove all reactions of a type for user on article (for switching reactions)
reactionSchema.statics.removeUserReactionType = async function(userId, articleId, reactionType) {
  await this.deleteMany({ userId, articleId, reactionType });
};

// Get trending articles by reactions
reactionSchema.statics.getTrendingArticles = async function(options = {}) {
  const {
    limit = 10,
    days = 7,
    reactionType = null,
  } = options;

  const dateLimit = new Date();
  dateLimit.setDate(dateLimit.getDate() - days);

  const matchStage = {
    createdAt: { $gte: dateLimit },
  };
  if (reactionType) {
    matchStage.reactionType = reactionType;
  }

  const trending = await this.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: '$articleId',
        totalReactions: { $sum: 1 },
        likes: {
          $sum: { $cond: [{ $eq: ['$reactionType', 'like'] }, 1, 0] },
        },
        loves: {
          $sum: { $cond: [{ $eq: ['$reactionType', 'love'] }, 1, 0] },
        },
        shares: {
          $sum: { $cond: [{ $eq: ['$reactionType', 'share'] }, 1, 0] },
        },
      },
    },
    { $sort: { totalReactions: -1 } },
    { $limit: limit },
  ]);

  return trending;
};

// Get user reaction stats
reactionSchema.statics.getUserStats = async function(userId) {
  const stats = await this.aggregate([
    { $match: { userId: new mongoose.Types.ObjectId(userId) } },
    {
      $group: {
        _id: '$reactionType',
        count: { $sum: 1 },
      },
    },
  ]);

  const result = {
    like: 0,
    love: 0,
    dislike: 0,
    share: 0,
    total: 0,
  };

  stats.forEach(item => {
    result[item._id] = item.count;
    result.total += item.count;
  });

  return result;
};

// Check if user has reacted to article
reactionSchema.statics.hasUserReacted = async function(userId, articleId, reactionType = null) {
  const query = { userId, articleId };
  if (reactionType) {
    query.reactionType = reactionType;
  }
  const count = await this.countDocuments(query);
  return count > 0;
};

// Batch check reactions for multiple articles
reactionSchema.statics.batchCheckReactions = async function(userId, articleIds) {
  const reactions = await this.find({
    userId,
    articleId: { $in: articleIds },
  }).lean();

  // Group by articleId
  const result = {};
  reactions.forEach(reaction => {
    if (!result[reaction.articleId]) {
      result[reaction.articleId] = [];
    }
    result[reaction.articleId].push(reaction.reactionType);
  });

  return result;
};

const Reaction = mongoose.model('Reaction', reactionSchema);

module.exports = Reaction;
