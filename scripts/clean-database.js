// scripts/clean-database.js - Script dọn dẹp database
require('dotenv').config();
const mongoose = require('mongoose');
const Article = require('../models/Article');

async function cleanDatabase() {
  try {
    console.log('🔗 Đang kết nối MongoDB...');
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✅ Kết nối thành công!\n');

    // Xóa bài viết cũ hơn 30 ngày
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const cutoffDate = thirtyDaysAgo.toISOString().substring(0, 19).replace('T', ' ');

    console.log(`🧹 Xóa bài viết cũ hơn 30 ngày (trước ${cutoffDate})...`);
    const deleteResult = await Article.deleteMany({
      crawl_timestamp: { $lt: cutoffDate }
    });
    console.log(`✅ Đã xóa ${deleteResult.deletedCount} bài viết cũ\n`);

    // Tìm và xóa duplicates
    console.log('🔍 Tìm bài viết trùng lặp...');
    const duplicates = await Article.aggregate([
      { $group: { _id: '$url', count: { $sum: 1 }, ids: { $push: '$_id' } } },
      { $match: { count: { $gt: 1 } } }
    ]);

    let removedCount = 0;
    for (const dup of duplicates) {
      const idsToRemove = dup.ids.slice(1);
      await Article.deleteMany({ _id: { $in: idsToRemove } });
      removedCount += idsToRemove.length;
    }
    console.log(`✅ Đã xóa ${removedCount} bài viết trùng lặp\n`);

    const stats = await Article.getStats();
    console.log('📊 Thống kê sau khi dọn dẹp:');
    console.log(`   Tổng bài viết còn lại: ${stats.totalArticles}`);
    
    console.log('\n✅ Hoàn thành dọn dẹp database!');
    
  } catch (error) {
    console.error('❌ Lỗi:', error.message);
  } finally {
    await mongoose.connection.close();
  }
}

if (require.main === module) {
  cleanDatabase();
}

module.exports = cleanDatabase;
