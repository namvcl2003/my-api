// models/SystemSettings.js — singleton document (key: 'main')
const mongoose = require('mongoose');

const alertRuleSchema = new mongoose.Schema({
  enabled: { type: Boolean, default: true },
  threshold: { type: Number, default: 0 },
  _id: false,
});

const systemSettingsSchema = new mongoose.Schema({
  key: { type: String, default: 'main', unique: true },

  thresholds: {
    minQualityScore: { type: Number, default: 6 },
    moderationThreshold: { type: Number, default: 4 },
    deduplicateSimilarity: { type: Number, default: 0.85 },
    nlpConfidence: { type: Number, default: 0.8 },
    crawlIntervalMinutes: { type: Number, default: 120 },
    // Khoảng cách tối thiểu (phút) giữa 2 lần gắn cờ breaking news — chống spam thông báo đẩy
    breakingNewsCooldownMinutes: { type: Number, default: 30 },
  },

  // Chỉ giữ 2 field THẬT SỰ được đọc ở nơi khác (routes/admin/nlp.js — hiện trạng thái model NLP).
  // Đã bỏ mongoUri/redisUrl — 2 field này chưa từng được bất kỳ đoạn code nào trong hệ thống đọc:
  // DB kết nối thẳng bằng process.env.MONGODB_URI (không thể dùng 1 setting LƯU TRONG DB để quyết
  // định cách kết nối tới chính DB đó), còn Redis chưa từng được dùng ở đâu (không cả dependency
  // trong package.json).
  integrations: {
    vit5Url: { type: String, default: 'http://localhost:5000' },
    biEncoderUrl: { type: String, default: 'http://localhost:5001' },
  },

  crawler: {
    schedulerEnabled: { type: Boolean, default: false },
    cron: { type: String, default: '0 */2 * * *' },
    mode: { type: String, default: '2' },
    runOnStart: { type: Boolean, default: false },
    runNlpAfterCrawl: { type: Boolean, default: true },
    // 0 = xử lý hết bài đang chờ mỗi lần chạy (crawler/nlp_worker.py: --limit=0 nghĩa là "process
    // all"). Từng mặc định 100 khiến NLP luôn xử lý ít hơn hẳn số bài crawl về mỗi đợt — lịch
    // crawl (mặc định mỗi 30 phút) chạy dày hơn nhiều so với tốc độ NLP dọn hết 100 bài/lần, nên
    // backlog tích tụ dần tới hàng nghìn bài theo thời gian.
    nlpLimit: { type: Number, default: 0 },
  },

  recommender: {
    strategy: {
      type: String,
      enum: ['latest', 'trending', 'rule_based', 'two_tower', 'hybrid'],
      default: 'hybrid',
    },
    allowClientOverride: { type: Boolean, default: true },
  },

  // Model embedding dùng cho tìm kiếm ngữ nghĩa (GET /api/articles/search/semantic) khi request
  // KHÔNG tự chỉ định ?model= — 'bkai' là model chính đang chạy thật (768 chiều), 'aiteamvn' là
  // model so sánh (1024 chiều, xem services/semanticEncoderService.js MODEL_REGISTRY). Đổi ở đây
  // đổi trải nghiệm tìm kiếm cho MỌI người dùng thật — khác với tham số ?model= trên từng request
  // (chỉ dùng cho công cụ so sánh nội bộ /admin/reports/semantic-search-evaluations/compare).
  search: {
    semanticEmbeddingModel: {
      type: String,
      enum: ['bkai', 'aiteamvn'],
      default: 'bkai',
    },
  },

  notificationDigest: {
    enabled: { type: Boolean, default: false },
    cron: { type: String, default: '0 */1 * * *' },
    runOnStart: { type: Boolean, default: false },
    lookbackHours: { type: Number, default: 6 },
    maxArticles: { type: Number, default: 3 },
    minScore: { type: Number, default: 45 },
    cooldownMinutes: { type: Number, default: 60 },
  },

  // Blacklist nội dung crawl — khác sensitiveKeywords (utils/moderationRules.js, chỉ ép leo cấp
  // duyệt): bài khớp blacklist bị TỰ ĐỘNG TỪ CHỐI, không bao giờ vào hàng chờ hay xuất bản.
  // Blacklist theo nguồn thì đã có sẵn qua CrawlerSource.enabled — không lặp lại ở đây.
  contentFilters: {
    blacklistKeywords: { type: [String], default: [] },
    // Từ khoá "nhạy cảm" — chỉ ép leo cấp duyệt lên chief_editor, bài vẫn có thể được duyệt.
    // Trước đây hardcode trong utils/moderationRules.js, giờ admin tự cấu hình được. PHẢI khớp
    // DEFAULT_SENSITIVE_KEYWORDS bên đó — xem comment ở file đó để biết vì sao đã bỏ bớt 6 từ
    // quá phổ biến (an ninh/ngân sách/tai nạn/cháy/nhập viện/lừa đảo).
    sensitiveKeywords: {
      type: [String],
      default: [
        'tử vong', 'dịch bệnh', 'giết', 'án mạng', 'bắt giữ', 'khởi tố',
        'tham nhũng', 'chiến tranh', 'bạo lực', 'tự tử',
      ],
    },
  },

  // Nhuận bút — chỉ tính toán/báo cáo nội bộ, KHÔNG chuyển tiền thật qua cổng thanh toán nào.
  // Chỉ áp dụng cho bài BTV tự soạn (is_manual=true, có created_by) — bài crawl từ nguồn khác
  // không tính nhuận bút vì không phải nội dung do toà soạn viết.
  royalty: {
    ratePerArticle: { type: Number, default: 50000 },
    ratePerThousandViews: { type: Number, default: 5000 },
  },

  alertsConfig: {
    rules: {
      crawlerDown: alertRuleSchema,
      highErrorRate: alertRuleSchema,
      longNlpQueue: alertRuleSchema,
      lowDiskSpace: alertRuleSchema,
      dbSlow: alertRuleSchema,
    },
    channels: {
      email: { type: Boolean, default: false },
      webhook: { type: Boolean, default: false },
      inApp: { type: Boolean, default: true },
      webhookUrl: { type: String, default: '' },
      emailRecipients: { type: String, default: '' },
    },
  },
}, { timestamps: true });

module.exports = mongoose.model('SystemSettings', systemSettingsSchema);
