// models/RecommendationEvent.js

const mongoose = require('mongoose');

const recommendationEventSchema = new mongoose.Schema({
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
  eventType: {
    type: String,
    required: true,
    enum: ['impression', 'click', 'read', 'bookmark', 'reaction', 'comment', 'skip'],
    index: true
  },
  sessionId: {
    type: String,
    trim: true,
    index: true
  },
  position: {
    type: Number,
    min: 0
  },
  recommendationScore: {
    type: Number
  },
  recommendationModel: {
    type: String,
    default: 'rule_based_hybrid',
    trim: true,
    index: true
  },
  source: {
    type: String,
    enum: ['feed', 'recommendations', 'similar', 'trending', 'search', 'article_detail', 'unknown'],
    default: 'unknown',
    index: true
  },
  context: {
    category: String,
    articleSource: String,
    query: String,
    reasonCodes: [String],
    parentId: String
  },
  engagement: {
    dwellTimeSeconds: {
      type: Number,
      min: 0
    },
    scrollDepth: {
      type: Number,
      min: 0,
      max: 100
    },
    completedReading: Boolean,
    reactionType: String
  },
  labelWeight: {
    type: Number
  },
  // Đánh dấu sự kiện được sinh tổng hợp (bootstrap dữ liệu train two-tower khi chưa đủ tương
  // tác thật — xem scripts/generate-synthetic-recommendation-events.js), KHÔNG phải hành vi
  // người dùng thật. Cho phép truy vấn/loại trừ/xoá sạch riêng biệt khỏi dữ liệu thật bất cứ
  // lúc nào: db.recommendation_events.deleteMany({ synthetic: true }).
  synthetic: {
    type: Boolean,
    default: false,
    index: true
  },
  occurredAt: {
    type: Date,
    default: Date.now,
    index: true
  }
}, {
  timestamps: true,
  collection: 'recommendation_events'
});

recommendationEventSchema.index({ userId: 1, articleId: 1, eventType: 1, occurredAt: -1 });
recommendationEventSchema.index({ sessionId: 1, position: 1 });
recommendationEventSchema.index({ eventType: 1, occurredAt: -1 });

recommendationEventSchema.pre('validate', function(next) {
  if (this.labelWeight === undefined || this.labelWeight === null) {
    const weights = {
      impression: 0,
      skip: 0,
      click: 1,
      read: 1.5,
      bookmark: 2.5,
      reaction: 2,
      comment: 2.2
    };
    this.labelWeight = weights[this.eventType] || 0;
  }
  next();
});

module.exports = mongoose.model('RecommendationEvent', recommendationEventSchema);
