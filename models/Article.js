// models/Article.js - MongoDB model hoàn chỉnh

const mongoose = require('mongoose');

const SOURCE_DISPLAY_NAMES = {
  dantri: 'Dân Trí',
  vnexpress: 'VnExpress',
  vietnamnet: 'Vietnamnet',
  tuoitre: 'Tuổi Trẻ',
  thanhnien: 'Thanh Niên'
};

// Dữ liệu nghiệp vụ tòa soạn nội bộ — không bao giờ được trả về API công khai (app đọc báo).
// Không gồm last_corrected_at vì app dùng field đó để hiện nhãn "Đã cập nhật".
const INTERNAL_ONLY_FIELDS = [
  'edit_history',
  'correction_history',
  'retraction_reason',
  'retracted_at',
  'retracted_by',
  'assigned_to',
  'assigned_at',
  'assigned_by',
  'assignment_note',
  'scheduled_publish_at',
  // Đã rà lại toàn bộ Flutter app (kể cả màn hình admin) — không nơi nào đọc các field dưới đây,
  // nên gộp thêm vào danh sách ẩn khỏi API công khai thay vì chỉ dừng ở các field mới thêm.
  'moderation_reason',
  'moderation_note',
  'submitted_by',
  'submitted_at',
  'created_by',
  'moderated_by',
  'moderated_at',
  'homepage_note',
  'homepage_updated_at',
  'homepage_updated_by',
  'breaking_news_by',
  'classification_confidence',
  'classification_method',
  'category_model',
  'crawl_error',
  'duplicate_of',
  'duplicate_reason',
  'duplicate_score',
  'near_duplicate_hash',
  'content_simhash',
  'content_hash',
  'embedding',
  'embedding_model',
  'embedding_generated_at',
  // Vector so sánh (AITeamVN/Vietnamese_Embedding, 1024 chiều) — cùng lý do ẩn như field
  // embedding gốc, chỉ dùng nội bộ cho $vectorSearch/đánh giá, không phải dữ liệu cho client đọc.
  'embedding_aiteamvn',
  'embedding_aiteamvn_model',
  'embedding_aiteamvn_generated_at',
  'event_match_method',
  'event_match_score',
  'raw_content',
  'raw_summary',
];
// Dùng cho .select(...) kiểu loại trừ, vd. .select(PUBLIC_FIELD_EXCLUSION)
const PUBLIC_FIELD_EXCLUSION = INTERNAL_ONLY_FIELDS.map((f) => `-${f}`).join(' ');
// Dùng cho $project trong aggregate pipeline, vd. { $project: { ...PUBLIC_FIELD_PROJECTION_EXCLUDE } }
const PUBLIC_FIELD_PROJECTION_EXCLUDE = Object.fromEntries(INTERNAL_ONLY_FIELDS.map((f) => [f, 0]));

