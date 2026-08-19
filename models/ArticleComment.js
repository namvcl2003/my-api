const mongoose = require('mongoose');

const articleCommentSchema = new mongoose.Schema({
  articleId: {
    type: String,
    required: true,
    index: true,
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  parentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'ArticleComment',
    default: null,
    index: true,
  },
  content: {
    type: String,
    required: true,
    trim: true,
    minlength: 1,
    maxlength: 1000,
  },
  status: {
    type: String,
    enum: ['visible', 'hidden', 'deleted'],
    default: 'visible',
    index: true,
  },
  likeCount: {
    type: Number,
    default: 0,
    min: 0,
  },
  replyCount: {
    type: Number,
    default: 0,
    min: 0,
  },
  reportCount: {
    type: Number,
    default: 0,
    min: 0,
  },
  // Danh sách user đã báo cáo — chặn 1 tài khoản báo cáo lặp lại để đẩy reportCount lên giả tạo
  reportedBy: {
    type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    default: [],
  },
  moderatedAt: {
    type: Date,
    default: null,
  },
  moderatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
}, {
  timestamps: true,
  collection: 'article_comments',
});

articleCommentSchema.index({ articleId: 1, parentId: 1, createdAt: -1 });
articleCommentSchema.index({ userId: 1, createdAt: -1 });
articleCommentSchema.index({ reportCount: -1, status: 1 });

module.exports = mongoose.model('ArticleComment', articleCommentSchema);
