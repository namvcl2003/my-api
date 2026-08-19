// services/recommendationService.js - Article recommendation engine

const Article = require('../models/Article');
const UserPreference = require('../models/UserPreference');
const ReadingHistory = require('../models/ReadingHistory');

class RecommendationService {
  /**
   * Calculate relevance score for an article based on user preferences
   * @param {Object} article - Article object
   * @param {Object} preferences - UserPreference object
   * @returns {number} - Score from 0-100
   */
  static calculateRelevanceScore(article, preferences) {
    let score = 0;
    let maxScore = 0;

    // Category match (40% weight)
    if (article.category) {
      const categoryScore =
        preferences.categoryInterests.get(UserPreference.sanitizeMapKey(article.category)) || 0;
      score += categoryScore * 0.4;
      maxScore += 100 * 0.4;
    }

    // Source match (20% weight)
    if (article.source) {
      const sourceScore =
        preferences.sourceInterests.get(UserPreference.sanitizeMapKey(article.source)) || 0;
      score += sourceScore * 0.2;
      maxScore += 100 * 0.2;
    }

    // Tags match (30% weight)
    if (article.tags && article.tags.length > 0) {
      let tagScoreSum = 0;
      let tagCount = 0;
      for (const tag of article.tags) {
        const tagScore = preferences.tagInterests.get(UserPreference.sanitizeMapKey(tag)) || 0;
        tagScoreSum += tagScore;
        tagCount++;
      }
      const avgTagScore = tagCount > 0 ? tagScoreSum / tagCount : 0;
      score += avgTagScore * 0.3;
      maxScore += 100 * 0.3;
    }

    // Explicit preferences (10% weight)
    if (preferences.explicitPreferences.favoriteCategories.includes(article.category)) {
      score += 10;
    }
    if (preferences.explicitPreferences.favoriteSources.includes(article.source)) {
      score += 5;
    }
    maxScore += 15;

    // Normalize to 0-100
    return maxScore > 0 ? (score / maxScore) * 100 : 0;
  }

  /**
   * Calculate recency score
   * @param {Date} publishedDate - Article publish date
   * @returns {number} - Score from 0-100
   */
  static calculateRecencyScore(publishedDate) {
    if (!publishedDate) return 10;
    const parsedDate = publishedDate instanceof Date
      ? publishedDate
      : new Date(String(publishedDate).replace(' ', 'T'));
    if (Number.isNaN(parsedDate.getTime())) return 10;

    const now = new Date();
    const ageInDays = (now - parsedDate) / (1000 * 60 * 60 * 24);

    if (ageInDays < 1) return 100;
    if (ageInDays < 3) return 80;
    if (ageInDays < 7) return 60;
    if (ageInDays < 14) return 40;
    if (ageInDays < 30) return 20;
    return 10;
  }

  /**
   * Calculate popularity score
   * @param {Object} article - Article object
   * @returns {number} - Score from 0-100
   */
  static calculatePopularityScore(article) {
    const viewCount = article.view_count || article.viewCount || 0;
    const reactionCount = (article.reactionCount || 0);
    const bookmarkCount = (article.bookmarkCount || 0);

    // Weighted popularity
    const popularityIndex = (viewCount * 0.5) + (reactionCount * 3) + (bookmarkCount * 5);

    // Normalize using logarithmic scale
    if (popularityIndex === 0) return 0;
    const score = Math.min(100, Math.log10(popularityIndex + 1) * 20);
    return score;
  }

  static getArticleDate(article) {
    return article.published_at || article.publish_date || article.crawl_timestamp;
  }

  static dateString(date) {
    return date.toISOString().substring(0, 19).replace('T', ' ');
  }

  /**
   * Calculate diversity penalty for similar articles
   * @param {Array} selectedArticles - Already selected articles
   * @param {Object} candidateArticle - Article being considered
   * @returns {number} - Penalty from 0-1 (0 = high penalty, 1 = no penalty)
   */
  static calculateDiversityPenalty(selectedArticles, candidateArticle) {
    let similarityCount = 0;
    const maxSimilar = 3;

    for (const selected of selectedArticles) {
      if (selected.category === candidateArticle.category) similarityCount++;
      if (selected.source === candidateArticle.source) similarityCount += 0.5;
    }

    const penalty = Math.max(0, 1 - (similarityCount / maxSimilar));
    return penalty;
  }

