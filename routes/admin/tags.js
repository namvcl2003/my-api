// routes/admin/tags.js — CRUD Tag + gộp tag trùng (merge). Theo mẫu routes/admin/clusters.js.
//
// Gate: chiefEditorAccess (cùng nhóm "Danh mục & Tag" trong admin_permissions.dart).
//
// Tag.articleCount là field tính lại theo yêu cầu (lazy), KHÔNG phải counter sống — quyết định
// thiết kế đã chốt: Crawformongo.py ghi thẳng Article.tags qua pymongo từ thẻ <a> cào được trên
// trang nguồn, hoàn toàn không qua Node. Cố giữ counter đồng bộ real-time với nguồn ghi này sẽ
// tái tạo đúng lớp lỗi "2 đường ghi, 1 bên bị quên" mà đợt audit Giai đoạn 1 đã sửa cho AuditLog.
// Thay vào đó: POST /tags/recalculate-counts — cùng pattern "nút đồng bộ thủ công" đã có sẵn cho
// crawler/retry-errors, nlp/retry-errors.
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const Tag = require('../../models/Tag');
const { chiefEditorAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const { slugify, escapeRegex } = require('./_lib/text');

function fmtTag(t) {
  const obj = typeof t.toObject === 'function' ? t.toObject() : t;
  return {
    _id: obj._id.toString(),
    name: obj.name,
    slug: obj.slug,
    articleCount: obj.articleCount || 0,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };
}

// GET /api/admin/tags
router.get('/tags', chiefEditorAccess, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    const filter = {};
    if (req.query.search) filter.name = { $regex: escapeRegex(req.query.search), $options: 'i' };

    const [tags, total] = await Promise.all([
      Tag.find(filter).sort({ articleCount: -1, name: 1 }).skip(skip).limit(limit),
      Tag.countDocuments(filter),
    ]);

    res.json({
      tags: tags.map(fmtTag),
      total,
      page,
      hasMore: skip + tags.length < total,
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy tag' });
  }
});

// POST /api/admin/tags
router.post('/tags', chiefEditorAccess, async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Tên tag không được trống' });
    const existing = await Tag.findOne({ name });
    if (existing) return res.status(409).json({ error: 'Tag đã tồn tại' });

    const articleCount = await Article.countDocuments({ tags: name });
    const tag = await Tag.create({
      name,
      slug: slugify(name) || name.toLowerCase(),
      articleCount,
    });
    await log(req, 'tag.create', 'Tag', tag._id, { name });
    res.status(201).json({ success: true, tag: fmtTag(tag) });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'Tag hoặc slug đã tồn tại' });
    res.status(500).json({ error: 'Lỗi tạo tag' });
  }
});

// PUT /api/admin/tags/:id — đổi tên: chỉ đổi tên document Tag, KHÔNG tự động sửa Article.tags
// (dùng POST /tags/:id/merge nếu cần gộp/đổi tên xuyên suốt các bài đã gắn tag cũ).
router.put('/tags/:id', chiefEditorAccess, async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Tên tag không được trống' });
    const update = { name, slug: slugify(name) || name.toLowerCase() };
    const tag = await Tag.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true });
    if (!tag) return res.status(404).json({ error: 'Không tìm thấy tag' });
    await log(req, 'tag.update', 'Tag', req.params.id, update);
    res.json({ success: true, tag: fmtTag(tag) });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'Tag hoặc slug đã tồn tại' });
    res.status(500).json({ error: 'Lỗi cập nhật tag' });
  }
});

// DELETE /api/admin/tags/:id — chỉ xoá document Tag (danh sách quản lý), KHÔNG xoá chuỗi tag khỏi
// Article.tags — bài viết cũ vẫn giữ nguyên chuỗi tag thô, chỉ không còn xuất hiện trong danh sách
// Tag quản lý được nữa (nhất quán với cách Category xử lý tham chiếu bằng chuỗi, không phải FK cứng).
router.delete('/tags/:id', chiefEditorAccess, async (req, res) => {
  try {
    const tag = await Tag.findByIdAndDelete(req.params.id);
    if (!tag) return res.status(404).json({ error: 'Không tìm thấy tag' });
    await log(req, 'tag.delete', 'Tag', req.params.id, { name: tag.name });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi xóa tag' });
  }
});