function escapeRegex(value = '') {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Loại bỏ field nghiệp vụ tòa soạn nội bộ khỏi object bài viết trước khi trả về API công khai.
// Dùng cho kết quả .lean()/.aggregate() (đối tượng JS thường, không phải Mongoose document).
function stripInternalFields(article) {
  if (!article) return article;
  const clean = { ...article };
  for (const field of INTERNAL_ONLY_FIELDS) delete clean[field];
  return clean;
}

function searchDateExpression() {
  return {
    $ifNull: [
      '$published_at',
      {
        $ifNull: [
          '$discovered_at',
          {
            $dateFromString: {
              dateString: '$crawl_timestamp',
              format: '%Y-%m-%d %H:%M:%S',
              onError: '$createdAt',
              onNull: '$createdAt'
            }
          }
        ]
      }
    ]
  };
}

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
    enum: ['dantri', 'vnexpress', 'vietnamnet', 'tuoitre', 'thanhnien'],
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
  raw_summary: {
    type: String,
    trim: true
  },
  raw_content: {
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
      'Bất động sản', 'Khoa học', 'Số hóa', 'Startup', 'Tâm sự', 'Quốc tế'
    ]
  },
  // Song song với `category` (chuỗi thô, do crawler/NLP worker ghi trực tiếp qua pymongo — không
  // đụng tới), tham chiếu tới Category chuẩn hoá — chỉ được set khi bài đi qua admin UI (tạo/sửa
  // thủ công) hoặc qua script backfill (scripts/backfill-article-category-refs.js). Có thể null/
  // thiếu với bài crawl cũ chưa backfill — mọi nơi lọc theo category vẫn phải dùng field `category`
  // chuỗi, KHÔNG dùng field này làm nguồn lọc chính (xem routes/categories.js, CATEGORY_ALIASES).
  category_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Category',
    index: true
  },
  tags: [{
    type: String,
    trim: true
  }],
  // Chỉ là metadata biên tập, CHƯA có route tra cứu theo slug — chuẩn bị cho tương lai,
  // chưa có hiệu lực SEO thật (kiến trúc hiện tại là Flutter Web CSR thuần, không có
  // trang render riêng cho từng bài viết). Không unique — trùng slug được chấp nhận
  // vì không dùng để tra cứu.
  slug: {
    type: String,
    trim: true,
    index: true
  },
  meta_title: {
    type: String,
    trim: true,
    maxlength: 70
  },
  meta_description: {
    type: String,
    trim: true,
    maxlength: 200
  },
  image_url: {
    type: String,
    trim: true
  },
  view_count: {
    type: Number,
    default: 0,
    min: 0
  },
  crawl_timestamp: {
    type: String,
    required: true,
    index: true
  },
  crawl_status: {
    type: String,
    enum: ['pending', 'success', 'partial', 'failed'],
    default: 'success',
    index: true
  },
  moderation_status: {
    // rejected: bị từ chối trước khi xuất bản — chưa từng công khai
    // unpublished: đã xuất bản rồi bị gỡ (retraction) — khác bản chất với rejected
    // scheduled: đã duyệt nội dung, chờ đến scheduled_publish_at mới tự động chuyển approved
    // draft: bài BTV tự soạn, chưa gửi duyệt — không công khai, không vào hàng đợi kiểm duyệt
    // default 'pending' (không phải 'approved') — mọi bài đều phải qua /admin/moderation, không có
    // đường tắt tự động công khai. Default này chỉ áp dụng khi tạo qua Mongoose (crawler Python ghi
    // thẳng xuống Mongo nên field luôn trống ở đó — GET /moderation coi trống = chưa quyết định).
    type: String,
    enum: ['pending', 'approved', 'rejected', 'unpublished', 'scheduled', 'draft'],
    default: 'pending',
    index: true
  },
  moderation_reason: { type: String },
  moderation_note: { type: String },
  moderated_at: {
    type: Date,
    index: true
  },
  moderated_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  retraction_reason: { type: String, trim: true, maxlength: 1000 },
  retracted_at: { type: Date, default: null },
  retracted_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  scheduled_publish_at: {
    type: Date,
    default: null,
    index: true
  },
  submitted_at: {
    type: Date,
    index: true
  },
  submitted_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  created_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  // Phân công kiểm duyệt — Thư ký tòa soạn/TBT giao bài trong hàng đợi cho một biên tập viên cụ thể
  assigned_to: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
    index: true
  },
  assigned_at: { type: Date, default: null },
  assigned_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  // Nội dung giao việc — TKTS/TBT ghi rõ cần BTV làm gì với bài này khi giao (vd. "kiểm tra lại số
  // liệu trước khi duyệt"). Trước đây giao việc chỉ chọn người, không có chỗ ghi lý do/yêu cầu.
  assignment_note: { type: String, trim: true, maxlength: 1000, default: '' },
  is_manual: { type: Boolean, default: false },
  quality_score: {
    type: Number,
    default: 0,
    min: 0,
    max: 100,
    index: true
  },
  discovered_at: {
    type: Date,
    index: true
  },
  published_at: {
    type: Date,
    index: true
  },
  crawl_error: {
    type: String,
    trim: true
  },
  original_category: {
    type: String,
    trim: true
  },
  classification_confidence: {
    type: Number,
    min: 0,
    max: 1
  },
  classification_method: {
    type: String,
    trim: true
  },
  category_model: {
    type: String,
    trim: true
  },
  ai_summary: {
    type: String,
    trim: true
  },
  summary_model: {
    type: String,
    trim: true
  },
  summary_style: {
    type: String,
    enum: ['paragraph', 'bullets', 'extractive_bullets'],
    default: 'bullets',
    trim: true
  },
  summary_status: {
    type: String,
    enum: ['pending', 'processing', 'done', 'failed'],
    default: 'pending',
    index: true
  },
  summary_generated_at: {
    type: Date
  },
  nlp_status: {
    type: String,
    enum: ['pending', 'processing', 'done', 'failed'],
    default: 'pending',
    index: true
  },
  processed_at: {
    type: Date
  },
  content_hash: {
    type: String,
    index: true
  },
  near_duplicate_hash: {
    type: String,
    index: true
  },
  content_simhash: {
    type: String,
    index: true
  },
  duplicate_of: {
    type: String,
    index: true
  },
  duplicate_reason: {
    type: String,
    trim: true
  },
  duplicate_score: {
    type: Number,
    min: 0,
    max: 1
  },
  embedding: [{
    type: Number
  }],
  embedding_model: {
    type: String,
    trim: true,
    index: true
  },
  embedding_generated_at: {
    type: Date
  },
  event_id: {
    type: mongoose.Schema.Types.ObjectId,
    index: true
  },
  event_match_method: {
    type: String,
    trim: true
  },
  event_match_score: {
    type: Number,
    min: 0,
    max: 1
  },
  homepage_pinned: {
    type: Boolean,
    default: false,
    index: true
  },
  homepage_pin_order: {
    type: Number,
    default: 1000,
    index: true
  },
  homepage_boost: {
    type: Number,
    default: 0,
    min: 0,
    max: 100,
    index: true
  },
  homepage_hidden: {
    type: Boolean,
    default: false,
    index: true
  },
  homepage_note: {
    type: String,
    trim: true,
    maxlength: 500
  },
  homepage_updated_at: {
    type: Date
  },
  homepage_updated_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  // Breaking news chủ động — khác isBreakingNews (virtual, chỉ tính theo giờ publish_date < 2h).
  // Cờ này do chief_editor/admin gắn tay, kích hoạt gửi thông báo đẩy ngay.
  is_breaking_news: {
    type: Boolean,
    default: false,
    index: true
  },
  breaking_news_at: {
    type: Date,
    default: null
  },
  breaking_news_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  correction_history: {
    type: [{
      note: { type: String, trim: true, maxlength: 500 },
      previous_title: String,
      previous_summary: String,
      // Toàn văn nội dung trước khi sửa — trước đây chỉ lưu title/summary, không đủ để dựng lại
      // bài viết cũ hay diff nội dung thật khi có tranh chấp/khiếu nại đính chính.
      previous_content: String,
      corrected_at: { type: Date, default: Date.now },
      corrected_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    }],
    default: [],
  },
  last_corrected_at: {
    type: Date,
    default: null,
  },
  // Nhật ký chỉnh sửa nội bộ — ghi mọi lần đổi title/summary/content, kể cả khi bài chưa xuất bản
  // (khác correction_history: correction_history chỉ ghi khi bài ĐÃ công khai, phục vụ hiển thị "Đã cập nhật" cho độc giả)
  edit_history: {
    type: [{
      previous_title: String,
      previous_summary: String,
      previous_content: String,
      edited_at: { type: Date, default: Date.now },
      edited_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      // Trùng với note tương ứng bên correction_history (nếu có) — chép sang đây để màn "Lịch sử
      // phiên bản" phía Flutter đọc được ghi chú đính chính ngay tại đúng phiên bản, không phải
      // đối chiếu chéo 2 mảng riêng theo timestamp.
      note: { type: String, trim: true, maxlength: 500 },
    }],
    default: [],
  },
}, {
  collection: 'news_articles',
  timestamps: false
});

