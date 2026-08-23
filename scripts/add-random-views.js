// scripts/add-random-views.js
// Script: Thêm random view_count (100-5000) vào mỗi bài báo

require('dotenv').config();
const mongoose = require('mongoose');
const Article = require('../models/Article');

const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) throw new Error('Thiếu MONGODB_URI — đặt trong file .env');

// Random number between min and max (inclusive)
function getRandomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function addRandomViews() {
  try {
    console.log('🚀 Starting random view_count addition...');
    console.log('Connecting to MongoDB...');

    await mongoose.connect(MONGODB_URI, {
      dbName: 'news_database'
    });

    console.log('✅ Connected to MongoDB');

    // Đếm tổng số bài
    const total = await Article.countDocuments({});
    console.log(`\n📊 Total articles: ${total}`);

    // Lấy tất cả articles
    const articles = await Article.find({}).lean();

    let updated = 0;
    let errors = 0;
    let totalViewsAdded = 0;

    console.log('\n🎲 Adding random views (100-5000) to each article...\n');

    for (const article of articles) {
      try {
        // Random view count từ 100-5000
        const randomViews = getRandomInt(100, 5000);

        // Cộng thêm vào view_count hiện tại
        await Article.updateOne(
          { _id: article._id },
          { $inc: { view_count: randomViews } }
        );

        totalViewsAdded += randomViews;
        updated++;

        // Log progress mỗi 100 bài
        if (updated % 100 === 0) {
          console.log(`✓ Updated ${updated}/${total} articles...`);
        }
      } catch (err) {
        console.error(`❌ Error updating article ${article._id}:`, err.message);
        errors++;
      }
    }

    console.log('\n' + '='.repeat(60));
    console.log('📊 SUMMARY');
    console.log('='.repeat(60));
    console.log(`Total articles:         ${total}`);
    console.log(`✅ Updated:             ${updated}`);
    console.log(`❌ Errors:              ${errors}`);
    console.log(`📈 Total views added:   ${totalViewsAdded.toLocaleString()}`);
    console.log(`📊 Average per article: ${Math.round(totalViewsAdded / updated)}`);
    console.log('='.repeat(60));

    if (errors === 0) {
      console.log('\n✅ Random views added successfully!');
    } else {
      console.log(`\n⚠️  Completed with ${errors} errors`);
    }

    // Verify - show sample articles
    console.log('\n🔍 Sample articles after update:');
    const sampleArticles = await Article.find({}).limit(5);

    sampleArticles.forEach(article => {
      console.log(`- ${article.title.substring(0, 50)}...`);
      console.log(`  view_count: ${article.view_count.toLocaleString()}`);
    });

  } catch (error) {
    console.error('❌ Script failed:', error);
    process.exit(1);
  } finally {
    await mongoose.connection.close();
    console.log('\n🔒 Database connection closed');
    process.exit(0);
  }
}

// Run script
addRandomViews();
