require('dotenv').config();
const mongoose = require('mongoose');

const EXPECTED_COLLECTIONS = new Map([
  ['news_articles', 'Article model, crawler, feed, admin content'],
  ['users', 'User/auth/admin users'],
  ['bookmarks', 'Bookmark feature'],
  ['readinghistories', 'Reading history and recommendation events'],
  ['reactions', 'Article reactions'],
  ['userpreferences', 'Personalization preference profile'],
  ['recommendation_events', 'Behavior log for recommender training'],
  ['event_clusters', 'Duplicate/event clustering'],
  ['crawler_runs', 'Crawler/NLP run history for admin'],
  ['crawlersources', 'Admin crawler source management'],
  ['systemsettings', 'Admin system settings'],
  ['auditlogs', 'Admin audit log'],
  ['adminnotifications', 'Admin notifications'],
  ['feedbacks', 'User feedback/admin feedback'],
  ['categories', 'Admin taxonomy categories'],
  ['tags', 'Admin taxonomy tags'],
  ['crawl_queue', 'Legacy/manual NLP queue references'],
]);

const LEGACY_COLLECTIONS = new Map([
  ['articles', 'Legacy name from old index script; current Article uses news_articles'],
  ['article', 'Possible legacy/manual import collection'],
  ['crawlqueues', 'Possible old Mongoose default for CrawlQueue; current schema uses crawl_queue'],
  ['news', 'Possible old imported news collection'],
]);

function hasFlag(flag) {
  return process.argv.includes(flag);
}

function argValue(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return null;
  return process.argv[index + 1] || null;
}

async function collectionStats(db, name) {
  const collection = db.collection(name);
  const count = await collection.estimatedDocumentCount().catch(() => null);
  let size = null;
  let storageSize = null;
  let indexes = null;
  try {
    const stats = await db.command({ collStats: name });
    size = stats.size;
    storageSize = stats.storageSize;
    indexes = stats.nindexes;
  } catch (_) {
    // Some Atlas roles do not allow collStats; count is enough for audit.
  }
  return { count, size, storageSize, indexes };
}

function classify(name, count) {
  if (EXPECTED_COLLECTIONS.has(name)) {
    return {
      status: 'used',
      reason: EXPECTED_COLLECTIONS.get(name),
      canDrop: false,
    };
  }

  if (LEGACY_COLLECTIONS.has(name)) {
    return {
      status: count === 0 ? 'legacy_empty' : 'legacy_review',
      reason: LEGACY_COLLECTIONS.get(name),
      canDrop: count === 0,
    };
  }

  return {
    status: count === 0 ? 'unknown_empty' : 'unknown_review',
    reason: 'No direct model/route reference found in backend code',
    canDrop: count === 0,
  };
}

async function main() {
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is missing');
  }

  const dropUnused = hasFlag('--drop-unused');
  const confirm = argValue('--confirm');
  const allowNonEmpty = hasFlag('--allow-non-empty');

  if (dropUnused && confirm !== 'DROP_UNUSED_COLLECTIONS') {
    throw new Error(
      'Refusing to drop collections. Re-run with --confirm DROP_UNUSED_COLLECTIONS'
    );
  }

  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  const collections = await db.listCollections().toArray();
  const rows = [];

  for (const info of collections) {
    const stats = await collectionStats(db, info.name);
    const classification = classify(info.name, stats.count || 0);
    rows.push({
      name: info.name,
      type: info.type || 'collection',
      count: stats.count,
      size: stats.size,
      storageSize: stats.storageSize,
      indexes: stats.indexes,
      status: classification.status,
      canDrop: classification.canDrop || (allowNonEmpty && !EXPECTED_COLLECTIONS.has(info.name)),
      reason: classification.reason,
    });
  }

  rows.sort((a, b) => {
    const score = (row) => (row.status === 'used' ? 2 : row.canDrop ? 0 : 1);
    return score(a) - score(b) || a.name.localeCompare(b.name);
  });

  if (hasFlag('--json')) {
    console.log(JSON.stringify(rows, null, 2));
  } else {
    console.table(rows.map((row) => ({
      collection: row.name,
      count: row.count,
      status: row.status,
      canDrop: row.canDrop,
      reason: row.reason,
    })));
  }

  if (dropUnused) {
    const toDrop = rows.filter((row) => row.canDrop);
    for (const row of toDrop) {
      await db.collection(row.name).drop();
      console.log(`Dropped collection: ${row.name}`);
    }
    if (!toDrop.length) console.log('No unused empty collections to drop.');
  }

  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  try {
    await mongoose.disconnect();
  } catch (_) {}
  process.exit(1);
});
