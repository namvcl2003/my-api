// scripts/seed-categories.js
// Hình thức hoá taxonomy danh mục ĐÃ tồn tại ngầm (routes/categories.js's CATEGORY_ORDER — thứ
// tự tab hiển thị công khai, khớp AppConstants.defaultCategories bên Flutter) thành các document
// Category thật trong DB, để routes/admin/categories.js có dữ liệu quản lý được. Không bịa danh
// mục mới — 14 tên lấy nguyên từ CATEGORY_ORDER. Idempotent: bỏ qua tên đã tồn tại, chạy lại an
// toàn (vd. sau khi CATEGORY_ORDER được bổ sung thêm tên mới).

require('dotenv').config();

const mongoose = require('mongoose');
const Category = require('../models/Category');
const { slugify } = require('../routes/admin/_lib/text');

// Giữ đồng bộ thủ công với routes/categories.js's CATEGORY_ORDER — không import trực tiếp từ đó
// vì file kia định nghĩa router Express (kéo theo require('../models/Article') lúc load), trong
// khi script này chỉ cần đúng danh sách tên, tách ra cho gọn.
const CATEGORY_ORDER = [
  'Thời sự', 'Quốc tế', 'Kinh tế', 'Bất động sản', 'Khoa học',
  'Giải trí', 'Thể thao', 'Pháp luật', 'Giáo dục', 'Sức khỏe', 'Đời sống',
  'Du lịch', 'Xe', 'Khác',
];

const run = async () => {
  await mongoose.connect(process.env.MONGODB_URI);

  const existing = await Category.find({ name: { $in: CATEGORY_ORDER } }).select('name').lean();
  const existingNames = new Set(existing.map((c) => c.name));
  const toCreate = CATEGORY_ORDER
    .filter((name) => !existingNames.has(name))
    .map((name) => ({
      name,
      slug: slugify(name) || name.toLowerCase(),
      isActive: true,
      order: CATEGORY_ORDER.indexOf(name),
    }));

  if (toCreate.length === 0) {
    console.log('Đã có đủ Category cho toàn bộ CATEGORY_ORDER — không có gì để seed.');
  } else {
    await Category.insertMany(toCreate, { ordered: false });
    console.log(`Đã tạo ${toCreate.length} danh mục: ${toCreate.map((c) => c.name).join(', ')}`);
  }

  await mongoose.disconnect();
};

run().catch((err) => {
  console.error('Seed categories lỗi:', err);
  process.exit(1);
});