// Indexes cho performance
articleSchema.index({ source: 1, category: 1 });
articleSchema.index({ crawl_timestamp: -1 });
articleSchema.index({ publish_date: -1 });
articleSchema.index({ crawl_status: 1, quality_score: -1 });
articleSchema.index({ nlp_status: 1, crawl_timestamp: -1 });
articleSchema.index({ event_id: 1, crawl_timestamp: -1 });
articleSchema.index({ embedding_model: 1, embedding_generated_at: -1 });
articleSchema.index({ near_duplicate_hash: 1, crawl_timestamp: -1 });
articleSchema.index({ content_simhash: 1, crawl_timestamp: -1 });
articleSchema.index({ homepage_pinned: -1, homepage_pin_order: 1, crawl_timestamp: -1 });
articleSchema.index({ homepage_hidden: 1, homepage_boost: -1, crawl_timestamp: -1 });
articleSchema.index({ moderation_status: 1, moderated_at: -1, crawl_timestamp: -1 });

// Partial index riêng cho truy vấn "ứng viên gợi ý cá nhân hoá" (TwoTowerRecommendationService):
// chỉ ~7-8% số bài có embedding, và các bài đó không nằm gần đầu index crawl_timestamp thường,
// nên trước khi có index này Mongo phải quét gần hết collection (10875/12706 doc) mới gom đủ
// 250 kết quả. partialFilterExpression thu hẹp trước xuống đúng tập bài đủ điều kiện gợi ý.
articleSchema.index(
  { crawl_timestamp: -1 },
  {
    name: 'recommendation_candidates_crawl_timestamp',
    partialFilterExpression: {
      $and: [
        { moderation_status: 'approved' },
        { nlp_status: 'done' },
        { summary_status: 'done' },
        { embedding: { $exists: true } },
      ],
    },
  }
);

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
  return SOURCE_DISPLAY_NAMES[this.source] || this.source;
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

// Bộ máy crawl/NLP không phải lúc nào cũng gắn đúng tên chuyên mục chuẩn (vd gắn 'Kinh doanh' thay
// vì 'Kinh tế', 'Thế giới' thay vì 'Quốc tế') — trước đây lọc theo category so khớp CHÍNH XÁC
// chuỗi nên bấm vào tab chuẩn bị bỏ sót hàng trăm bài gắn nhãn thô khác nghĩa giống nhau. Định
// nghĩa 1 chỗ duy nhất, dùng chung cho cả lọc bài (findByFilters) lẫn danh sách tab (routes/categories.js).
// Tên chuẩn: Quốc tế / Kinh tế / Khoa học / Khác (đổi từ Thế giới / Kinh doanh / Khoa học công
// nghệ / Ý kiến trước đây — chốt lại theo yêu cầu, khớp với model phobert_news_classifier_v3).
// Đọc từ config/category-aliases.json (KHÔNG định nghĩa inline nữa) — crawler/nlp_worker.py
// (Python) cũng đọc đúng file JSON này để tự resolve category_id lúc phân loại xong, tránh lặp
// lại cùng 1 bảng alias ở 2 ngôn ngữ rồi lệch nhau dần theo thời gian.
const CATEGORY_ALIASES = require('../config/category-aliases.json');
articleSchema.statics.CATEGORY_ALIASES = CATEGORY_ALIASES;

