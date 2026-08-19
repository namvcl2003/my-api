// routes/categories.js
const express = require('express');
const router = express.Router();
const Article = require('../models/Article');

// Thứ tự cố định hiển thị tab danh mục trên app — khớp với AppConstants.defaultCategories bên
// Flutter. Trước đây route này trả về Article.distinct(...).sort() — vừa sắp xếp sai (JS sort()
// mặc định không so chuỗi tiếng Việt theo đúng thứ tự chữ cái, vd 'Đời sống' lẫn lộn vị trí với
// 'Du lịch'), vừa CHỈ liệt kê danh mục đang có ít nhất 1 bài publishable tại đúng thời điểm gọi
// — nên khi 1 danh mục tạm thời hết bài đã duyệt (vd đang kẹt kiểm duyệt), cả tab biến mất luôn,
// rồi lại xuất hiện khi có bài mới, gây cảm giác "sắp xếp lộn xộn, lúc có lúc không". Danh mục
// giờ luôn hiển thị đủ và đúng thứ tự này, không phụ thuộc có bài publishable ngay lúc gọi hay
// không — danh mục tạm thời chưa có bài sẽ hiện trạng thái rỗng khi bấm vào, không biến mất.
const CATEGORY_ORDER = [
  'Thời sự', 'Quốc tế', 'Kinh tế', 'Bất động sản', 'Khoa học',
  'Giải trí', 'Thể thao', 'Pháp luật', 'Giáo dục', 'Sức khỏe', 'Đời sống',
  'Du lịch', 'Xe', 'Khác',
];

// Nhãn thô đã được gộp vào 1 tab chuẩn qua Article.CATEGORY_ALIASES (vd 'Kinh tế' → 'Kinh
// doanh') — không liệt kê lại thành tab "phát sinh" riêng nữa, tránh trùng lặp 2 tab cùng ý nghĩa.
const ALIASED_RAW_CATEGORIES = new Set(
  Object.values(Article.CATEGORY_ALIASES || {}).flat()
);

router.get('/', async (req, res) => {
  try {
    const liveCategories = await Article.distinct('category', Article.publishableQuery());
    // Danh mục mới phát sinh từ crawler mà chưa có trong danh sách cố định lẫn chưa được gộp
    // biệt danh — vẫn cho hiện, xếp sau cùng theo thứ tự chữ cái, để không mất khỏi app.
    const extra = liveCategories
      .filter((c) => c && !CATEGORY_ORDER.includes(c) && !ALIASED_RAW_CATEGORIES.has(c))
      .sort((a, b) => a.localeCompare(b, 'vi'));
    res.json(['Tất cả', ...CATEGORY_ORDER, ...extra]);
  } catch (error) {
    console.error('Error fetching categories:', error);
    res.json(['Tất cả', ...CATEGORY_ORDER]);
  }
});

module.exports = router;
