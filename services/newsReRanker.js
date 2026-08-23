const Article = require('../models/Article');
const ReadingHistory = require('../models/ReadingHistory');
const RecommendationEvent = require('../models/RecommendationEvent');

class NewsReRanker {
  static hoursSince(dateValue) {
    if (!dateValue) return 9999;
    const parsed = dateValue instanceof Date
      ? dateValue
      : new Date(String(dateValue).replace(' ', 'T'));
    if (Number.isNaN(parsed.getTime())) return 9999;
    return Math.max(0, (Date.now() - parsed.getTime()) / 3600000);
  }

  static articleKey(article, key) {
    const value = article?.[key];
    return value ? String(value) : '';
  }

  static async buildReadContext(userId, maxHistory = 300) {
    // Bài đã ĐỌC (readSuppression bên dưới) không đủ để trang chủ có cảm giác "mới" mỗi lần tải
    // lại — 1 bài mới hiện ra ở đầu feed nhưng CHƯA ai bấm vào vẫn cứ đứng nguyên vị trí đó mãi
    // vì thuật toán chấm điểm hoàn toàn xác định (deterministic), không có gì thay đổi giữa 2
    // lượt gọi liên tiếp nếu lịch sử đọc chưa đổi. Lấy thêm sự kiện 'impression' (đã HIỂN THỊ,
    // chưa chắc đã đọc) ghi nhận sẵn ở routes/personalization.js mỗi lần trả feed, để phạt NHẸ
    // và chỉ trong thời gian NGẮN (xem impressionSuppression) — đủ để tải lại thấy thứ tự khác,
    // nhưng không giấu biệt bài đó như readSuppression làm với bài đã đọc thật.
    const [readHistory, recentImpressions] = await Promise.all([
      ReadingHistory.find({ userId })
        .sort({ lastReadAt: -1 })
        .limit(maxHistory)
        .select('articleId lastReadAt timeSpent completedReading readingProgress')
        .lean(),
      RecommendationEvent.find({
        userId,
        eventType: 'impression',
        occurredAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      })
        .sort({ occurredAt: -1 })
        .limit(500)
        .select('articleId occurredAt')
        .lean(),
    ]);

    const impressionMeta = new Map();
    for (const event of recentImpressions) {
      const id = String(event.articleId);
      // Đã sort occurredAt giảm dần — lần gặp đầu tiên của 1 articleId chính là lần hiển thị
      // GẦN NHẤT, giữ đúng lần đó (bỏ qua các lần hiển thị cũ hơn của cùng bài).
      if (!impressionMeta.has(id)) impressionMeta.set(id, event.occurredAt);
    }

    const readIds = readHistory.map(item => String(item.articleId));
    const readMeta = new Map(readHistory.map(item => [String(item.articleId), item]));
    if (readIds.length === 0) {
      return {
        readIds: new Set(),
        readMeta,
        eventIds: new Set(),
        duplicateKeys: new Set(),
        impressionMeta,
      };
    }

    const readArticles = await Article.find({ _id: { $in: readIds } })
      .select('_id event_id duplicate_of near_duplicate_hash content_hash')
      .lean();

    const eventIds = new Set();
    const duplicateKeys = new Set();
    for (const article of readArticles) {
      if (article.event_id) eventIds.add(String(article.event_id));
      for (const key of ['duplicate_of', 'near_duplicate_hash', 'content_hash']) {
        const value = this.articleKey(article, key);
        if (value) duplicateKeys.add(value);
      }
    }

    return {
      readIds: new Set(readIds),
      readMeta,
      eventIds,
      duplicateKeys,
      impressionMeta,
    };
  }

  // Phạt NHẸ + NGẮN HẠN cho bài vừa mới HIỂN THỊ (chưa chắc đã đọc) — khác hẳn readSuppression
  // (phạt nặng + kéo dài ngày cho bài đã đọc thật). Chỉ cần đủ để lượt tải lại kế tiếp trong cùng
  // phiên xem thấy thứ tự khác đi; sau 24h coi như hết hạn, bài có thể trở lại vị trí cũ bình
  // thường (không giấu vĩnh viễn chỉ vì từng lướt qua).
  static impressionSuppression(article, readContext) {
    const id = String(article._id || article.id || '');
    const lastImpressionAt = readContext.impressionMeta.get(id);
    if (!lastImpressionAt) return 1;

    const hours = this.hoursSince(lastImpressionAt);
    if (hours <= 1) return 0.25;
    if (hours <= 6) return 0.55;
    if (hours <= 24) return 0.8;
    return 1;
  }

  static readSuppression(article, readContext) {
    const id = String(article._id || article.id || '');
    const readMeta = readContext.readMeta.get(id);
    if (!readMeta) return 1;

    const hours = this.hoursSince(readMeta.lastReadAt);
    if (hours <= 24) return 0.03;
    if (hours <= 72) return 0.08;
    if (hours <= 168) return 0.15;
    return 0.30;
  }

