const Article = require('../models/Article');
const User = require('../models/User');
const AdminNotification = require('../models/AdminNotification');
// Audience/push helpers dùng chung với routes/admin.js và server.js — xem services/pushNotificationService.js
const { canReceivePush, uniqueTokensFromUsers, sendPushBatches } = require('./pushNotificationService');

function dateString(date) {
  return date.toISOString().substring(0, 19).replace('T', ' ');
}

function articleDate(article) {
  const raw = article.published_at || article.publish_date || article.crawl_timestamp || article.createdAt;
  if (!raw) return new Date(0);
  const date = raw instanceof Date ? raw : new Date(String(raw).replace(' ', 'T'));
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}

function normalizeQuality(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return 0;
  return n <= 1 ? n * 100 : Math.min(100, n);
}

function recencyScore(article, now = new Date()) {
  const ageHours = Math.max(0, (now - articleDate(article)) / 3600000);
  if (ageHours <= 1) return 100;
  if (ageHours <= 3) return 85;
  if (ageHours <= 6) return 70;
  if (ageHours <= 12) return 50;
  if (ageHours <= 24) return 30;
  return 10;
}

function popularityScore(article) {
  const views = Number(article.view_count || 0);
  const reactions = Number(article.reactionCount || 0);
  const bookmarks = Number(article.bookmarkCount || 0);
  const raw = views * 0.5 + reactions * 3 + bookmarks * 5;
  if (raw <= 0) return 0;
  return Math.min(100, Math.log10(raw + 1) * 24);
}

function sourceTrustScore(source) {
  return {
    vnexpress: 94,
    tuoitre: 90,
    thanhnien: 86,
    vietnamnet: 84,
    dantri: 82,
  }[source] || 72;
}

function completenessScore(article) {
  let score = 0;
  if (article.image_url) score += 35;
  if ((article.title || '').trim().length >= 24) score += 25;
  if (article.category) score += 20;
  if ((article.summary || article.ai_summary || '').trim().length >= 50) score += 20;
  return Math.min(100, score);
}

function urgencyScore(article) {
  const text = `${article.title || ''} ${article.category || ''}`.toLowerCase();
  const urgentKeywords = [
    'lừa đảo', 'tội phạm công nghệ cao', 'giá vàng', 'tai nạn', 'cháy',
    'bão', 'mưa lớn', 'ngập', 'khởi tố', 'bắt giữ', 'cảnh báo',
    'tuyển sinh', 'thi tốt nghiệp', 'đại học', 'dịch bệnh', 'sạt lở',
  ];
  const strongKeywords = [
    'khẩn', 'cảnh báo', 'lừa đảo', 'tai nạn', 'cháy', 'khởi tố',
    'bắt giữ', 'tội phạm công nghệ cao', 'bão', 'sạt lở',
  ];
  const matches = urgentKeywords.filter(keyword => text.includes(keyword));
  if (matches.length === 0) return { score: 25, matches: [] };
  const strong = matches.some(keyword => strongKeywords.includes(keyword));
  return {
    score: strong ? 90 : 70,
    matches: matches.slice(0, 4),
  };
}

function eventHotScore(article) {
  let score = article.event_id ? 45 : 0;
  if (article.homepage_pinned) score += 25;
  if (article.homepage_boost) score += Math.min(30, Number(article.homepage_boost) * 10);
  return Math.min(100, score);
}

function notificationScore(article, now = new Date()) {
  const recency = recencyScore(article, now);
  const popularity = popularityScore(article);
  const quality = normalizeQuality(article.quality_score);
  const eventHot = eventHotScore(article);
  const sourceTrust = sourceTrustScore(article.source);
  const completeness = completenessScore(article);
  const urgency = urgencyScore(article);
  const freshNewsBoost = recency >= 85 ? 8 : (recency >= 70 ? 6 : (recency >= 50 ? 3 : 0));
  const rawScore =
    (recency * 0.30) +
    (quality * 0.20) +
    (sourceTrust * 0.10) +
    (completeness * 0.10) +
    (eventHot * 0.12) +
    (popularity * 0.10) +
    (urgency.score * 0.08) +
    freshNewsBoost;
  const reasons = [];
  if (recency >= 70) reasons.push('Tin mới trong vài giờ gần đây');
  if (quality >= 75) reasons.push('Điểm chất lượng tốt');
  if (article.image_url) reasons.push('Có ảnh đại diện');
  if (eventHot >= 45) reasons.push('Có tín hiệu sự kiện/hot');
  if (popularity >= 30) reasons.push('Có tín hiệu quan tâm từ người đọc');
  if (urgency.matches.length > 0) reasons.push(`Chủ đề đáng chú ý: ${urgency.matches.join(', ')}`);
  reasons.push(`Nguồn ${article.source || 'không rõ'} có độ tin cậy ${Math.round(sourceTrust)}/100`);
  const score = Math.min(100, rawScore);
  return {
    score: Math.round(score * 10) / 10,
    recency,
    popularity: Math.round(popularity * 10) / 10,
    quality: Math.round(quality * 10) / 10,
    eventHot,
    sourceTrust,
    completeness,
    urgency: urgency.score,
    freshNewsBoost,
    reasons,
  };
}

