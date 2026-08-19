// scripts/backfill-recommendation-events.js

require('dotenv').config();

const mongoose = require('mongoose');
const ReadingHistory = require('../models/ReadingHistory');
const Bookmark = require('../models/Bookmark');
const Reaction = require('../models/Reaction');
const RecommendationEvent = require('../models/RecommendationEvent');

const parseArgs = () => {
  const args = process.argv.slice(2);
  const options = {
    limit: 10000,
    dryRun: false
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--limit') options.limit = parseInt(args[++i], 10);
    else if (arg === '--dry-run') options.dryRun = true;
  }

  return options;
};

const buildKey = (userId, articleId, eventType, occurredAt) =>
  `${userId}|${articleId}|${eventType}|${new Date(occurredAt).toISOString().slice(0, 10)}`;

const insertMissing = async (docs, dryRun) => {
  if (!docs.length) return { inserted: 0, skipped: 0 };

  const existing = await RecommendationEvent.find({
    $or: docs.map(doc => ({
      userId: doc.userId,
      articleId: doc.articleId,
      eventType: doc.eventType,
      occurredAt: {
        $gte: new Date(new Date(doc.occurredAt).setHours(0, 0, 0, 0)),
        $lt: new Date(new Date(doc.occurredAt).setHours(24, 0, 0, 0))
      }
    }))
  }).select('userId articleId eventType occurredAt').lean();

  const existingKeys = new Set(
    existing.map(doc => buildKey(doc.userId, doc.articleId, doc.eventType, doc.occurredAt))
  );

  const missing = docs.filter(doc =>
    !existingKeys.has(buildKey(doc.userId, doc.articleId, doc.eventType, doc.occurredAt))
  );

  if (!dryRun && missing.length > 0) {
    await RecommendationEvent.insertMany(missing, { ordered: false });
  }

  return {
    inserted: missing.length,
    skipped: docs.length - missing.length
  };
};

const main = async () => {
  const options = parseArgs();
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is required');
  }

  await mongoose.connect(process.env.MONGODB_URI);

  const [history, bookmarks, reactions] = await Promise.all([
    ReadingHistory.find({})
      .sort({ lastReadAt: -1 })
      .limit(options.limit)
      .lean(),
    Bookmark.find({})
      .sort({ createdAt: -1 })
      .limit(options.limit)
      .lean(),
    Reaction.find({})
      .sort({ createdAt: -1 })
      .limit(options.limit)
      .lean()
  ]);

  const readEvents = history.map(item => ({
    userId: item.userId,
    articleId: item.articleId,
    eventType: item.completedReading ? 'read' : 'click',
    source: 'article_detail',
    recommendationModel: 'historical_backfill',
    engagement: {
      dwellTimeSeconds: item.timeSpent,
      scrollDepth: item.readingProgress,
      completedReading: item.completedReading
    },
    occurredAt: item.lastReadAt || item.updatedAt || item.createdAt || new Date()
  }));

  const bookmarkEvents = bookmarks.map(item => ({
    userId: item.userId,
    articleId: item.articleId,
    eventType: 'bookmark',
    source: 'article_detail',
    recommendationModel: 'historical_backfill',
    context: {
      category: item.articleData?.category,
      articleSource: item.articleData?.source
    },
    occurredAt: item.createdAt || new Date()
  }));

  const reactionEvents = reactions.map(item => ({
    userId: item.userId,
    articleId: item.articleId,
    eventType: 'reaction',
    source: 'article_detail',
    recommendationModel: 'historical_backfill',
    engagement: {
      reactionType: item.reactionType
    },
    occurredAt: item.createdAt || new Date()
  }));

  const result = await insertMissing(
    [...readEvents, ...bookmarkEvents, ...reactionEvents],
    options.dryRun
  );

  console.log(`Backfill recommendation events${options.dryRun ? ' (dry-run)' : ''}`);
  console.log(`- source history: ${history.length}`);
  console.log(`- source bookmarks: ${bookmarks.length}`);
  console.log(`- source reactions: ${reactions.length}`);
  console.log(`- inserted: ${result.inserted}`);
  console.log(`- skipped existing: ${result.skipped}`);

  await mongoose.disconnect();
};

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exit(1);
});
