// scripts/create-indexes.js - Tạo indexes để tối ưu query performance

const mongoose = require('mongoose');
require('dotenv').config();

async function createIndexes() {
  try {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✅ Connected to MongoDB');

    const db = mongoose.connection.db;

    // ========== ARTICLES INDEXES ==========
    console.log('\n📊 Creating indexes for articles collection...');

    // Index cho pagination (sort by publishedDate)
    await db.collection('articles').createIndex(
      { publishedDate: -1 },
      { name: 'publishedDate_desc' }
    );
    console.log('✅ Created index: publishedDate_desc');

    // Compound index cho category + publishedDate
    await db.collection('articles').createIndex(
      { category: 1, publishedDate: -1 },
      { name: 'category_publishedDate' }
    );
    console.log('✅ Created index: category_publishedDate');

    // Compound index cho source + publishedDate
    await db.collection('articles').createIndex(
      { source: 1, publishedDate: -1 },
      { name: 'source_publishedDate' }
    );
    console.log('✅ Created index: source_publishedDate');

    // Text index cho search
    await db.collection('articles').createIndex(
      { title: 'text', summary: 'text', content: 'text' },
      {
        name: 'text_search',
        weights: {
          title: 10,
          summary: 5,
          content: 1
        }
      }
    );
    console.log('✅ Created index: text_search');

    // Index cho viewCount (trending articles)
    await db.collection('articles').createIndex(
      { viewCount: -1 },
      { name: 'viewCount_desc' }
    );
    console.log('✅ Created index: viewCount_desc');

    // ========== USER PREFERENCES INDEXES ==========
    console.log('\n📊 Creating indexes for userpreferences collection...');

    try {
      await db.collection('userpreferences').createIndex(
        { userId: 1 },
        { name: 'userId_unique', unique: true }
      );
      console.log('✅ Created index: userId_unique');
    } catch (err) {
      if (err.code === 85) {
        // Index exists with different name - drop and recreate
        console.log('⚠️  Index exists with different name, dropping old index...');
        await db.collection('userpreferences').dropIndex('userId_1');
        await db.collection('userpreferences').createIndex(
          { userId: 1 },
          { name: 'userId_unique', unique: true }
        );
        console.log('✅ Created index: userId_unique (after dropping old)');
      } else {
        throw err;
      }
    }

    // ========== READING HISTORY INDEXES ==========
    console.log('\n📊 Creating indexes for readinghistories collection...');

    try {
      await db.collection('readinghistories').createIndex(
        { userId: 1, lastReadAt: -1 },
        { name: 'userId_lastReadAt' }
      );
      console.log('✅ Created index: userId_lastReadAt');
    } catch (err) {
      if (err.code === 85) {
        console.log('⚠️  Index exists with different name, dropping old index...');
        await db.collection('readinghistories').dropIndex('userId_1_lastReadAt_-1');
        await db.collection('readinghistories').createIndex(
          { userId: 1, lastReadAt: -1 },
          { name: 'userId_lastReadAt' }
        );
        console.log('✅ Created index: userId_lastReadAt (after dropping old)');
      } else {
        throw err;
      }
    }

    try {
      await db.collection('readinghistories').createIndex(
        { userId: 1, articleId: 1 },
        { name: 'userId_articleId', unique: true }
      );
      console.log('✅ Created index: userId_articleId (unique)');
    } catch (err) {
      if (err.code === 85) {
        console.log('⚠️  Index exists with different name, dropping old index...');
        await db.collection('readinghistories').dropIndex('userId_1_articleId_1');
        await db.collection('readinghistories').createIndex(
          { userId: 1, articleId: 1 },
          { name: 'userId_articleId', unique: true }
        );
        console.log('✅ Created index: userId_articleId (after dropping old)');
      } else {
        throw err;
      }
    }

    // ========== BOOKMARKS INDEXES ==========
    console.log('\n📊 Creating indexes for bookmarks collection...');

    try {
      await db.collection('bookmarks').createIndex(
        { userId: 1, createdAt: -1 },
        { name: 'userId_createdAt' }
      );
      console.log('✅ Created index: userId_createdAt');
    } catch (err) {
      if (err.code === 85) {
        console.log('⚠️  Index exists with different name, dropping old index...');
        await db.collection('bookmarks').dropIndex('userId_1_createdAt_-1');
        await db.collection('bookmarks').createIndex(
          { userId: 1, createdAt: -1 },
          { name: 'userId_createdAt' }
        );
        console.log('✅ Created index: userId_createdAt (after dropping old)');
      } else {
        throw err;
      }
    }

    try {
      await db.collection('bookmarks').createIndex(
        { userId: 1, articleId: 1 },
        { name: 'userId_articleId_unique', unique: true }
      );
      console.log('✅ Created index: userId_articleId_unique');
    } catch (err) {
      if (err.code === 85) {
        console.log('⚠️  Index exists with different name, dropping old index...');
        await db.collection('bookmarks').dropIndex('userId_1_articleId_1');
        await db.collection('bookmarks').createIndex(
          { userId: 1, articleId: 1 },
          { name: 'userId_articleId_unique', unique: true }
        );
        console.log('✅ Created index: userId_articleId_unique (after dropping old)');
      } else {
        throw err;
      }
    }

    // ========== REACTIONS INDEXES ==========
    console.log('\n📊 Creating indexes for reactions collection...');

    try {
      await db.collection('reactions').createIndex(
        { articleId: 1 },
        { name: 'articleId' }
      );
      console.log('✅ Created index: articleId');
    } catch (err) {
      if (err.code === 85) {
        console.log('⚠️  Index exists with different name, dropping old index...');
        await db.collection('reactions').dropIndex('articleId_1');
        await db.collection('reactions').createIndex(
          { articleId: 1 },
          { name: 'articleId' }
        );
        console.log('✅ Created index: articleId (after dropping old)');
      } else {
        throw err;
      }
    }

    try {
      await db.collection('reactions').createIndex(
        { userId: 1, articleId: 1, reactionType: 1 },
        { name: 'userId_articleId_reactionType', unique: true }
      );
      console.log('✅ Created index: userId_articleId_reactionType (unique)');
    } catch (err) {
      if (err.code === 85) {
        console.log('⚠️  Index exists with different name, dropping old index...');
        await db.collection('reactions').dropIndex('userId_1_articleId_1_reactionType_1');
        await db.collection('reactions').createIndex(
          { userId: 1, articleId: 1, reactionType: 1 },
          { name: 'userId_articleId_reactionType', unique: true }
        );
        console.log('✅ Created index: userId_articleId_reactionType (after dropping old)');
      } else {
        throw err;
      }
    }

    // ========== LIST ALL INDEXES ==========
    console.log('\n📋 All indexes created successfully!\n');

    const collections = ['articles', 'userpreferences', 'readinghistories', 'bookmarks', 'reactions'];
    for (const collName of collections) {
      try {
        const indexes = await db.collection(collName).indexes();
        console.log(`\n${collName}:`);
        indexes.forEach(idx => {
          console.log(`  - ${idx.name}`);
        });
      } catch (err) {
        console.log(`  ⚠️ Collection ${collName} not found (will be created on first insert)`);
      }
    }

    console.log('\n✅ All done!\n');

  } catch (error) {
    console.error('❌ Error creating indexes:', error);
  } finally {
    await mongoose.connection.close();
    console.log('👋 Connection closed');
    process.exit(0);
  }
}

createIndexes();