  /**
   * Get personalized recommendations for a user
   * @param {String} userId - User ID
   * @param {Object} options - Options (limit, excludeRead, etc.)
   * @returns {Array} - Recommended articles with scores
   */
  static async getRecommendations(userId, options = {}) {
    const {
      limit = 20,
      excludeRead = true,
      minScore = 20,
      categories = null,
      sources = null
    } = options;

    // Get or create user preferences and update from recent activity
    const preferences = await UserPreference.updateFromHistory(userId);

    // Build article query
    let query = {};

    // Exclude blocked categories/sources
    if (preferences.explicitPreferences.blockedCategories.length > 0) {
      query.category = { $nin: preferences.explicitPreferences.blockedCategories };
    }
    if (preferences.explicitPreferences.blockedSources.length > 0) {
      query.source = { $nin: preferences.explicitPreferences.blockedSources };
    }

    // Filter by categories/sources if specified
    if (categories) query.category = { $in: categories };
    if (sources) query.source = { $in: sources };

    // Exclude already read articles
    let excludedArticleIds = [];
    if (excludeRead) {
      const readHistory = await ReadingHistory.find({ userId })
        .select('articleId')
        .lean();
      excludedArticleIds = readHistory.map(h => h.articleId);
      if (excludedArticleIds.length > 0) {
        query._id = { $nin: excludedArticleIds };
      }
    }

    query = Article.publishableQuery(query);

    // Get candidate articles (recent articles)
    const articles = await Article.find(query)
      .select(Article.PUBLIC_FIELD_EXCLUSION)
      .sort({ published_at: -1, crawl_timestamp: -1 })
      .limit(200) // Get more candidates for better selection
      .lean();

    if (articles.length === 0) {
      return [];
    }

    // Score each article
    const scoredArticles = articles.map(article => {
      const relevanceScore = this.calculateRelevanceScore(article, preferences);
      const recencyScore = this.calculateRecencyScore(this.getArticleDate(article));
      const popularityScore = this.calculatePopularityScore(article);

      // Weighted final score
      const finalScore =
        (relevanceScore * 0.5) +
        (recencyScore * preferences.settings.recencyWeight) +
        (popularityScore * preferences.settings.popularityWeight);

      return {
        article,
        scores: {
          relevance: relevanceScore,
          recency: recencyScore,
          popularity: popularityScore,
          final: finalScore
        }
      };
    });

    // Sort by final score
    scoredArticles.sort((a, b) => b.scores.final - a.scores.final);

    // Apply diversity factor
    const selectedArticles = [];
    const diversityFactor = preferences.settings.diversityFactor;

    for (const scoredArticle of scoredArticles) {
      if (selectedArticles.length >= limit) break;
      if (scoredArticle.scores.final < minScore) continue;

      // Apply diversity penalty
      const diversityPenalty = this.calculateDiversityPenalty(
        selectedArticles.map(s => s.article),
        scoredArticle.article
      );

      const adjustedScore = scoredArticle.scores.final * (1 - diversityFactor + (diversityFactor * diversityPenalty));

      if (adjustedScore >= minScore) {
        selectedArticles.push({
          ...scoredArticle,
          scores: {
            ...scoredArticle.scores,
            diversity: diversityPenalty,
            adjusted: adjustedScore
          }
        });
      }
    }

    // Re-sort by adjusted score
    selectedArticles.sort((a, b) => b.scores.adjusted - a.scores.adjusted);

    return selectedArticles.slice(0, limit);
  }

  /**
   * Get trending articles (popular + recent)
   * @param {Object} options - Options
   * @returns {Array} - Trending articles
   */
  static async getTrending(options = {}) {
    const { limit = 10, category = null } = options;

    let query = {};
    if (category) query.category = category;

    // Get recent articles with good engagement
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    query.$or = [
      { published_at: { $gte: threeDaysAgo } },
      {
        published_at: { $exists: false },
        crawl_timestamp: { $gte: this.dateString(threeDaysAgo) }
      }
    ];
    query = Article.publishableQuery(query);

    const articles = await Article.find(query)
      .select(Article.PUBLIC_FIELD_EXCLUSION)
      .sort({ view_count: -1, published_at: -1, crawl_timestamp: -1 })
      .limit(limit)
      .lean();

    return articles.map(article => ({
      article,
      score: this.calculatePopularityScore(article)
    }));
  }

  /**
   * Get similar articles
   * @param {String} articleId - Article ID
   * @param {Number} limit - Number of similar articles
   * @returns {Array} - Similar articles
   */
  static async getSimilar(articleId, limit = 5) {
    const article = await Article.findById(articleId).lean();
    if (!article) return [];

    let query = {
      _id: { $ne: articleId },
      $or: [
        { category: article.category },
        { source: article.source },
        { tags: { $in: article.tags || [] } }
      ]
    };
    query = Article.publishableQuery(query);

    const similarArticles = await Article.find(query)
      .select(Article.PUBLIC_FIELD_EXCLUSION)
      .sort({ published_at: -1, crawl_timestamp: -1 })
      .limit(limit * 2)
      .lean();

    // Score based on similarity
    const scored = similarArticles.map(similar => {
      let score = 0;
      if (similar.category === article.category) score += 50;
      if (similar.source === article.source) score += 30;

      const commonTags = (similar.tags || []).filter(tag =>
        (article.tags || []).includes(tag)
      );
      score += commonTags.length * 10;

      return { article: similar, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit);
  }
}

module.exports = RecommendationService;
