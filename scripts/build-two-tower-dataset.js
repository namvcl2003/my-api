// scripts/build-two-tower-dataset.js

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Article = require('../models/Article');
const RecommendationEvent = require('../models/RecommendationEvent');

const POSITIVE_TYPES = new Set(['click', 'read', 'bookmark', 'reaction']);

const parseArgs = () => {
  const args = process.argv.slice(2);
  const options = {
    output: 'data/two_tower_dataset.jsonl',
    days: 90,
    limit: 50000,
    maxHistory: 30
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--output') options.output = args[++i];
    else if (arg === '--days') options.days = parseInt(args[++i], 10);
    else if (arg === '--limit') options.limit = parseInt(args[++i], 10);
    else if (arg === '--max-history') options.maxHistory = parseInt(args[++i], 10);
  }

  return options;
};

const eventWeight = (eventType) => ({
  click: 1,
  read: 1.5,
  reaction: 2,
  bookmark: 2.5
}[eventType] || 0);

const vectorAdd = (left, right, weight = 1) =>
  left.map((value, index) => value + (right[index] || 0) * weight);

const zeroVector = (dim) => Array.from({ length: dim }, () => 0);

const normalize = (vector) => {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (!norm) return vector;
  return vector.map(value => value / norm);
};

const weightedAverageEmbedding = (history, articlesById, dim) => {
  let vector = zeroVector(dim);
  let totalWeight = 0;

  for (const item of history) {
    const article = articlesById.get(item.articleId);
    if (!article?.embedding?.length) continue;
    const weight = eventWeight(item.eventType);
    if (!weight) continue;
    vector = vectorAdd(vector, article.embedding, weight);
    totalWeight += weight;
  }

  if (!totalWeight) return null;
  return normalize(vector.map(value => value / totalWeight));
};

const hoursSince = (date) => {
  if (!date) return 9999;
  const parsed = parseDate(date);
  if (Number.isNaN(parsed.getTime())) return 9999;
  return Math.max(0, (Date.now() - parsed.getTime()) / (1000 * 60 * 60));
};

const parseDate = (date) => {
  if (!date) return new Date('invalid');
  if (date instanceof Date) return date;
  return new Date(String(date).replace(' ', 'T'));
};

const articlePublishedDate = (article) =>
  article.published_at || article.publish_date || article.crawl_timestamp;

const crawlDelayHours = (article) => {
  const published = parseDate(article.published_at || article.publish_date);
  const crawled = parseDate(article.crawl_timestamp);
  if (Number.isNaN(published.getTime()) || Number.isNaN(crawled.getTime())) return 0;
  return Math.max(0, (crawled.getTime() - published.getTime()) / (1000 * 60 * 60));
};

const buildUserHistory = (events) => {
  const historyByUser = new Map();
  for (const event of events) {
    if (!POSITIVE_TYPES.has(event.eventType)) continue;
    const userId = String(event.userId);
    if (!historyByUser.has(userId)) historyByUser.set(userId, []);
    historyByUser.get(userId).push({
      articleId: event.articleId,
      eventType: event.eventType,
      occurredAt: event.occurredAt
    });
  }

  for (const history of historyByUser.values()) {
    history.sort((a, b) => new Date(b.occurredAt) - new Date(a.occurredAt));
  }

  return historyByUser;
};

const main = async () => {
  const options = parseArgs();
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is required');
  }

  await mongoose.connect(process.env.MONGODB_URI);

  const since = new Date(Date.now() - options.days * 24 * 60 * 60 * 1000);
  const events = await RecommendationEvent.find({ occurredAt: { $gte: since } })
    .sort({ occurredAt: -1 })
    .limit(options.limit)
    .lean();

  const articleIds = [...new Set(events.map(event => event.articleId).filter(Boolean))];
  const articles = await Article.find({
    _id: { $in: articleIds },
    embedding: { $exists: true, $ne: [] }
  }).lean();
  const articlesById = new Map(articles.map(article => [String(article._id), article]));
  const firstArticleWithEmbedding = articles.find(article => article.embedding?.length);
  const dim = firstArticleWithEmbedding?.embedding?.length || 0;

  if (!dim) {
    throw new Error('No article embeddings found. Run ml:generate-embeddings first.');
  }

  const historyByUser = buildUserHistory(events);
  const grouped = new Map();
  for (const event of events) {
    const key = `${event.userId}|${event.articleId}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(event);
  }

  const rows = [];
  for (const [key, groupEvents] of grouped.entries()) {
    const [userId, articleId] = key.split('|');
    const article = articlesById.get(articleId);
    if (!article?.embedding?.length) continue;

    const userHistory = (historyByUser.get(userId) || [])
      .filter(item => item.articleId !== articleId)
      .slice(0, options.maxHistory);
    const userEmbedding = weightedAverageEmbedding(userHistory, articlesById, dim);
    if (!userEmbedding) continue;

    const positive = groupEvents.some(event => POSITIVE_TYPES.has(event.eventType));
    const firstEvent = groupEvents[groupEvents.length - 1];
    const articleAgeHours = hoursSince(articlePublishedDate(article));
    const articleCrawlDelayHours = crawlDelayHours(article);

    rows.push({
      user_id: userId,
      article_id: articleId,
      label: positive ? 1 : 0,
      user_embedding: userEmbedding,
      article_embedding: article.embedding,
      dense_features: {
        recency_hours: articleAgeHours,
        article_age_hours: articleAgeHours,
        crawl_delay_hours: articleCrawlDelayHours,
        is_stale: articleAgeHours > 168 || articleCrawlDelayHours > 48 ? 1 : 0,
        popularity_log: Math.min(1, Math.log10((article.view_count || 0) + 1) / 6),
        quality_score: Number(article.quality_score || 0) / 100,
        position: Number(firstEvent.position || 0),
        rule_score: Number(firstEvent.recommendationScore || 0) / 100,
        has_event_cluster: article.event_id ? 1 : 0
      },
      meta: {
        category: article.category,
        source: article.source,
        event_types: [...new Set(groupEvents.map(event => event.eventType))],
        history_size: userHistory.length,
        embedding_model: article.embedding_model
      }
    });
  }

  fs.mkdirSync(path.dirname(options.output), { recursive: true });
  fs.writeFileSync(
    options.output,
    rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''),
    'utf8'
  );

  const positives = rows.filter(row => row.label === 1).length;
  console.log(`Exported ${rows.length} two-tower rows to ${options.output}`);
  console.log(`- positives: ${positives}`);
  console.log(`- negatives: ${rows.length - positives}`);
  console.log(`- embedding dim: ${dim}`);

  await mongoose.disconnect();
};

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exit(1);
});