function groupKey(article) {
  return String(article.event_id || article.near_duplicate_hash || article.content_simhash || article._id);
}

function isCategoryEnabled(user, category) {
  const categories = user.preferences?.notifications?.categories;
  if (!categories) return true;
  if (categories instanceof Map) return categories.get(category) !== false;
  return categories[category] !== false;
}

function userCanReceiveDigest(user, articles, cooldownMinutes) {
  const settings = user.preferences?.notifications || {};
  if (user.locked || user.isActive === false) return false;

  const lastSent = settings.digestLastSentAt ? new Date(settings.digestLastSentAt) : null;
  if (lastSent && Date.now() - lastSent.getTime() < cooldownMinutes * 60000) return false;

  return articles.some(article => isCategoryEnabled(user, article.category));
}

function buildDigestText(articles) {
  if (articles.length === 1) {
    return {
      title: 'Tin mới đáng chú ý',
      body: articles[0].title,
    };
  }
  const categories = [...new Set(articles.map(article => article.category).filter(Boolean))].slice(0, 3);
  return {
    title: 'Tin mới đáng chú ý',
    body: `${articles.length} tin nổi bật${categories.length ? ` về ${categories.join(', ')}` : ''} vừa được cập nhật.`,
  };
}

async function findCandidateArticles(options) {
  const now = new Date();
  const since = new Date(now.getTime() - options.lookbackHours * 3600000);
  const recentFilter = {
    $or: [
      { published_at: { $gte: since } },
      { crawl_timestamp: { $gte: dateString(since) } },
    ],
  };
  const query = Article.publishableQuery(recentFilter);

  const articles = await Article.find(query)
    .sort({ published_at: -1, crawl_timestamp: -1, view_count: -1 })
    .limit(options.candidateLimit)
    .select('_id title summary ai_summary source category view_count quality_score published_at publish_date crawl_timestamp image_url event_id near_duplicate_hash content_simhash homepage_pinned homepage_boost')
    .lean();

  const articleIds = articles.map(article => article._id.toString());
  const existing = await AdminNotification.find({
    'meta.digest': true,
    $or: [
      { articleId: { $in: articleIds } },
      { 'meta.articles.articleId': { $in: articleIds } },
    ],
    sentAt: { $gte: new Date(now.getTime() - options.resendWindowHours * 3600000) },
    status: 'sent',
  }).select('articleId meta.articles.articleId').lean();
  const alreadySent = new Set();
  for (const item of existing) {
    if (item.articleId) alreadySent.add(item.articleId.toString());
    for (const article of item.meta?.articles || []) {
      if (article.articleId) alreadySent.add(article.articleId.toString());
    }
  }

  const bestByGroup = new Map();
  let belowScoreCount = 0;
  let alreadySentCount = 0;
  for (const article of articles) {
    if (alreadySent.has(article._id.toString())) {
      alreadySentCount += 1;
      continue;
    }
    const scores = notificationScore(article, now);
    if (scores.score < options.minScore) {
      belowScoreCount += 1;
      continue;
    }
    const key = groupKey(article);
    const current = bestByGroup.get(key);
    if (!current || scores.score > current.scores.score) {
      bestByGroup.set(key, { article, scores });
    }
  }

  const candidates = [...bestByGroup.values()]
    .sort((a, b) => b.scores.score - a.scores.score)
    .slice(0, options.maxArticles);

  const [
    recentCount,
    publishableCount,
    nlpPendingCount,
    summaryPendingCount,
    moderationPendingCount,
    hiddenCount,
    duplicateCount,
  ] = await Promise.all([
    Article.countDocuments(recentFilter),
    Article.countDocuments(query),
    Article.countDocuments({ ...recentFilter, nlp_status: { $ne: 'done' } }),
    Article.countDocuments({ ...recentFilter, summary_status: { $ne: 'done' } }),
    Article.countDocuments({ ...recentFilter, moderation_status: { $ne: 'approved' } }),
    Article.countDocuments({ ...recentFilter, homepage_hidden: true }),
    Article.countDocuments({
      ...recentFilter,
      duplicate_of: { $exists: true, $nin: [null, ''] },
    }),
  ]);

  return {
    candidates,
    diagnostics: {
      lookbackHours: options.lookbackHours,
      recentCount,
      publishableCount,
      belowScoreCount,
      alreadySentCount,
      nlpPendingCount,
      summaryPendingCount,
      moderationPendingCount,
      hiddenCount,
      duplicateCount,
      minScore: options.minScore,
    },
  };
}

