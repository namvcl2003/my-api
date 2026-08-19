// models/CrawlerSource.js
const mongoose = require('mongoose');

const crawlerSourceSchema = new mongoose.Schema({
  name:            { type: String, required: true, trim: true },
  sourceKey:       { type: String, trim: true, lowercase: true }, // matches Article.source
  url:             { type: String, required: true, trim: true },
  crawlFreq:       { type: Number, default: 60 }, // minutes
  trustScore:      { type: Number, min: 1, max: 10, default: 5 },
  defaultCategory: { type: String, default: 'Thời sự' },
  enabled:         { type: Boolean, default: true },
  crawlerStatus: {
    type: String,
    enum: ['idle', 'running', 'error', 'stopped'],
    default: 'idle',
  },
  lastCrawlAt:       { type: Date },
  lastErrorMsg:      { type: String },
  articlesLast7Days: { type: Number, default: 0 },
  successRate:       { type: Number, default: 0.8, min: 0, max: 1 },
}, { timestamps: true });

crawlerSourceSchema.index({ enabled: 1 });
crawlerSourceSchema.index({ sourceKey: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('CrawlerSource', crawlerSourceSchema);
