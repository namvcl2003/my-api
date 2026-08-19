// scripts/backfill-article-category-refs.js
// Gán Article.category_id cho các bài viết cũ chưa có (chủ yếu bài do crawler tạo trước khi
// Category tồn tại) — dựa vào chuỗi category thô + Article.CATEGORY_ALIASES. Idempotent, chạy
// lại an toàn (chỉ xử lý bài còn thiếu category_id). Cùng logic với nút "Đồng bộ category_id"
// trên màn hình Danh mục admin (POST /admin/categories/backfill) — xem routes/admin/_lib/categoryBackfill.js.

require('dotenv').config();

const mongoose = require('mongoose');
const { backfillArticleCategoryRefs } = require('../routes/admin/_lib/categoryBackfill');

const run = async () => {
  await mongoose.connect(process.env.MONGODB_URI);

  const result = await backfillArticleCategoryRefs();

  console.log(`Đã quét ${result.scanned} bài viết thiếu category_id.`);
  console.log(`Gán thành công: ${result.matched}`);
  console.log(`Không khớp được danh mục: ${result.unmatched}`);
  if (result.unmatchedCategories.length) {
    console.log('Các nhãn category chưa có Category tương ứng:', result.unmatchedCategories.join(', '));
    console.log('→ Chạy scripts/seed-categories.js hoặc tạo Category thủ công cho các nhãn trên rồi chạy lại script này.');
  }

  await mongoose.disconnect();
};

run().catch((err) => {
  console.error('Backfill category_id lỗi:', err);
  process.exit(1);
});
