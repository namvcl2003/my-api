// scripts/seed-tags.js
// Khác Category (14 tên cố định trong CATEGORY_ORDER), Tag là chuỗi tự do crawler cào trực tiếp
// từ trang nguồn (Crawformongo.py ghi Article.tags qua pymongo) — không có danh sách chuẩn để
// seed nguyên vẹn. Thực tế có 24.302 chuỗi tag khác nhau, 77% chỉ xuất hiện đúng 1 bài (rác vụn
// do cào lẻ tẻ) — seed hết sẽ làm bảng Tag quản lý không dùng được. Theo quyết định đã chốt với
// người dùng: chỉ seed tag xuất hiện ở >= TAG_MIN_ARTICLES bài viết.
//
// 2 chuỗi tag khác nhau có thể trùng slug sau khi chuẩn hoá (vd. "# World Cup 2026" và
// "World Cup 2026" cùng ra "world-cup-2026" — dấu # và khoảng trắng bị slugify() loại bỏ), mà
// Tag.slug là unique index — nếu không xử lý trước, insertMany sẽ báo lỗi trùng cho bản ghi sau.
// Xử lý bằng cách gom theo slug, giữ lại biến thể có articleCount cao nhất mỗi nhóm.
//
// Idempotent: bỏ qua tên đã tồn tại, chạy lại an toàn (vd. sau khi có thêm bài mới đẩy tag khác
// vượt ngưỡng).

require('dotenv').config();

const mongoose = require('mongoose');
const Article = require('../models/Article');
const Tag = require('../models/Tag');
const { slugify } = require('../routes/admin/_lib/text');

const TAG_MIN_ARTICLES = 10;

const run = async () => {
  await mongoose.connect(process.env.MONGODB_URI);

  const counts = await Article.aggregate([
    { $unwind: '$tags' },
    { $group: { _id: '$tags', count: { $sum: 1 } } },
    { $match: { count: { $gte: TAG_MIN_ARTICLES } } },
  ]);

  // Gom theo slug, giữ biến thể có articleCount cao nhất mỗi nhóm — tránh vi phạm unique index.
  const bestBySlug = new Map();
  for (const { _id: name, count } of counts) {
    const slug = slugify(name) || name.toLowerCase();
    const current = bestBySlug.get(slug);
    if (!current || count > current.count) bestBySlug.set(slug, { name, slug, count });
  }

  const existing = await Tag.find({}).select('name').lean();
  const existingNames = new Set(existing.map((t) => t.name));

  const toCreate = [...bestBySlug.values()]
    .filter(({ name }) => !existingNames.has(name))
    .map(({ name, slug, count }) => ({ name, slug, articleCount: count }));

  if (toCreate.length === 0) {
    console.log(`Đã có đủ Tag cho ngưỡng >= ${TAG_MIN_ARTICLES} bài — không có gì để seed.`);
  } else {
    await Tag.insertMany(toCreate, { ordered: false });
    console.log(
      `Đã tạo ${toCreate.length} tag (ngưỡng >= ${TAG_MIN_ARTICLES} bài, đã gộp ${counts.length - bestBySlug.size} tag trùng slug).`,
    );
  }

  await mongoose.disconnect();
};

run().catch((err) => {
  console.error('Seed tags lỗi:', err);
  process.exit(1);
});
