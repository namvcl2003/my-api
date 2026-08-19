const Article = require('../models/Article');
const ReadingHistory = require('../models/ReadingHistory');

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
    const readHistory = await ReadingHistory.find({ userId })
      .sort({ lastReadAt: -1 })
      .limit(maxHistory)
      .select('articleId lastReadAt timeSpent completedReading readingProgress')
      .lean();

    const readIds = readHistory.map(item => String(item.articleId));
    const readMeta = new Map(readHistory.map(item => [String(item.articleId), item]));
    if (readIds.length === 0) {
      return {
        readIds: new Set(),
        readMeta,
        eventIds: new Set(),
        duplicateKeys: new Set(),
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
    };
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
      const newsAdjusted = this.baseScore(item) * readPenalty * fatiguePenalty * diversityPenalty;

      selected.push({
        ...item,
        scores: {
          ...item.scores,
          readSuppression: readPenalty,
          eventFatigue: fatiguePenalty,
          newsDiversity: diversityPenalty,
          adjustedBeforeNewsRanker: this.baseScore(item),
          adjusted: newsAdjusted,
          final: newsAdjusted,
        },
      });
      this.incrementCounters(article, counters);

      if (selected.length >= limit) break;
    }

    return selected.sort((a, b) => this.baseScore(b) - this.baseScore(a)).slice(0, limit);
  }
}

module.exports = NewsReRanker;