articleSchema.statics.publishableQuery = function(extra = {}) {
  return {
    ...extra,
    $and: [
      ...(extra.$and || []),
      {
        $or: [
          { crawl_status: { $in: ['success', 'partial'] } },
          { crawl_status: { $exists: false } }
        ]
      },
      { nlp_status: 'done' },
      { summary_status: 'done' },
      { moderation_status: 'approved' },
      {
        $or: [
          { homepage_hidden: { $exists: false } },
          { homepage_hidden: false }
        ]
      },
      {
        $or: [
          { duplicate_of: { $exists: false } },
          { duplicate_of: null },
          { duplicate_of: '' }
        ]
      }
    ]
  };
};

function sourceDisplayExpression() {
  return {
    $switch: {
      branches: [
        { case: { $eq: ['$source', 'vnexpress'] }, then: 'VnExpress' },
        { case: { $eq: ['$source', 'vietnamnet'] }, then: 'Vietnamnet' },
        { case: { $eq: ['$source', 'tuoitre'] }, then: 'Tuổi Trẻ' },
        { case: { $eq: ['$source', 'thanhnien'] }, then: 'Thanh Niên' },
        { case: { $eq: ['$source', 'dantri'] }, then: 'Dân Trí' }
      ],
      default: '$source'
    }
  };
}

// Chọn ngẫu nhiên 1 phần tử trong danh sách theo trọng số ranking_score (điểm càng cao càng
// dễ trúng, nhưng không còn gần như chắc chắn như lấy top theo thứ tự cố định) — mục đích để
// trang chủ thực sự đổi khác giữa các lần refresh thay vì luôn trả về đúng top-N theo điểm số.
function weightedRandomIndex(articles) {
  const weights = articles.map(a => Math.max(0.001, a.ranking_score || 0.001));
  const total = weights.reduce((sum, w) => sum + w, 0);
  let r = Math.random() * total;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i];
    if (r <= 0) return i;
  }
  return weights.length - 1;
}

function balanceArticlesBySource(candidates, size, maxConsecutive = 2) {
  const groups = new Map();
  for (const article of candidates) {
    const source = article.source || 'unknown';
    if (!groups.has(source)) groups.set(source, []);
    groups.get(source).push(article);
  }

  const picked = [];
  const sourceCounts = new Map();
  const sourceCount = Math.max(groups.size, 1);
  const softTargetPerSource = Math.max(2, Math.ceil(size / sourceCount) + 2);
  const hardCapPerSource = Math.max(4, Math.ceil(size * 0.42));

  const wouldRepeatTooMuch = (source) => {
    if (picked.length < maxConsecutive) return false;
    return picked.slice(-maxConsecutive).every(article => article.source === source);
  };

  while (picked.length < size) {
    const available = [...groups.entries()]
      .filter(([, articles]) => articles.length > 0)
      .map(([source, articles]) => ({
        source,
        articles,
        used: sourceCounts.get(source) || 0,
        topScore: articles[0].ranking_score || 0
      }))
      .sort((a, b) => {
        const adjustedA = a.topScore - Math.max(0, a.used - softTargetPerSource) * 0.12 - a.used * 0.015;
        const adjustedB = b.topScore - Math.max(0, b.used - softTargetPerSource) * 0.12 - b.used * 0.015;
        return adjustedB - adjustedA;
      });

    if (available.length === 0) break;

    let chosen = available.find(item =>
      !wouldRepeatTooMuch(item.source) &&
      (item.used < hardCapPerSource || groups.size === 1)
    );
    if (!chosen) chosen = available[0];

    const pickIdx = weightedRandomIndex(chosen.articles);
    const article = chosen.articles.splice(pickIdx, 1)[0];
    picked.push(article);
    sourceCounts.set(chosen.source, (sourceCounts.get(chosen.source) || 0) + 1);
  }

  return picked;
}

// Cắt thêm `content` khỏi danh sách trang chủ — màn chi tiết bài viết tự gọi API riêng
// (GET /articles/:id qua ArticleProvider.getArticleById) để lấy đủ dữ liệu ngay khi mở, KHÔNG
// dùng lại object đã có sẵn từ danh sách, nên gửi kèm content ở đây chỉ tốn băng thông/thời gian
// dựng mà không phục vụ gì — content thường dài gấp hàng chục lần phần tóm tắt thực sự hiển thị.
const HOMEPAGE_LIST_FIELD_PROJECTION_EXCLUDE = { ...PUBLIC_FIELD_PROJECTION_EXCLUDE, content: 0 };