// POST /api/admin/tags/:id/merge — gộp N tag nguồn vào tag đích (:id): thay chuỗi tag nguồn bằng
// tag đích trong Article.tags của mọi bài liên quan, rồi xoá document Tag nguồn. Cùng thao tác với
// merge-duplicate của EventCluster (routes/admin/clusters.js) nhưng tái implement riêng ở đây vì
// merge cluster gộp article_ids/sources, còn merge tag gộp chuỗi trong mảng Article.tags — khác cấu trúc dữ liệu, không dùng chung được.
router.post('/tags/:id/merge', chiefEditorAccess, async (req, res) => {
  try {
    const sourceIds = Array.isArray(req.body?.sourceTagIds)
      ? req.body.sourceTagIds.map((id) => String(id).trim()).filter(Boolean)
      : [];
    if (sourceIds.length === 0) {
      return res.status(400).json({ error: 'Cần chọn ít nhất 1 tag nguồn để gộp' });
    }
    if (sourceIds.includes(String(req.params.id))) {
      return res.status(400).json({ error: 'Tag đích không được nằm trong danh sách tag nguồn' });
    }

    const targetTag = await Tag.findById(req.params.id);
    if (!targetTag) return res.status(404).json({ error: 'Không tìm thấy tag đích' });
    const sourceTags = await Tag.find({ _id: { $in: sourceIds } });
    if (sourceTags.length === 0) return res.status(404).json({ error: 'Không tìm thấy tag nguồn' });

    for (const sourceTag of sourceTags) {
      await Article.updateMany(
        { tags: sourceTag.name },
        { $addToSet: { tags: targetTag.name } }
      );
      await Article.updateMany(
        { tags: sourceTag.name },
        { $pull: { tags: sourceTag.name } }
      );
    }
    await Tag.deleteMany({ _id: { $in: sourceTags.map((t) => t._id) } });

    const articleCount = await Article.countDocuments({ tags: targetTag.name });
    targetTag.articleCount = articleCount;
    await targetTag.save();

    await log(req, 'tag.merge', 'Tag', targetTag._id, {
      target: targetTag.name,
      merged: sourceTags.map((t) => t.name),
    });
    res.json({ success: true, tag: fmtTag(targetTag) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi gộp tag', message: err.message });
  }
});

// GET /api/admin/tags/stale-candidates — liệt kê tag "rác" để BTV tự duyệt trước khi xoá: vừa ít
// bài (<= STALE_MAX_ARTICLES) VỪA tồn tại đủ lâu (>= STALE_MIN_AGE_DAYS) mà vẫn không có thêm bài
// thứ 2. Bắt buộc có điều kiện tuổi để không xoá nhầm tag của sự kiện vừa mới xảy ra (vd 1 bài
// đầu tiên về #worldcup2026 vừa đăng hôm nay, chưa kịp có bài thứ 2) — chỉ lọc theo số bài thì
// tag đó cũng khớp điều kiện "rác" dù thực ra sắp có thêm bài. Chỉ trả về danh sách, KHÔNG tự xoá
// — xem POST /tags/bulk-delete để admin tự xác nhận sau khi xem qua danh sách này.
const STALE_MAX_ARTICLES = 1;
const STALE_MIN_AGE_DAYS = 30;

router.get('/tags/stale-candidates', chiefEditorAccess, async (req, res) => {
  try {
    const cutoff = new Date(Date.now() - STALE_MIN_AGE_DAYS * 24 * 60 * 60 * 1000);
    const tags = await Tag.find({
      articleCount: { $lte: STALE_MAX_ARTICLES },
      createdAt: { $lte: cutoff },
    }).sort({ createdAt: 1 });

    res.json({
      tags: tags.map(fmtTag),
      total: tags.length,
      criteria: { maxArticles: STALE_MAX_ARTICLES, minAgeDays: STALE_MIN_AGE_DAYS },
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy danh sách tag rác' });
  }
});

// POST /api/admin/tags/bulk-delete — xoá nhiều document Tag cùng lúc (dùng sau khi admin duyệt
// danh sách từ GET /tags/stale-candidates). Cùng ngữ nghĩa với DELETE /tags/:id: chỉ xoá document
// quản lý, KHÔNG đụng tới chuỗi tag trong Article.tags.
router.post('/tags/bulk-delete', chiefEditorAccess, async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.tagIds)
      ? req.body.tagIds.map((id) => String(id).trim()).filter(Boolean)
      : [];
    if (ids.length === 0) {
      return res.status(400).json({ error: 'Cần chọn ít nhất 1 tag để xoá' });
    }

    const tags = await Tag.find({ _id: { $in: ids } }).select('_id name');
    if (tags.length === 0) return res.status(404).json({ error: 'Không tìm thấy tag nào' });

    await Tag.deleteMany({ _id: { $in: tags.map((t) => t._id) } });
    await log(req, 'tag.bulkDelete', 'Tag', 'bulk-delete', {
      count: tags.length,
      names: tags.map((t) => t.name),
    });
    res.json({ success: true, deleted: tags.length });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi xoá tag hàng loạt', message: err.message });
  }
});

// POST /api/admin/tags/recalculate-counts — đồng bộ lại articleCount cho mọi tag từ Article.tags
// thực tế (đồng bộ thủ công theo yêu cầu, không phải cron — xem giải thích ở đầu file).
router.post('/tags/recalculate-counts', chiefEditorAccess, async (req, res) => {
  try {
    const counts = await Article.aggregate([
      { $unwind: '$tags' },
      { $group: { _id: '$tags', count: { $sum: 1 } } },
    ]);
    const countMap = new Map(counts.map((c) => [c._id, c.count]));

    const tags = await Tag.find().select('_id name articleCount');
    const ops = tags
      .map((t) => ({ tag: t, newCount: countMap.get(t.name) || 0 }))
      .filter(({ tag, newCount }) => tag.articleCount !== newCount)
      .map(({ tag, newCount }) => ({
        updateOne: { filter: { _id: tag._id }, update: { $set: { articleCount: newCount } } },
      }));
    if (ops.length) await Tag.bulkWrite(ops, { ordered: false });

    await log(req, 'tag.update', 'Tag', 'recalculate-counts', { updated: ops.length, scanned: tags.length });
    res.json({ success: true, updated: ops.length, scanned: tags.length });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi đồng bộ số lượng bài theo tag', message: err.message });
  }
});

module.exports = router;
