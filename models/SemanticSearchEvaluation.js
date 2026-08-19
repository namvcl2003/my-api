const mongoose = require('mongoose');

const semanticSearchEvaluationResultSchema = new mongoose.Schema({
  rank: Number,
  articleId: String,
  title: String,
  source: String,
  category: String,
  url: String,
  publishedAt: Date,
  qualityScore: Number,
  viewCount: Number,
  semanticScore: Number,
  rankingScore: Number,
  manualLabel: {
    type: String,
    enum: ['unrated', 'relevant', 'partial', 'irrelevant'],
    default: 'unrated',
  },
  note: String,
}, { _id: false });

const semanticSearchEvaluationQuerySchema = new mongoose.Schema({
  query: {
    type: String,
    required: true,
    trim: true,
  },
  topK: Number,
  ranking: String,
  // Key ngắn gọn (vd 'bkai'/'aiteamvn') khớp services/semanticSearchEvaluationService.js —
  // embeddingModel đã có sẵn đường dẫn model đầy đủ, modelKey chỉ để lọc/nhóm nhanh hơn.
  modelKey: String,
  embeddingModel: String,
  embeddingDimension: Number,
  semanticError: String,
  results: [semanticSearchEvaluationResultSchema],
}, { _id: false });

const semanticSearchEvaluationSchema = new mongoose.Schema({
  name: {
    type: String,
    default: 'semantic-search-evaluation',
    trim: true,
  },
  queries: [semanticSearchEvaluationQuerySchema],
  queryCount: Number,
  topK: Number,
  modelKey: String,
  status: {
    type: String,
    enum: ['success', 'partial', 'failed'],
    default: 'success',
    index: true,
  },
  notes: String,
  createdBy: {
    userId: String,
    email: String,
  },
}, {
  collection: 'semantic_search_evaluations',
  timestamps: true,
});

semanticSearchEvaluationSchema.index({ createdAt: -1 });

module.exports = mongoose.model('SemanticSearchEvaluation', semanticSearchEvaluationSchema);
