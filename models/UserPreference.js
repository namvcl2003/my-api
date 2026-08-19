// models/UserPreference.js - User preference and interest tracking

const mongoose = require('mongoose');

// Mongoose Map không cho phép key chứa dấu "." (xung đột với cú pháp field path của MongoDB) —
// một số category/source/tag thật trong DB có dấu chấm (vd "công an tp.hcm"), nên phải thay
// thế trước khi dùng làm key. Dùng ở CẢ nơi ghi (applyInterestSignal) lẫn nơi đọc
// (recommendationService.js) để tra cứu khớp đúng key đã lưu.
function sanitizeMapKey(key) {
  return typeof key === 'string' ? key.replace(/\./g, '·') : key;
}

const userPreferenceSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    unique: true
  },

  // Category interests with scores (0-100)
  categoryInterests: {
    type: Map,
    of: Number,
    default: new Map()
  },

  // Source interests with scores (0-100)
  sourceInterests: {
    type: Map,
    of: Number,
    default: new Map()
  },

  // Tag/topic interests with scores (0-100)
  tagInterests: {
    type: Map,
    of: Number,
    default: new Map()
  },

  // Explicit preferences set by user
  explicitPreferences: {
    favoriteCategories: [String],
    favoriteSources: [String],
    blockedCategories: [String],
    blockedSources: [String]
  },

  // Behavioral data
  behavior: {
    totalArticlesRead: { type: Number, default: 0 },
    totalTimeSpent: { type: Number, default: 0 },
    averageCompletionRate: { type: Number, default: 0 },
    lastUpdated: { type: Date, default: Date.now }
  },

  // Recommendation settings
  settings: {
    enablePersonalization: { type: Boolean, default: true },
    diversityFactor: { type: Number, default: 0.3 }, // 0-1, higher = more diverse
    recencyWeight: { type: Number, default: 0.4 }, // 0-1, higher = prefer recent
    popularityWeight: { type: Number, default: 0.2 } // 0-1, higher = prefer popular
  }
}, {
  timestamps: true
});

// Update interests based on user behavior
// Cập nhật điểm sở thích trong bộ nhớ, không ghi DB — dùng khi cần dồn nhiều tín hiệu (đọc,
// reaction, bookmark...) lại rồi chỉ save() 1 lần duy nhất (xem updateFromHistory bên dưới),
// tránh hàng trăm lượt ghi DB tuần tự mỗi khi tính lại hồ sơ sở thích.
userPreferenceSchema.methods.applyInterestSignal = function(articleData, weight = 1) {
  const { category, source, tags = [] } = articleData;

  if (category) {
    const key = sanitizeMapKey(category);
    const currentScore = this.categoryInterests.get(key) || 50;
    const newScore = Math.min(100, Math.max(0, currentScore + (weight * 5)));
    this.categoryInterests.set(key, newScore);
  }

  if (source) {
    const key = sanitizeMapKey(source);
    const currentScore = this.sourceInterests.get(key) || 50;
    const newScore = Math.min(100, Math.max(0, currentScore + (weight * 3)));
    this.sourceInterests.set(key, newScore);
  }

  for (const tag of tags) {
    const key = sanitizeMapKey(tag);
    const currentScore = this.tagInterests.get(key) || 50;
    const newScore = Math.min(100, Math.max(0, currentScore + (weight * 2)));
    this.tagInterests.set(key, newScore);
  }

  this.behavior.lastUpdated = Date.now();
};

userPreferenceSchema.methods.updateInterests = async function(articleData, interactionType, weight = 1) {
  this.applyInterestSignal(articleData, weight);
  return this.save();
};