// Lấy tập ứng viên trang chủ đã chấm điểm + đủ dữ liệu hiển thị (không có content) — đây là phần
// TỐN TÀI NGUYÊN NHẤT (aggregate pipeline, có thể thử tới 4 cửa sổ thời gian nối tiếp nếu cửa sổ
// hẹp không đủ bài). Tách riêng khỏi bước chọn batch cuối (selectHomepageBatch) để nơi gọi (routes/
// articles.js) cache ĐÚNG phần đắt này trong vài phút, còn bước chọn/xáo trộn/loại bài đã đọc (rẻ,
// thuần JS, không đụng DB) luôn chạy MỚI mỗi request — vừa nhanh vừa đảm bảo mỗi lần tải lại không
// lặp lại y hệt danh sách cũ, kể cả khi pool phía dưới đang được dùng lại từ cache.
articleSchema.statics.getHomepageCandidatePool = async function(query, poolSize) {
  // Bắt đầu từ cửa sổ hẹp (3 ngày) — recencyScore đã suy giảm rất mạnh sau 72 giờ (nửa chu kỳ
  // trong công thức) nên bài ngoài 3 ngày hiếm khi lọt top dù có mặt trong tập ứng viên; hẹp cửa
  // sổ giúp giảm hẳn số bài phải tính điểm+sắp xếp (vài trăm thay vì hàng nghìn) mà không đổi kết
  // quả trong trường hợp thường gặp — chỉ mở rộng dần khi cửa sổ hẹp không đủ 10 bài.
  const recentWindows = [3, 30, 90, 365];
  let candidates = [];
  let usedQuery = query;

  for (const days of recentWindows) {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
      .toISOString().substring(0, 19).replace('T', ' ');
    usedQuery = {
      ...query,
      crawl_timestamp: { $gte: since },
      $and: [
        ...(query.$and || []),
        {
          $or: [
            { homepage_hidden: { $exists: false } },
            { homepage_hidden: false }
          ]
        }
      ]
    };

    // Tính ranking_score trên bản RÚT GỌN (chỉ vài field số cần cho công thức) rồi mới sort/limit
    // — trước đây $addFields/$sort chạy trên nguyên văn bài viết (content/summary/tags...), với
    // ~3600+ bài trong cửa sổ 30 ngày khiến sort phải xử lý hàng chục MB dữ liệu không cần thiết
    // cho việc tính điểm, đo thực tế mất 10-15s. Object rút gọn này chỉ còn vài field số/ngày
    // tháng, sort xong mới lấy nguyên văn cho ĐÚNG nhóm bài thắng cuộc (tối đa `$limit` bài) ở
    // bước hydrate bên dưới, không đổi công thức hay thứ tự kết quả cuối cùng.
    const scored = await this.aggregate([
      { $match: usedQuery },
      {
        $project: {
          source: 1,
          crawl_timestamp: 1,
          sourceDisplayName: sourceDisplayExpression(),
          view_count: { $convert: { input: { $ifNull: ['$view_count', 0] }, to: 'double', onError: 0, onNull: 0 } },
          quality_score: { $convert: { input: { $ifNull: ['$quality_score', 0] }, to: 'double', onError: 0, onNull: 0 } },
          homepage_pinned: { $ifNull: ['$homepage_pinned', false] },
          homepage_pin_order: { $convert: { input: { $ifNull: ['$homepage_pin_order', 1000] }, to: 'double', onError: 1000, onNull: 1000 } },
          homepage_boost: { $convert: { input: { $ifNull: ['$homepage_boost', 0] }, to: 'double', onError: 0, onNull: 0 } },
          crawlDate: {
            $dateFromString: {
              dateString: '$crawl_timestamp',
              format: '%Y-%m-%d %H:%M:%S',
              onError: null,
              onNull: null
            }
          }
        }
      },
      {
        $addFields: {
          ageHours: {
            $cond: [
              { $ifNull: ['$crawlDate', false] },
              { $divide: [{ $subtract: [new Date(), '$crawlDate'] }, 3600000] },
              9999
            ]
          }
        }
      },
      {
        $addFields: {
          recencyScore: { $exp: { $multiply: [-1, { $divide: ['$ageHours', 72] }] } },
          popularityScore: { $min: [1, { $divide: [{ $ln: { $add: ['$view_count', 1] } }, Math.log(1000)] }] },
          qualityScoreNorm: { $divide: ['$quality_score', 100] },
          editorialBoostScore: { $divide: ['$homepage_boost', 100] },
          randomJitter: { $multiply: [{ $rand: {} }, 0.03] }
        }
      },
      {
        $addFields: {
          ranking_score: {
            $add: [
              { $multiply: ['$recencyScore', 0.60] },
              { $multiply: ['$popularityScore', 0.25] },
              { $multiply: ['$qualityScoreNorm', 0.12] },
              { $multiply: ['$editorialBoostScore', 0.20] },
              '$randomJitter'
            ]
          }
        }
      },
      { $sort: { homepage_pinned: -1, homepage_pin_order: 1, ranking_score: -1, crawl_timestamp: -1 } },
      { $limit: Math.max(poolSize, 120) },
      // Bỏ hết field trung gian (ageHours/recencyScore/...) đã dùng xong nhiệm vụ tính điểm —
      // chỉ mang đúng phần cần dùng lại ở bước hydrate/sắp bài nguồn sang.
      {
        $project: {
          sourceDisplayName: 1,
          view_count: 1,
          quality_score: 1,
          homepage_pinned: 1,
          homepage_pin_order: 1,
          homepage_boost: 1,
          ranking_score: 1
        }
      }
    ], { allowDiskUse: true });

    // Hydrate: lấy nguyên văn bài viết (content/summary/tags/ảnh...) CHỈ cho đúng nhóm đã thắng ở
    // bước tính điểm phía trên — giữ thứ tự đã sort bằng cách map lại theo `scored` (kết quả
    // .find({_id:{$in:...}}) không đảm bảo giữ đúng thứ tự $in).
    if (scored.length === 0) {
      candidates = [];
    } else {
      const scoreById = new Map(scored.map((s) => [String(s._id), s]));
      // Loại field nội bộ NGAY TỪ QUERY (thay vì lấy về đủ rồi mới stripInternalFields ở cuối) —
      // giảm dung lượng truyền qua mạng cho đúng nhóm bài thắng cuộc, nhất là edit_history/
      // correction_history có thể khá nặng với bài đã sửa nhiều lần.
      const fullDocs = await this.find(
        { _id: { $in: scored.map((s) => s._id) } },
        HOMEPAGE_LIST_FIELD_PROJECTION_EXCLUDE
      ).lean();
      const fullById = new Map(fullDocs.map((d) => [String(d._id), d]));
      candidates = scored
        .map((s) => {
          const full = fullById.get(String(s._id));
          if (!full) return null; // hiếm gặp: bài bị xoá giữa 2 lượt query
          return {
            ...full,
            id: full._id,
            sourceDisplayName: s.sourceDisplayName,
            view_count: s.view_count,
            quality_score: s.quality_score,
            homepage_pinned: s.homepage_pinned,
            homepage_pin_order: s.homepage_pin_order,
            homepage_boost: s.homepage_boost,
            ranking_score: s.ranking_score
          };
        })
        .filter(Boolean);
    }

    if (candidates.length >= Math.min(poolSize, 10)) break;
  }

  if (candidates.length === 0) {
    usedQuery = {
      ...query,
      $and: [
        ...(query.$and || []),
        {
          $or: [
            { homepage_hidden: { $exists: false } },
            { homepage_hidden: false }
          ]
        }
      ]
    };
    candidates = await this.aggregate([
      { $match: usedQuery },
      // Nhánh hiếm gặp (0 bài kể cả cửa sổ 365 ngày) trước đây KHÔNG có $project nên trả nguyên
      // văn document — vẫn phải loại content/field nội bộ như nhánh chính để nhất quán.
      { $project: { ...HOMEPAGE_LIST_FIELD_PROJECTION_EXCLUDE, _id: 1 } },
      {
        $addFields: {
          id: '$_id',
          sourceDisplayName: sourceDisplayExpression(),
          view_count: { $convert: { input: { $ifNull: ['$view_count', 0] }, to: 'double', onError: 0, onNull: 0 } },
          homepage_pinned: { $ifNull: ['$homepage_pinned', false] },
          homepage_pin_order: { $convert: { input: { $ifNull: ['$homepage_pin_order', 1000] }, to: 'double', onError: 1000, onNull: 1000 } },
          ranking_score: 0
        }
      },
      { $sort: { homepage_pinned: -1, homepage_pin_order: 1, crawl_timestamp: -1 } },
      { $limit: Math.max(poolSize, 120) }
    ], { allowDiskUse: true });
  }

  return {
    candidates,
    total: await this.countDocuments(usedQuery)
  };
};

