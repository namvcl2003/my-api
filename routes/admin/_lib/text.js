// routes/admin/_lib/text.js — helper xử lý chuỗi dùng chung giữa nhiều domain admin (trước đây
// định nghĩa nội bộ trong routes/admin.js, dời ra đây khi tách domain để tránh phải copy lại).

function slugify(text) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

// Slug bài viết cần chống trùng khác Category/Tag (title bài viết trùng nhau thường xuyên,
// không thể reject như tên danh mục). Dùng 6 ký tự cuối của id bài (đã unique sẵn) làm hậu tố
// — không cần query DB thêm để kiểm tra trùng.
function uniqueArticleSlug(title, id) {
  const base = slugify(String(title || ''));
  const suffix = String(id || '').slice(-6);
  return base ? `${base}-${suffix}` : suffix;
}

// Escape ký tự đặc biệt regex trước khi đưa input người dùng vào $regex — tránh lỗi cú pháp
// và tránh ReDoS nếu search term chứa pattern gây catastrophic backtracking (vd. "(a+)+$").
function escapeRegex(value = '') {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = { slugify, uniqueArticleSlug, escapeRegex };
