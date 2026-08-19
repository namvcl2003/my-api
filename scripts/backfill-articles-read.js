// scripts/backfill-articles-read.js
// Đồng bộ lại stats.articlesRead cho user đã có sẵn ReadingHistory từ trước khi routes/reading-
// history.js được sửa để tự tăng chỉ số này (xem routes/reading-history.js, POST /).

require('dotenv').config();

const mongoose = require('mongoose');
const User = require('../models/User');
const ReadingHistory = require('../models/ReadingHistory');

const run = async () => {
  await mongoose.connect(process.env.MONGODB_URI);

  const counts = await ReadingHistory.aggregate([
    { $group: { _id: '$userId', total: { $sum: 1 } } },
  ]);

  let updated = 0;
  for (const { _id: userId, total } of counts) {
    const result = await User.updateOne(
      { _id: userId },
      { $set: { 'stats.articlesRead': total } },
    );
    if (result.modifiedCount > 0) updated += 1;
  }

  console.log(`Đã đồng bộ stats.articlesRead cho ${updated}/${counts.length} user.`);
  await mongoose.disconnect();
};

run().catch((err) => {
  console.error('Backfill lỗi:', err);
  process.exit(1);
});
