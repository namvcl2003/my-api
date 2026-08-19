// routes/admin/_lib/http.js — envelope response dùng chung cho mọi route admin. Trước đây mỗi
// domain tự tính lại `hasMore`/`totalPages` (hoặc quên tính hẳn — vd. sources/notifications
// history không phân trang dù backend đã support `page`), và error response lúc thì có `code`
// lúc không, lúc có `message` lúc không. Chuẩn hoá 1 lần ở đây, domain nào cũng gọi qua hàm này.
//
// Không đổi tên key domain (`articles`, `users`, `clusters`...) — mỗi domain vẫn tự đặt tên field
// dữ liệu của mình, sendList chỉ chuẩn hoá phần metadata phân trang đi kèm.

// sendList(res, 'articles', { items: articles, total, page, pageSize })
//   -> { articles: [...], total, page, pageSize, totalPages, hasMore }
function sendList(res, domainKey, { items, total, page, pageSize, extra = {} }) {
  const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 1;
  const hasMore = page * pageSize < total;
  res.json({
    [domainKey]: items,
    total,
    page,
    pageSize,
    totalPages,
    hasMore,
    ...extra,
  });
}

// sendError(res, 404, 'Không tìm thấy bài viết', { code: 'ARTICLE_NOT_FOUND' })
function sendError(res, status, error, { code, message } = {}) {
  const body = { error };
  if (code) body.code = code;
  if (message) body.message = message;
  res.status(status).json(body);
}

module.exports = { sendList, sendError };
