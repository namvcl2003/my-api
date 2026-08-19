const mongoose = require('mongoose');

const crawlerRunSchema = new mongoose.Schema({
  type: {
    type: String,
    enum: ['crawler', 'nlp', 'event_clustering'],
    default: 'crawler',
    index: true
  },
  triggerType: {
    type: String,
    enum: ['manual', 'schedule', 'admin', 'retry'],
    default: 'manual',
    index: true
  },
  status: {
    type: String,
    enum: ['queued', 'running', 'success', 'failed', 'stopped'],
    default: 'queued',
    index: true
  },
  mode: {
    type: String,
    default: ''
  },
  pid: Number,
  exitCode: Number,
  startedAt: {
    type: Date,
    default: Date.now,
    index: true
  },
  endedAt: Date,
  durationMs: Number,
  runNlpAfterCrawl: {
    type: Boolean,
    default: true
  },
  sourceId: String,
  sourceKey: String,
  sourceName: String,
  stats: {
    totalProcessed: { type: Number, default: 0 },
    saved: { type: Number, default: 0 },
    rejected: { type: Number, default: 0 },
    duplicates: { type: Number, default: 0 },
    categoriesChanged: { type: Number, default: 0 },
    summariesGenerated: { type: Number, default: 0 },
    nlpProcessed: { type: Number, default: 0 },
    nlpVit5Summaries: { type: Number, default: 0 },
    nlpFallbackSummaries: { type: Number, default: 0 },
    retryAttempted: { type: Number, default: 0 },
    retrySaved: { type: Number, default: 0 },
    retryDuplicates: { type: Number, default: 0 },
    retryStillFailed: { type: Number, default: 0 }
  },
  logsTail: [{
    at: { type: Date, default: Date.now },
    stream: { type: String, enum: ['stdout', 'stderr'], default: 'stdout' },
    line: String
  }],
  errorMessage: String,
  requestedBy: {
    userId: String,
    email: String
  }
}, {
  collection: 'crawler_runs',
  timestamps: true
});

crawlerRunSchema.index({ type: 1, startedAt: -1 });
crawlerRunSchema.index({ status: 1, startedAt: -1 });

module.exports = mongoose.model('CrawlerRun', crawlerRunSchema);
