// models/EventCluster.js

const mongoose = require('mongoose');

const eventClusterSchema = new mongoose.Schema({
  event_title: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  event_summary: {
    type: String,
    trim: true
  },
  event_keywords: [{
    type: String,
    trim: true
  }],
  article_ids: [{
    type: String,
    index: true
  }],
  sources: [{
    type: String,
    enum: ['dantri', 'vnexpress', 'vietnamnet', 'tuoitre', 'thanhnien']
  }],
  category: {
    type: String,
    trim: true,
    index: true
  },
  cluster_method: {
    type: String,
    trim: true
  },
  cluster_score: {
    type: Number,
    min: 0,
    max: 1
  },
  status: {
    type: String,
    enum: ['active', 'ended', 'archived'],
    default: 'active',
    index: true,
  },
  is_featured: {
    type: Boolean,
    default: false,
    index: true,
  },
  first_seen_at: {
    type: Date,
    index: true
  },
  last_updated_at: {
    type: Date,
    index: true
  }
}, {
  collection: 'event_clusters',
  timestamps: true
});

eventClusterSchema.index({ category: 1, last_updated_at: -1 });
eventClusterSchema.index({ sources: 1 });

module.exports = mongoose.model('EventCluster', eventClusterSchema);
