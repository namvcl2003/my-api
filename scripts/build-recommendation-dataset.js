// scripts/build-recommendation-dataset.js

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Article = require('../models/Article');
const RecommendationEvent = require('../models/RecommendationEvent');

const parseArgs = () => {
  const args = process.argv.slice(2);
  const options = {
    output: 'data/recommendation_dataset.jsonl',
    days: 60,
    limit: 50000
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--output') options.output = args[++i];
    else if (arg === '--days') options.days = parseInt(args[++i], 10);
    else if (arg === '--limit') options.limit = parseInt(args[++i], 10);
  }

  return options;
};

const hoursSince = (date) => {
  if (!date) return 9999;
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return 9999;
  return Math.max(0, (Date.now() - parsed.getTime()) / (1000 * 60 * 60));
};

const normalizeLog = (value) => {
  const number = Number(value || 0);
  if (number <= 0) return 0;
  return Math.min(1, Math.log10(number + 1) / 6);
};

const labelFromEvents = (events) => {
  const maxWeight = Math.max(...events.map(event => event.labelWeight || 0), 0);
  const hasPositive = events.some(event => ['click', 'read', 'bookmark', 'reaction'].includes(event.eventType));
  return {
    label: hasPositive ? 1 : 0,
    labelWeight: maxWeight
  };
};

const aggregateUserCategoryCounts = (eventsByUserArticle, articlesById) => {
  const userCategoryCounts = new Map();

  for (const [key, events] of eventsByUserArticle.entries()) {
    const [userId, articleId] = key.split('|');
    const article = articlesById.get(articleId);
    if (!article || !article.category) continue;
    if (!events.some(event => ['click', 'read', 'bookmark', 'reaction'].includes(event.eventType))) continue;

    if (!userCategoryCounts.has(userId)) userCategoryCounts.set(userId, new Map());
    const counts = userCategoryCounts.get(userId);
    counts.set(article.category, (counts.get(article.category) || 0) + 1);
  }

  return userCategoryCounts;
};

const getUserCategoryScore = (userCategoryCounts, userId, category) => {
  const counts = userCategoryCounts.get(userId);
  if (!counts || !category) return 0;
  const total = Array.from(counts.values()).reduce((sum, value) => sum + value, 0);
  if (!total) return 0;
  return (counts.get(category) || 0) / total;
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
  const articles = await Article.find({ _id: { $in: articleIds } }).lean();
  const articlesById = new Map(articles.map(article => [String(article._id), article]));

  const eventsByUserArticle = new Map();
  for (const event of events) {
    const key = `${event.userId}|${event.articleId}`;
    if (!eventsByUserArticle.has(key)) eventsByUserArticle.set(key, []);
    eventsByUserArticle.get(key).push(event);
  }

  const userCategoryCounts = aggregateUserCategoryCounts(eventsByUserArticle, articlesById);
  const rows = [];

  for (const [key, groupedEvents] of eventsByUserArticle.entries()) {
    const [userId, articleId] = key.split('|');
    const article = articlesById.get(articleId);
    if (!article) continue;

    const firstEvent = groupedEvents[groupedEvents.length - 1];
    const { label, labelWeight } = labelFromEvents(groupedEvents);

    rows.push({
      user_id: userId,
      article_id: articleId,
      label,
      label_weight: labelWeight,
      features: {
        recommendation_score: Number(firstEvent.recommendationScore || 0),
        user_category_score: getUserCategoryScore(userCategoryCounts, userId, article.category),
        recency_hours: hoursSince(article.published_at || article.publish_date || article.crawl_timestamp),
        popularity_log: normalizeLog(article.view_count),
        quality_score: Number(article.quality_score || 0) / 100,
        same_source_impression: firstEvent.context?.articleSource === article.source ? 1 : 0,
        position: Number(firstEvent.position || 0),
        has_event_cluster: article.event_id ? 1 : 0
      },
      meta: {
        category: article.category,
        source: article.source,
        event_types: [...new Set(groupedEvents.map(event => event.eventType))]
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
  console.log(`Exported ${rows.length} recommendation rows to ${options.output}`);
  console.log(`- positives: ${positives}`);
  console.log(`- negatives: ${rows.length - positives}`);

  await mongoose.disconnect();
};

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exit(1);
});
