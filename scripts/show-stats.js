
// scripts/show-stats.js - Hiển thị thống kê
require('dotenv').config();
const mongoose = require('mongoose');
const Article = require('../models/Article');

async function showStats() {
  try {
    console.log('🔗 Đang kết nối MongoDB...');
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✅ Kết nối thành công!\n');

    const stats = await Article.getStats();
    
    console.log('📊 THỐNG KÊ DATABASE');
    console.log('=' .repeat(50));
    console.log(`Tổng số bài viết: ${stats.totalArticles}`);
    console.log(`Bài viết hôm nay: ${stats.todayArticles}`);
    console.log(`Chuyên mục nổi bật: ${stats.topCategory || 'N/A'}`);
    
    console.log('\n📰 Theo nguồn:');
    for (const [source, count] of Object.entries(stats.sourceBreakdown)) {
      console.log(`   ${source}: ${count} bài viết`);
    }
    
    console.log('\n📁 Theo chuyên mục:');
    const sortedCategories = Object.entries(stats.categoryBreakdown)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
    
    for (const [category, count] of sortedCategories) {
      console.log(`   ${category}: ${count} bài viết`);
    }
    
    // Bài viết mới nhất
    const latestArticles = await Article.find()
      .sort({ crawl_timestamp: -1 })
      .limit(5)
      .select('title source category crawl_timestamp');
    
    console.log('\n📝 5 bài viết mới nhất:');
    latestArticles.forEach((article, index) => {
      console.log(`   ${index + 1}. [${article.source}] ${article.title.substring(0, 50)}...`);
      console.log(`      ${article.category} - ${article.crawl_timestamp}`);
    });
    
    console.log('\n' + '='.repeat(50));
    
  } catch (error) {
    console.error('❌ Lỗi:', error.message);
  } finally {
    await mongoose.connection.close();
  }
}

if (require.main === module) {
  showStats();
}

module.exports = showStats;