async function runNotificationDigest(rawOptions = {}) {
  const options = {
    lookbackHours: Number(rawOptions.lookbackHours || 6),
    maxArticles: Number(rawOptions.maxArticles || 3),
    minScore: Number(rawOptions.minScore || 45),
    cooldownMinutes: Number(rawOptions.cooldownMinutes || 60),
    candidateLimit: Number(rawOptions.candidateLimit || 200),
    resendWindowHours: Number(rawOptions.resendWindowHours || 24),
    dryRun: rawOptions.dryRun === true,
    createdBy: rawOptions.createdBy || null,
  };

  const candidateResult = await findCandidateArticles(options);
  const candidates = candidateResult.candidates;
  const articles = candidates.map(item => item.article);
  const users = await User.find({
    isActive: { $ne: false },
    locked: { $ne: true },
  }).select('_id fcmTokens preferences.notifications locked isActive').lean();
  const targetUsers = users.filter(user => userCanReceiveDigest(user, articles, options.cooldownMinutes));
  const pushUsers = targetUsers.filter(canReceivePush);
  const tokens = uniqueTokensFromUsers(pushUsers);
  const text = articles.length > 0
    ? buildDigestText(articles)
    : { title: 'Tin mới đáng chú ý', body: '' };

  const summary = {
    options,
    candidateCount: candidates.length,
    targetUserCount: targetUsers.length,
    pushUserCount: pushUsers.length,
    tokenCount: tokens.length,
    diagnostics: candidateResult.diagnostics,
    articles: candidates.map(({ article, scores }) => ({
      articleId: article._id.toString(),
      title: article.title,
      source: article.source,
      category: article.category,
      imageUrl: article.image_url || '',
      scores,
    })),
    notification: text,
    sent: false,
    fcm: { attempted: tokens.length, success: 0, failure: 0, skipped: true },
  };

  summary.diagnostics.users = {
    activeUserCount: users.length,
    targetUserCount: targetUsers.length,
    pushUserCount: pushUsers.length,
    tokenCount: tokens.length,
    noTokenUserCount: Math.max(0, targetUsers.length - pushUsers.length),
  };

  if (candidates.length === 0 || targetUsers.length === 0) {
    summary.reason = candidates.length === 0 ? 'NO_ELIGIBLE_ARTICLES' : 'NO_ELIGIBLE_USERS';
    return summary;
  }

  if (options.dryRun) {
    summary.reason = 'DRY_RUN';
    return summary;
  }

  const primary = articles[0];
  const primaryImageUrl = primary.image_url || '';
  const notif = await AdminNotification.create({
    title: text.title,
    body: text.body,
    type: candidates[0].scores.score >= 85 ? 'breaking' : 'update',
    audience: 'active',
    status: 'sent',
    sentAt: new Date(),
    targetCount: targetUsers.length,
    articleId: primary._id.toString(),
    targetUsers: targetUsers.map(user => user._id),
    createdBy: options.createdBy,
    meta: {
      digest: true,
      generatedAt: new Date(),
      articles: summary.articles,
      imageUrl: primaryImageUrl,
      category: primary.category || '',
      cooldownMinutes: options.cooldownMinutes,
      lookbackHours: options.lookbackHours,
    },
  });

  summary.fcm = await sendPushBatches({
    tokens,
    notification: {
      title: text.title,
      body: text.body,
      ...(primaryImageUrl ? { imageUrl: primaryImageUrl } : {}),
    },
    data: {
      type: 'digest',
      notifId: notif._id.toString(),
      articleId: primary._id.toString(),
      imageUrl: primaryImageUrl,
      category: primary.category || '',
    },
  });

  await User.updateMany(
    { _id: { $in: targetUsers.map(user => user._id) } },
    { $set: { 'preferences.notifications.digestLastSentAt': new Date() } }
  );

  summary.sent = true;
  summary.notificationId = notif._id.toString();
  return summary;
}

module.exports = {
  runNotificationDigest,
  notificationScore,
};
