// routes/admin/index.js — Entry point admin API, thay thế routes/admin.js (4393 dòng/87 route dồn
// 1 file) bằng 1 router mỗi domain. server.js require('./routes/admin') tự resolve vào thư mục
// này (Node ưu tiên file admin.js trước, nhưng file đó đã bị xoá) — không cần sửa gì ở server.js.
//
// Mount thống nhất mọi domain ở '/' (không tách prefix riêng như '/articles', '/users'...) — một
// vài domain có route trải trên nhiều prefix khác nhau cùng lúc (vd. sources.js phủ cả /sources
// VÀ /crawler), nên giữ nguyên path đầy đủ trong từng domain rồi mount chung ở gốc là cách an
// toàn nhất, tránh rủi ro viết sai khi phải cắt/ghép lại prefix cho từng domain.
const express = require('express');
const router = express.Router();

router.use('/', require('./stats'));
router.use('/', require('./chat'));
router.use('/', require('./feedback'));
router.use('/', require('./clusters'));
router.use('/', require('./categories'));
router.use('/', require('./tags'));
router.use('/', require('./comments'));
router.use('/', require('./homepage'));
router.use('/', require('./auditLog'));
router.use('/', require('./settings'));
router.use('/', require('./notifications'));
router.use('/', require('./users'));
router.use('/', require('./sources'));
router.use('/', require('./nlp'));
router.use('/', require('./moderation'));
router.use('/', require('./revisionRequests'));
router.use('/', require('./articles'));
router.use('/', require('./reports'));

module.exports = router;
