const mongoose = require('mongoose');

const crawlerSourceSampleSchema = new mongoose.Schema({
  url: String,
  statusCode: Number,
  responseTimeMs: Number,
  hasTitle: Boolean,
  hasContent: Boolean,
  hasImage: Boolean,
  title: String,
  contentLength: Number,
  imageUrl: String,
  error: String,
}, { _id: false });

const crawlerSourceTestSchema = new mongoose.Schema({
  sourceId: String,
  sourceKey: String,
  name: String,
  url: String,
  enabled: Boolean,
  rssAlive: Boolean,
  rssStatusCode: Number,
  rssResponseTimeMs: Number,
  rssContentType: String,
  urlCount: Number,
  sampleSize: Number,
  scrapeSuccess: Number,
  titleSuccess: Number,
  contentSuccess: Number,
  imageSuccess: Number,
  queueTotal: Number,
  queueFailed: Number,
  errorRate: Number,
  status: {
    type: String,
    enum: ['success', 'partial', 'failed'],
    default: 'failed',
  },
  error: String,
  samples: [crawlerSourceSampleSchema],
}, { _id: false });

const crawlerSourceTestRunSchema = new mongoose.Schema({
  name: {
    type: String,
    default: 'crawler-source-test',
    trim: true,
  },
  sourceCount: Number,
  sampleSize: Number,
  status: {
    type: String,
    enum: ['success', 'partial', 'failed'],
    default: 'success',
    index: true,
  },
  sources: [crawlerSourceTestSchema],
  createdBy: {
    userId: String,
    email: String,
  },
}, {
  collection: 'crawler_source_test_runs',
  timestamps: true,
});

crawlerSourceTestRunSchema.index({ createdAt: -1 });

module.exports = mongoose.model('CrawlerSourceTestRun', crawlerSourceTestRunSchema);
