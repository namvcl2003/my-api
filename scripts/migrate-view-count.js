// scripts/migrate-view-count.js
// Migration script: Convert view_count from String to Number

require('dotenv').config();
const mongoose = require('mongoose');
const Article = require('../models/Article');

const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) throw new Error('Thiếu MONGODB_URI — đặt trong file .env');

async function migrateViewCount() {
  try {
    console.log('🚀 Starting view_count migration...');
    console.log('Connecting to MongoDB...');

    await mongoose.connect(MONGODB_URI, {
      dbName: 'news_database'
    });

    console.log('✅ Connected to MongoDB');

    // Đếm tổng số bài cần migrate
    const total = await Article.countDocuments({});
    console.log(`\n📊 Total articles: ${total}`);

    // Lấy tất cả articles có view_count là String
    const articles = await Article.find({}).lean();

    let migrated = 0;
    let skipped = 0;
    let errors = 0;

    console.log('\n🔄 Processing articles...\n');

    for (const article of articles) {
      try {
        let viewCount = 0;

        // Convert String to Number
        if (typeof article.view_count === 'string') {
          // Remove commas: "12,540" → "12540"
          const cleaned = article.view_count.replace(/,/g, '');
          viewCount = parseInt(cleaned) || 0;

          // Update với Number
          await Article.updateOne(
            { _id: article._id },
            { $set: { view_count: viewCount } }
          );

          migrated++;
          if (migrated % 100 === 0) {
            console.log(`✓ Migrated ${migrated}/${total} articles...`);
          }
        } else if (typeof article.view_count === 'number') {
          // Already Number, skip
          skipped++;
        } else {
          // Null or undefined, set to 0
          await Article.updateOne(
            { _id: article._id },
            { $set: { view_count: 0 } }
          );
          migrated++;
        }

      } catch (err) {
        console.error(`❌ Error migrating article ${article._id}:`, err.message);
        errors++;
      }
    }

    console.log('\n' + '='.repeat(60));
    console.log('📊 MIGRATION SUMMARY');
    console.log('='.repeat(60));
    console.log(`Total articles:      ${total}`);
    console.log(`✅ Migrated:         ${migrated}`);
    console.log(`⏭️  Skipped:          ${skipped}`);
    console.log(`❌ Errors:           ${errors}`);
    console.log('='.repeat(60));

    if (errors === 0) {
      console.log('\n✅ Migration completed successfully!');
    } else {
      console.log(`\n⚠️  Migration completed with ${errors} errors`);
    }

    // Verify migration
    console.log('\n🔍 Verifying migration...');
    const sampleArticles = await Article.find({}).limit(5);

    console.log('\nSample articles after migration:');
    sampleArticles.forEach(article => {
      console.log(`- ${article.title.substring(0, 50)}...`);
      console.log(`  view_count: ${article.view_count} (type: ${typeof article.view_count})`);
    });

  } catch (error) {
    console.error('❌ Migration failed:', error);
    process.exit(1);
  } finally {
    await mongoose.connection.close();
    console.log('\n🔒 Database connection closed');
    process.exit(0);
  }
}

// Run migration
migrateViewCount();