// Chọn batch cuối cùng để hiển thị từ 1 candidate pool đã có sẵn (từ getHomepageCandidatePool,
// có thể đến từ cache) — thuần JS, không đụng DB, nên luôn RẺ để chạy mới mỗi request. loại bỏ
// excludeIds (bài đã đọc/đã hiện ở lần tải trước) NGAY TẠI ĐÂY thay vì lúc query DB, để pool phía
// trên có thể dùng chung/cache được giữa nhiều user khác nhau mà vẫn đảm bảo mỗi người nhận đúng
// danh sách đã loại trừ riêng của họ.
articleSchema.statics.selectHomepageBatch = function(candidates, batchSize, excludeIds = []) {
  const excludeSet = excludeIds.length > 0 ? new Set(excludeIds.map(String)) : null;
  const pool = excludeSet
    ? candidates.filter((article) => !excludeSet.has(String(article._id)))
    : candidates;

  const pinned = pool
    .filter(article => article.homepage_pinned)
    .sort((a, b) => (a.homepage_pin_order || 1000) - (b.homepage_pin_order || 1000));
  const pinnedIds = new Set(pinned.map(article => article._id));
  const normalCandidates = pool.filter(article => !pinnedIds.has(article._id));
  const remainingSlots = Math.max(0, batchSize - pinned.length);

  return [
    ...pinned.slice(0, batchSize),
    ...balanceArticlesBySource(normalCandidates, remainingSlots)
  ].slice(0, batchSize).map(stripInternalFields);
};

// Giữ nguyên chữ ký/hành vi cũ cho các nơi gọi khác (routes/admin/homepage.js preview) — gộp lại
// đúng 2 bước trên, không cache (route đó không cần, mỗi lần bấm xem trước dữ liệu mới nhất).
articleSchema.statics.buildHomepageFeed = async function(query, batchSize) {
  const { candidates, total } = await this.getHomepageCandidatePool(query, Math.max(batchSize * 5, 120));
  return {
    articles: this.selectHomepageBatch(candidates, batchSize),
    total
  };
};

