// models/Article.js - MongoDB model hoàn chỉnh

const mongoose = require('mongoose');

const articleSchema = new mongoose.Schema({
  _id: {
    type: String,
    required: true
  },
  url: {
    type: String,
    required: true,
    unique: true,
    index: true
  },
  source: {
    type: String,
    required: true,
    enum: ['dantri', 'vnexpress'],
    index: true
  },
  title: {
    type: String,
    required: true,
    trim: true,
    maxlength: 500
  },
  summary: {
    type: String,
    trim: true,
    maxlength: 2000
  },
  content: {
    type: String,
    trim: true
  },
  author: {
    type: String,
    trim: true,
    maxlength: 200
  },
  publish_date: {
    type: String,
    index: true
  },
  category: {
    type: String,
    required: true,
    index: true,
    enum: [
      'Xã hội', 'Thế giới', 'Kinh tế', 'Kinh doanh', 'Công nghệ', 
      'Giải trí', 'Thể thao', 'Pháp luật', 'Giáo dục', 'Sức khỏe',
      'Đời sống', 'Du lịch', 'Xe', 'Ý kiến', 'Thời sự', 'Góc nhìn',
      'Bất động sản', 'Khoa học', 'Số hóa', 'Startup', 'Tâm sự'
    ]
  },
  tags: [{
    type: String,
    trim: true
  }],
  image_url: {
    type: String,
    trim: true
  },
  view_count: {
    type: String,
    default: '0'
  },
  crawl_timestamp: {
    type: String,
    required: true,
    index: true
  }
}, {
  collection: 'news_articles',
  timestamps: false
});

// Indexes cho performance
articleSchema.index({ source: 1, category: 1 });
articleSchema.index({ crawl_timestamp: -1 });
articleSchema.index({ publish_date: -1 });

// Text search index
articleSchema.index({ 
  title: 'text', 
  summary: 'text', 
  content: 'text' 
}, {
  weights: {
    title: 10,
    summary: 5,
    content: 1
  },
  name: 'article_text_search'
});

// Virtual fields
articleSchema.virtual('id').get(function() {
  return this._id;
});

articleSchema.virtual('sourceDisplayName').get(function() {
  return this.source === 'vnexpress' ? 'VnExpress' : 'Dân Trí';
});

articleSchema.virtual('isBreakingNews').get(function() {
  try {
    if (!this.publish_date) return false;
    const publishDateTime = new Date(this.publish_date.replace(' ', 'T') + ':00');
    if (isNaN(publishDateTime.getTime())) return false;
    const hoursAgo = (Date.now() - publishDateTime.getTime()) / (1000 * 60 * 60);
    return hoursAgo < 2;
  } catch (e) {
    return false;
  }
});

articleSchema.set('toJSON', { 
  virtuals: true,
  transform: function(doc, ret) {
    delete ret.__v;
    return ret;
  }
});

// Static methods
articleSchema.statics.findByFilters = async function(filters = {}, options = {}) {
  const { category, source, search, date, page = 1, limit = 20 } = filters;
  const skip = (page - 1) * limit;
  
  let query = {};
  
  if (category && category !== 'Tất cả') {
    query.category = category;
  }
  
  if (source && source !== 'Tất cả') {
    const sourceMap = { 'Dân Trí': 'dantri', 'VnExpress': 'vnexpress' };
    query.source = sourceMap[source] || source.toLowerCase();
  }
  
  if (search) {
    query.$text = { $search: search };
  }
  
  if (date) {
    const now = new Date();
    let startDate;
    
    switch (date) {
      case 'today':
        startDate = new Date(now.setHours(0, 0, 0, 0));
        break;
      case 'week':
        startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case 'month':
        startDate = new Date(now.getFullYear(), now.getMonth(), 1);
        break;
    }
    
    if (startDate) {
      query.crawl_timestamp = { 
        $gte: startDate.toISOString().substring(0, 19).replace('T', ' ')
      };
    }
  }
  
  const sortOptions = search 
    ? { score: { $meta: 'textScore' }, crawl_timestamp: -1 }
    : { crawl_timestamp: -1 };
  
  const [articles, total] = await Promise.all([
    this.find(query, search ? { score: { $meta: 'textScore' } } : {})
      .sort(sortOptions)
      .skip(skip)
      .limit(parseInt(limit))
      .lean(),
    this.countDocuments(query)
  ]);
  
  return {
    articles,
    pagination: {
      currentPage: page,
      totalPages: Math.ceil(total / limit),
      total,
      hasMore: page < Math.ceil(total / limit)
    }
  };
};

articleSchema.statics.getStats = async function() {
  const [
    totalArticles,
    sourceStats,
    categoryStats,
    todayCount,
    topCategory
  ] = await Promise.all([
    this.countDocuments(),
    this.aggregate([
      { $group: { _id: '$source', count: { $sum: 1 } } }
    ]),
    this.aggregate([
      { $group: { _id: '$category', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]),
    this.countDocuments({
      crawl_timestamp: {
        $gte: new Date().toISOString().substring(0, 10)
      }
    }),
    this.aggregate([
      { $group: { _id: '$category', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 1 }
    ])
  ]);
  
  const sourceBreakdown = {};
  sourceStats.forEach(stat => {
    const name = stat._id === 'vnexpress' ? 'VnExpress' : 'Dân Trí';
    sourceBreakdown[name] = stat.count;
  });
  
  const categoryBreakdown = {};
  categoryStats.forEach(stat => {
    if (stat._id) categoryBreakdown[stat._id] = stat.count;
  });
  
  return {
    totalArticles,
    totalViews: 0,
    topCategory: topCategory.length > 0 ? topCategory[0]._id : '',
    todayArticles: todayCount,
    sourceBreakdown,
    categoryBreakdown
  };
};

// Instance methods
articleSchema.methods.incrementViewCount = async function() {
  try {
    const count = parseInt(this.view_count.replace(/,/g, '')) || 0;
    this.view_count = (count + 1).toString();
    return this.save();
  } catch (e) {
    return this;
  }
};

// Pre-save middleware
articleSchema.pre('save', function(next) {
  if (!this._id && this.url) {
    const crypto = require('crypto');
    this._id = crypto.createHash('md5').update(this.url).digest('hex');
  }
  
  if (!this.crawl_timestamp) {
    this.crawl_timestamp = new Date().toISOString().substring(0, 19).replace('T', ' ');
  }
  
  next();
});

const Article = mongoose.model('Article', articleSchema);

module.exports = Article;