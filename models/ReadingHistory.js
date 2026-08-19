// models/ReadingHistory.js - Reading History model

const mongoose = require('mongoose');

const readingHistorySchema = new mongoose.Schema({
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

  // Cached article data for performance (avoid frequent lookups)
  articleData: {
    title: String,
    summary: String,
    imageUrl: String,
    category: String,
    source: String,
    tags: [String],
    publishedAt: Date,
  },

  // Reading progress
  readingProgress: {
    type: Number,
    default: 0,
    min: 0,
    max: 100,
  },
  scrollPosition: {
    type: Number,
    default: 0,
  },

  // Time tracking
  timeSpent: {
    type: Number,
    default: 0, // in seconds
  },
  completedReading: {
    type: Boolean,
    default: false,
  },

  // Timestamps
  firstReadAt: {
    type: Date,
    default: Date.now,
  },
  lastReadAt: {
    type: Date,
    default: Date.now,
  },

  // Read statistics
  readCount: {
    type: Number,
    default: 1,
  },

  // Device info (optional)
  device: {
    type: String,
    enum: ['mobile', 'tablet', 'desktop', 'unknown'],
    default: 'unknown',
  },
}, {
  timestamps: true,
});

// Compound index for user + article (ensure one record per user-article pair)
readingHistorySchema.index({ userId: 1, articleId: 1 }, { unique: true });

// Index for sorting by last read
readingHistorySchema.index({ userId: 1, lastReadAt: -1 });

// Static methods

// Get user's reading history with pagination
readingHistorySchema.statics.getUserHistory = async function(userId, options = {}) {
  const {
    page = 1,
    limit = 20,
    completedOnly = false,
    startDate = null,
    endDate = null,
  } = options;

  const query = { userId };

  if (completedOnly) {
    query.completedReading = true;
  }

  if (startDate || endDate) {
    query.lastReadAt = {};
    if (startDate) query.lastReadAt.$gte = new Date(startDate);
    if (endDate) query.lastReadAt.$lte = new Date(endDate);
  }

  const total = await this.countDocuments(query);
  const history = await this.find(query)
    .sort({ lastReadAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .lean();

  return {
    history,
    pagination: {
      currentPage: page,
      totalPages: Math.ceil(total / limit),
      total,
      hasMore: page * limit < total,
    },
  };
};

// Get reading stats for user
readingHistorySchema.statics.getUserStats = async function(userId) {
  const stats = await this.aggregate([
    { $match: { userId: new mongoose.Types.ObjectId(userId) } },
    {
      $group: {
        _id: null,
        totalArticles: { $sum: 1 },
        completedArticles: {
          $sum: { $cond: ['$completedReading', 1, 0] },
        },
        totalTimeSpent: { $sum: '$timeSpent' },
        totalReadCount: { $sum: '$readCount' },
      },
    },
  ]);

  if (stats.length === 0) {
    return {
      totalArticles: 0,
      completedArticles: 0,
      totalTimeSpent: 0,
      totalReadCount: 0,
      averageTimePerArticle: 0,
    };
  }

  const result = stats[0];
  return {
    totalArticles: result.totalArticles,
    completedArticles: result.completedArticles,
    totalTimeSpent: result.totalTimeSpent,
    totalReadCount: result.totalReadCount,
    averageTimePerArticle: Math.round(result.totalTimeSpent / result.totalArticles),
  };
};

// Get reading streak (consecutive days)
readingHistorySchema.statics.getReadingStreak = async function(userId) {
  const history = await this.find({ userId })
    .sort({ lastReadAt: -1 })
    .select('lastReadAt')
    .lean();

  if (history.length === 0) return 0;

  let streak = 0;
  let currentDate = new Date();
  currentDate.setHours(0, 0, 0, 0);

  // Group by date
  const dateSet = new Set();
  history.forEach(item => {
    const date = new Date(item.lastReadAt);
    date.setHours(0, 0, 0, 0);
    dateSet.add(date.getTime());
  });

  const dates = Array.from(dateSet).sort((a, b) => b - a);

  // Check if read today or yesterday to start streak
  const today = currentDate.getTime();
  const yesterday = today - 24 * 60 * 60 * 1000;

  if (!dates.includes(today) && !dates.includes(yesterday)) {
    return 0;
  }

  // Count consecutive days
  let checkDate = dates.includes(today) ? today : yesterday;
  for (const date of dates) {
    if (date === checkDate) {
      streak++;
      checkDate -= 24 * 60 * 60 * 1000;
    } else if (date < checkDate) {
      break;
    }
  }

  return streak;
};

// Check if article was read by user
readingHistorySchema.statics.isArticleRead = async function(userId, articleId) {
  const record = await this.findOne({ userId, articleId });
  return record !== null;
};

// Get recently read articles
readingHistorySchema.statics.getRecentlyRead = async function(userId, limit = 10) {
  return await this.find({ userId })
    .sort({ lastReadAt: -1 })
    .limit(limit)
    .lean();
};

// Instance methods

// Update reading progress
readingHistorySchema.methods.updateProgress = async function(progress, scrollPos, timeSpent) {
  const progressValue = Math.max(0, Math.min(100, Number(progress) || 0));
  const scrollValue = Number(scrollPos) || 0;
  const deltaSeconds = Math.max(0, Math.min(300, Number(timeSpent) || 0));

  this.readingProgress = Math.max(this.readingProgress, progressValue);
  this.scrollPosition = scrollValue;
  this.timeSpent += deltaSeconds;
  this.lastReadAt = new Date();
  this.readCount++;

  if (progressValue >= 90 && !this.completedReading) {
    this.completedReading = true;
  }

  return await this.save();
};

const ReadingHistory = mongoose.model('ReadingHistory', readingHistorySchema);

module.exports = ReadingHistory;