// Static methods
articleSchema.statics.findByFilters = async function(filters = {}, options = {}) {
  const { search, date, page = 1, limit = 20, randomize = false, includePending = false } = filters;
  // category/source tới thẳng từ req.query — Express dùng qs parser, nên
  // ?category[$ne]=null sẽ deserialize thành object { $ne: 'null' } thay vì chuỗi. Nếu không ép
  // kiểu, object đó bị gán thẳng vào query Mongo bên dưới (query.category = category), thành toán
  // tử Mongo tuỳ ý (NoSQL injection) — ép về string, giá trị không phải string coi như không lọc.
  const category = typeof filters.category === 'string' ? filters.category : undefined;
  const source = typeof filters.source === 'string' ? filters.source : undefined;
  const skip = (page - 1) * limit;

  let query = {};

  if (category && category !== 'Tất cả') {
    const aliases = CATEGORY_ALIASES[category];
    query.category = aliases ? { $in: [category, ...aliases] } : category;
  }

  if (source && source !== 'Tất cả') {
    const sourceMap = {
      'Dân Trí': 'dantri',
      'VnExpress': 'vnexpress',
      'Vietnamnet': 'vietnamnet',
      'Tuổi Trẻ': 'tuoitre',
      'Thanh Niên': 'thanhnien'
    };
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

  if (!includePending) {
    query = this.publishableQuery(query);
  }

  if (search) {
    const escaped = escapeRegex(search);
    const phraseRegex = new RegExp(escaped, 'i');
    const tokens = search
      .split(/\s+/)
      .map(token => token.trim())
      .filter(token => token.length >= 2)
      .slice(0, 6);
    const tokenRegexes = tokens.map(token => new RegExp(escapeRegex(token), 'i'));
    const titleTokenScoreExpr = tokenRegexes.length
      ? {
          $add: tokenRegexes.map(regex => ({
            $cond: [{ $regexMatch: { input: '$safeTitle', regex } }, 1, 0]
          }))
        }
      : 0;
    const summaryTokenScoreExpr = tokenRegexes.length
      ? {
          $add: tokenRegexes.map(regex => ({
            $cond: [{ $regexMatch: { input: '$safeSummary', regex } }, 1, 0]
          }))
        }
      : 0;

    const searchPipeline = [
      { $match: query },
      {
        $addFields: {
          textScore: { $meta: 'textScore' },
          sourceDisplayName: sourceDisplayExpression(),
          safeTitle: { $ifNull: ['$title', ''] },
          safeSummary: { $ifNull: ['$summary', ''] },
          safeCategory: { $ifNull: ['$category', ''] },
          safeSource: { $ifNull: ['$source', ''] },
          safeTags: { $ifNull: ['$tags', []] },
          view_count: {
            $convert: {
              input: { $ifNull: ['$view_count', 0] },
              to: 'double',
              onError: 0,
              onNull: 0
            }
          },
          quality_score: {
            $convert: {
              input: { $ifNull: ['$quality_score', 0] },
              to: 'double',
              onError: 0,
              onNull: 0
            }
          },
          searchDate: searchDateExpression()
        }
      },
      {
        $addFields: {
          exactTitleMatch: {
            $cond: [{ $regexMatch: { input: '$safeTitle', regex: phraseRegex } }, 1, 0]
          },
          summaryPhraseMatch: {
            $cond: [{ $regexMatch: { input: '$safeSummary', regex: phraseRegex } }, 1, 0]
          },
          categoryMatch: {
            $cond: [{ $regexMatch: { input: '$safeCategory', regex: phraseRegex } }, 1, 0]
          },
          sourceMatch: {
            $cond: [{ $regexMatch: { input: '$safeSource', regex: phraseRegex } }, 1, 0]
          },
          tagPhraseMatches: {
            $size: {
              $filter: {
                input: '$safeTags',
                as: 'tag',
                cond: { $regexMatch: { input: '$$tag', regex: phraseRegex } }
              }
            }
          },
          titleTokenMatches: titleTokenScoreExpr,
          summaryTokenMatches: summaryTokenScoreExpr,
          ageHours: {
            $cond: [
              { $ifNull: ['$searchDate', false] },
              { $divide: [{ $subtract: [new Date(), '$searchDate'] }, 3600000] },
              9999
            ]
          }
        }
      },
      {
        $addFields: {
          recencyScore: { $exp: { $multiply: [-1, { $divide: ['$ageHours', 96] }] } },
          popularityScore: {
            $min: [1, { $divide: [{ $ln: { $add: ['$view_count', 1] } }, Math.log(5000)] }]
          },
          qualityScoreNorm: { $divide: ['$quality_score', 100] },
          fieldRelevanceScore: {
            $add: [
              { $multiply: ['$exactTitleMatch', 8] },
              { $multiply: ['$titleTokenMatches', 1.8] },
              { $multiply: ['$tagPhraseMatches', 5] },
              { $multiply: ['$categoryMatch', 4] },
              { $multiply: ['$summaryPhraseMatch', 3] },
              { $multiply: ['$summaryTokenMatches', 0.7] },
              { $multiply: ['$sourceMatch', 1.5] }
            ]
          }
        }
      },
      {
        $addFields: {
          search_rank: {
            $add: [
              { $multiply: ['$textScore', 1.4] },
              '$fieldRelevanceScore',
              { $multiply: ['$recencyScore', 1.2] },
              { $multiply: ['$popularityScore', 0.8] },
              { $multiply: ['$qualityScoreNorm', 0.5] }
            ]
          }
        }
      },
      { $sort: { search_rank: -1, recencyScore: -1, view_count: -1 } },
      {
        $facet: {
          articles: [
            { $skip: skip },
            { $limit: parseInt(limit) },
            {
              $project: {
                safeTitle: 0,
                safeSummary: 0,
                safeCategory: 0,
                safeSource: 0,
                safeTags: 0,
                searchDate: 0,
                ...PUBLIC_FIELD_PROJECTION_EXCLUDE
              }
            }
          ],
          meta: [{ $count: 'total' }]
        }
      }
    ];

    const [result] = await this.aggregate(searchPipeline);
    let articles = result?.articles || [];
    let total = result?.meta?.[0]?.total || 0;
    let ranking = 'smart_text_recency_popularity_quality';

    if (total === 0) {
      const fallbackQuery = { ...query };
      delete fallbackQuery.$text;
      fallbackQuery.$or = [
        { title: phraseRegex },
        { summary: phraseRegex },
        { category: phraseRegex },
        { tags: phraseRegex },
        { source: phraseRegex }
      ];

      const [fallbackArticles, fallbackTotal] = await Promise.all([
        this.find(fallbackQuery)
          .select(PUBLIC_FIELD_EXCLUSION)
          .sort({ crawl_timestamp: -1, view_count: -1, quality_score: -1 })
          .skip(skip)
          .limit(parseInt(limit))
          .lean(),
        this.countDocuments(fallbackQuery)
      ]);
      articles = fallbackArticles;
      total = fallbackTotal;
      ranking = 'smart_regex_fallback_recency_popularity';
    }

    return {
      articles,
      pagination: {
        currentPage: page,
        totalPages: Math.ceil(total / limit),
        total,
        hasMore: page < Math.ceil(total / limit),
        ranking
      }
    };
  }

  // 🎲 RANDOM MODE: Dành cho trang chủ
  if (randomize && !search) {
    if (page === 1) {
      const batchSize = 50;
      // Loại bài user đã đọc (đăng nhập: từ ReadingHistory; khách vãng lai: id gửi từ cache local)
      // — đặt _id vào chính query truyền cho buildHomepageFeed() vì hàm đó đã spread ...query vào
      // $match ở cả nhánh có cửa sổ thời gian lẫn nhánh fallback, không cần đổi chữ ký hàm.
      if (Array.isArray(options.excludeArticleIds) && options.excludeArticleIds.length > 0) {
        query._id = { $nin: options.excludeArticleIds };
      }
      const { articles, total } = await this.buildHomepageFeed(query, batchSize);

      return {
        articles,
        pagination: {
          currentPage: 1,
          totalPages: Math.ceil(batchSize / limit), // 5 pages
          total: Math.min(total, batchSize), // Client chỉ cần biết batch size
          hasMore: false, // Không có page 2 từ server
          isBatch: true, // Flag để client biết đây là batch mode
          batchSize,
          ranking: 'recency_popularity_quality_source_balanced'
        }
      };
    }

    // Page 2+: Không nên gọi đến đây (client tự pagination)
    // Nhưng nếu có thì fallback về normal mode
  }

  // 📝 NORMAL MODE: Sort theo timestamp như cũ
  const sortOptions = search
    ? { score: { $meta: 'textScore' }, crawl_timestamp: -1 }
    : { crawl_timestamp: -1 };

  const projection = search
    ? { score: { $meta: 'textScore' }, ...PUBLIC_FIELD_PROJECTION_EXCLUDE }
    : PUBLIC_FIELD_PROJECTION_EXCLUDE;
  const [articles, total] = await Promise.all([
    this.find(query, projection)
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
  const publishableQuery = this.publishableQuery();
  const [
    totalArticles,
    sourceStats,
    categoryStats,
    todayCount,
    topCategory
  ] = await Promise.all([
    this.countDocuments(publishableQuery),
    this.aggregate([
      { $match: publishableQuery },
      { $group: { _id: '$source', count: { $sum: 1 } } }
    ]),
    this.aggregate([
      { $match: publishableQuery },
      { $group: { _id: '$category', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]),
    this.countDocuments({
      ...publishableQuery,
      crawl_timestamp: {
        $gte: new Date().toISOString().substring(0, 10)
      }
    }),
    this.aggregate([
      { $match: publishableQuery },
      { $group: { _id: '$category', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 1 }
    ])
  ]);
  
  const sourceBreakdown = {};
  sourceStats.forEach(stat => {
    const name = SOURCE_DISPLAY_NAMES[stat._id] || stat._id;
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
// ⚡ Không cần method này nữa - dùng $inc atomic operation ở route
// articleSchema.methods.incrementViewCount đã được thay thế bởi:
// Article.findByIdAndUpdate(id, { $inc: { view_count: 1 } })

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
module.exports.PUBLIC_FIELD_EXCLUSION = PUBLIC_FIELD_EXCLUSION;
module.exports.PUBLIC_FIELD_PROJECTION_EXCLUDE = PUBLIC_FIELD_PROJECTION_EXCLUDE;
module.exports.stripInternalFields = stripInternalFields;
