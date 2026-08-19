// models/CrawlQueue.js

const mongoose = require('mongoose');

const crawlQueueSchema = new mongoose.Schema({
  url: {
    type: String,
    required: true,
    unique: true,
    index: true,
    trim: true
  },
  source: {
    type: String,
    required: true,
    enum: ['dantri', 'vnexpress', 'vietnamnet', 'tuoitre', 'thanhnien'],
    index: true
  },
  category_hint: {
    type: String,
    trim: true,
    index: true
  },
  discovered_from: {
    type: String,
    trim: true
  },
  status: {
    type: String,
    enum: ['pending', 'processing', 'success', 'partial', 'failed', 'duplicate'],
    default: 'pending',
    index: true
  },
  retry_count: {
    type: Number,
    default: 0,
    min: 0
  },
  article_id: {
    type: String,
    index: true
  },
  last_error: {
    type: String,
    trim: true
  },
  first_seen_at: {
    type: Date,
    default: Date.now,
    index: true
  },
  last_attempt_at: {
    type: Date
  },
  completed_at: {
    type: Date
  }
}, {
  collection: 'crawl_queue',
  timestamps: true
});

crawlQueueSchema.index({ status: 1, first_seen_at: 1 });
crawlQueueSchema.index({ source: 1, category_hint: 1, status: 1 });

module.exports = mongoose.model('CrawlQueue', crawlQueueSchema);