// Get top interests
userPreferenceSchema.methods.getTopInterests = function(limit = 10) {
  const allInterests = [];

  // Convert Maps to arrays with scores
  for (const [category, score] of this.categoryInterests.entries()) {
    allInterests.push({ type: 'category', value: category, score });
  }
  for (const [source, score] of this.sourceInterests.entries()) {
    allInterests.push({ type: 'source', value: source, score });
  }
  for (const [tag, score] of this.tagInterests.entries()) {
    allInterests.push({ type: 'tag', value: tag, score });
  }

  // Sort by score and return top N
  return allInterests
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
};

// Decay interests over time (call periodically)
userPreferenceSchema.methods.decayInterests = function(decayFactor = 0.95) {
  for (const [key, value] of this.categoryInterests.entries()) {
    this.categoryInterests.set(key, value * decayFactor);
  }
  for (const [key, value] of this.sourceInterests.entries()) {
    this.sourceInterests.set(key, value * decayFactor);
  }
  for (const [key, value] of this.tagInterests.entries()) {
    this.tagInterests.set(key, value * decayFactor);
  }
  return this.save();
};

// Static: Get or create user preferences
userPreferenceSchema.statics.getOrCreate = async function(userId) {
  let preferences = await this.findOne({ userId });
  if (!preferences) {
    preferences = await this.create({ userId });
  }
  return preferences;
};

// Static: Update preferences from reading history
userPreferenceSchema.statics.updateFromHistory = async function(userId) {
  const ReadingHistory = mongoose.model('ReadingHistory');
  const Reaction = mongoose.model('Reaction');
  const Bookmark = mongoose.model('Bookmark');

  const preferences = await this.getOrCreate(userId);

  // Get recent reading history (last 100 articles)
  const history = await ReadingHistory.find({ userId })
    .sort({ lastReadAt: -1 })
    .limit(100)
    .lean();

  // Get user reactions
  const reactions = await Reaction.find({ userId }).lean();

  // Get bookmarks
  const bookmarks = await Bookmark.find({ userId }).lean();

  // Update from reading history — chỉ tính trong bộ nhớ, không save() từng bài (xem
  // applyInterestSignal).
  for (const item of history) {
    if (item.articleData) {
      const weight = item.completed ? 1.5 : 1.0;
      preferences.applyInterestSignal(item.articleData, weight);
    }
  }

  // Update from reactions (higher weight for positive reactions) — gộp thành 1 query duy
  // nhất thay vì gọi Article.findById tuần tự cho từng reaction (N+1).
  const Article = mongoose.model('Article');
  const reactionArticleIds = [...new Set(reactions.map(r => r.articleId).filter(Boolean))];
  const reactionArticles = reactionArticleIds.length
    ? await Article.find({ _id: { $in: reactionArticleIds } })
        .select('category source tags')
        .lean()
    : [];
  const articleById = new Map(reactionArticles.map(a => [String(a._id), a]));

  for (const reaction of reactions) {
    let weight = 1.0;
    if (reaction.reactionType === 'like') weight = 2.0;
    if (reaction.reactionType === 'love') weight = 3.0;
    if (reaction.reactionType === 'dislike') weight = -2.0;

    const article = articleById.get(String(reaction.articleId));
    if (article) {
      preferences.applyInterestSignal({
        category: article.category,
        source: article.source,
        tags: article.tags || []
      }, weight);
    }
  }

  // Update from bookmarks (very high weight)
  for (const bookmark of bookmarks) {
    if (bookmark.articleData) {
      preferences.applyInterestSignal(bookmark.articleData, 3.0);
    }
  }

  // Update behavior stats
  preferences.behavior.totalArticlesRead = history.length;
  preferences.behavior.totalTimeSpent = history.reduce((sum, h) => sum + (h.timeSpent || 0), 0);
  const completedCount = history.filter(h => h.completed).length;
  preferences.behavior.averageCompletionRate = history.length > 0
    ? (completedCount / history.length) * 100
    : 0;

  await preferences.save();
  return preferences;
};

const UserPreference = mongoose.model('UserPreference', userPreferenceSchema);

module.exports = UserPreference;
module.exports.sanitizeMapKey = sanitizeMapKey;