  static eventFatigue(article, readContext) {
    if (article.event_id && readContext.eventIds.has(String(article.event_id))) {
      return 0.35;
    }

    for (const key of ['duplicate_of', 'near_duplicate_hash', 'content_hash']) {
      const value = this.articleKey(article, key);
      if (value && readContext.duplicateKeys.has(value)) return 0.45;
    }

    return 1;
  }

  // homepage_boost (0-100, admin chỉnh ở admin_homepage_screen.dart) trước đây CHỈ được
  // Article.getHomepageCandidatePool() đọc — hàm đó chỉ phục vụ khách CHƯA đăng nhập
  // (routes/articles.js's isHomepage branch) và màn xem trước của admin, KHÔNG đụng tới luồng
  // /personalization/feed mà mọi user đã đăng nhập đang dùng làm trang chủ chính. Nên "boost"
  // hoàn toàn vô tác dụng với đa số người dùng thật. Áp cùng mức trọng số 20% mà bên kia đã dùng
  // (editorialBoostScore = homepage_boost/100, nhân hệ số 0.20 vào ranking_score) — ở đây quy về
  // 1 hệ số nhân nhẹ lên điểm đã có (không thay hẳn công thức) để không lấn át cá nhân hoá.
  static editorialBoost(article) {
    const boost = Number(article.homepage_boost || 0);
    if (!boost) return 1;
    return 1 + Math.min(1, boost / 100) * 0.3;
  }

  static diversityPenalty(article, selected, counters) {
    const source = article.source || 'unknown';
    const category = article.category || 'unknown';
    const eventId = article.event_id ? String(article.event_id) : '';

    const sourceCount = counters.source.get(source) || 0;
    const categoryCount = counters.category.get(category) || 0;
    const eventCount = eventId ? (counters.event.get(eventId) || 0) : 0;

    let penalty = 1;
    penalty -= Math.min(0.32, sourceCount * 0.08);
    penalty -= Math.min(0.24, categoryCount * 0.05);
    if (eventCount > 0) penalty -= Math.min(0.45, eventCount * 0.22);

    // Stronger source balancing in the first screenful.
    if (selected.length < 10 && sourceCount >= 3) penalty *= 0.65;

    return Math.max(0.45, penalty);
  }

  static incrementCounters(article, counters) {
    const source = article.source || 'unknown';
    const category = article.category || 'unknown';
    const eventId = article.event_id ? String(article.event_id) : '';

    counters.source.set(source, (counters.source.get(source) || 0) + 1);
    counters.category.set(category, (counters.category.get(category) || 0) + 1);
    if (eventId) counters.event.set(eventId, (counters.event.get(eventId) || 0) + 1);
  }

  static baseScore(item) {
    return Number(item.scores?.adjusted ?? item.scores?.final ?? item.scores?.ml ?? 0);
  }

  static async rerank(userId, recommendations, options = {}) {
    const { limit = 50, includeRead = false } = options;
    if (!Array.isArray(recommendations) || recommendations.length === 0) return [];

    const readContext = await this.buildReadContext(userId);
    const counters = {
      source: new Map(),
      category: new Map(),
      event: new Map(),
    };

    const sorted = [...recommendations].sort((a, b) => this.baseScore(b) - this.baseScore(a));
    const selected = [];

    for (const item of sorted) {
      const article = item.article || {};
      const readPenalty = this.readSuppression(article, readContext);
      if (!includeRead && readPenalty < 1) continue;

      const fatiguePenalty = this.eventFatigue(article, readContext);
      const diversityPenalty = this.diversityPenalty(article, selected, counters);
      const impressionPenalty = this.impressionSuppression(article, readContext);
      const editorialBoost = this.editorialBoost(article);
      const newsAdjusted =
        this.baseScore(item) * readPenalty * fatiguePenalty * diversityPenalty * impressionPenalty * editorialBoost;

      selected.push({
        ...item,
        scores: {
          ...item.scores,
          editorialBoost,
          impressionSuppression: impressionPenalty,
          readSuppression: readPenalty,
          eventFatigue: fatiguePenalty,
          newsDiversity: diversityPenalty,
          adjustedBeforeNewsRanker: this.baseScore(item),
          adjusted: newsAdjusted,
          final: newsAdjusted,
        },
      });
      this.incrementCounters(article, counters);
      // CỐ Ý không break sớm khi đủ `limit` — nếu dừng ngay đây, các bài bị phạt điểm nặng
      // (readSuppression/impressionSuppression/eventFatigue) chỉ bị xáo lại VỊ TRÍ trong đúng
      // nhóm top-`limit` ban đầu (theo điểm gốc chưa phạt), không bao giờ nhường chỗ cho ứng
      // viên xếp hạng thấp hơn nhưng chưa bị phạt gì — đây chính là lý do trang chủ "khoá cứng"
      // hiển thị y hệt dù tải lại nhiều lần. Duyệt hết toàn bộ candidate pool truyền vào rồi mới
      // sort lại + cắt limit ở dưới, để bài bị phạt thực sự có thể bị thay thế.
    }

    return selected.sort((a, b) => this.baseScore(b) - this.baseScore(a)).slice(0, limit);
  }
}

module.exports = NewsReRanker;
