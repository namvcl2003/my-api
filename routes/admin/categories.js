// routes/admin/categories.js — CRUD Danh mục (Category). Theo mẫu routes/admin/clusters.js (domain
// tham chiếu: CRUD hoàn chỉnh + DTO formatter + phân trang/filter + audit log + 1 role gate).
//
// Gate: chiefEditorAccess — khớp đúng ý định đã ghi trong doc-comment của admin_permissions.dart
// (hasChiefEditorAccess liệt kê "Danh mục & Tag" thuộc nhóm Điều hành tòa soạn).
//
// `articleCount` tính theo yêu cầu (aggregate lúc GET), KHÔNG phải counter sống trên schema —
// cùng quyết định thiết kế với Tag (xem routes/admin/tags.js): Crawformongo.py/nlp_worker.py ghi
// thẳng Article.category qua pymongo, ngoài Node hoàn toàn, giữ counter đồng bộ real-time sẽ tái
// tạo đúng lớp lỗi "2 đường ghi, 1 bên bị quên" mà đợt audit Giai đoạn 1 đã sửa cho AuditLog.
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const Category = require('../../models/Category');
const { chiefEditorAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const { slugify, escapeRegex } = require('./_lib/text');
const { backfillArticleCategoryRefs } = require('./_lib/categoryBackfill');

function fmtCategory(c) {
  const obj = typeof c.toObject === 'function' ? c.toObject() : c;
  return {
    _id: obj._id.toString(),
    name: obj.name,
    slug: obj.slug,
    description: obj.description || '',
    isActive: obj.isActive !== false,
    order: obj.order || 0,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };
}

// GET /api/admin/categories
router.get('/categories', chiefEditorAccess, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    const filter = {};
    if (req.query.search) filter.name = { $regex: escapeRegex(req.query.search), $options: 'i' };
    if (req.query.isActive === 'true') filter.isActive = true;
    if (req.query.isActive === 'false') filter.isActive = false;

    const [categories, total] = await Promise.all([
      Category.find(filter).sort({ order: 1, name: 1 }).skip(skip).limit(limit),
      Category.countDocuments(filter),
    ]);

    const names = categories.map((c) => c.name);
    const counts = names.length
      ? await Article.aggregate([
          { $match: { category: { $in: names } } },
          { $group: { _id: '$category', count: { $sum: 1 } } },
        ])
      : [];
    const countMap = Object.fromEntries(counts.map((c) => [c._id, c.count]));

    res.json({
      categories: categories.map((c) => ({ ...fmtCategory(c), articleCount: countMap[c.name] || 0 })),
      total,
      page,
      hasMore: skip + categories.length < total,
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy danh mục' });
  }
});

// GET /api/admin/categories/:id
router.get('/categories/:id', chiefEditorAccess, async (req, res) => {
  try {
    const category = await Category.findById(req.params.id);
    if (!category) return res.status(404).json({ error: 'Không tìm thấy danh mục' });
    const articleCount = await Article.countDocuments({
      $or: [{ category_id: category._id }, { category: category.name }],
    });
    res.json({ category: { ...fmtCategory(category), articleCount } });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy danh mục' });
  }
});

// POST /api/admin/categories
router.post('/categories', chiefEditorAccess, async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Tên danh mục không được trống' });
    const existing = await Category.findOne({ name });
    if (existing) return res.status(409).json({ error: 'Danh mục đã tồn tại' });

    const category = await Category.create({
      name,
      slug: slugify(name) || name.toLowerCase(),
      description: String(req.body?.description || '').trim(),
      isActive: req.body?.isActive !== false,
      order: Number(req.body?.order) || 0,
    });
    await log(req, 'category.create', 'Category', category._id, { name });
    res.status(201).json({ success: true, category: fmtCategory(category) });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'Danh mục hoặc slug đã tồn tại' });
    res.status(500).json({ error: 'Lỗi tạo danh mục' });
  }
});

// PUT /api/admin/categories/:id
router.put('/categories/:id', chiefEditorAccess, async (req, res) => {
  try {
    const allowed = ['name', 'description', 'isActive', 'order'];
    const update = {};
    for (const key of allowed) {
      if (req.body[key] !== undefined) update[key] = req.body[key];
    }
    if (update.name !== undefined) {
      update.name = String(update.name).trim();
      if (!update.name) return res.status(400).json({ error: 'Tên danh mục không được trống' });
      update.slug = slugify(update.name) || update.name.toLowerCase();
    }
    const category = await Category.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true });
    if (!category) return res.status(404).json({ error: 'Không tìm thấy danh mục' });
    await log(req, 'category.update', 'Category', req.params.id, update);
    res.json({ success: true, category: fmtCategory(category) });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'Danh mục hoặc slug đã tồn tại' });
    res.status(500).json({ error: 'Lỗi cập nhật danh mục' });
  }
});

// DELETE /api/admin/categories/:id — soft-delete (isActive:false) nếu còn bài viết tham chiếu
// (theo category_id LẪN chuỗi category thô — bài cũ chưa backfill vẫn tham chiếu qua chuỗi),
// hard-delete nếu không còn bài nào tham chiếu.
router.delete('/categories/:id', chiefEditorAccess, async (req, res) => {
  try {
    const category = await Category.findById(req.params.id);
    if (!category) return res.status(404).json({ error: 'Không tìm thấy danh mục' });

    const refCount = await Article.countDocuments({
      $or: [{ category_id: category._id }, { category: category.name }],
    });
    if (refCount > 0) {
      category.isActive = false;
      await category.save();
      await log(req, 'category.delete', 'Category', req.params.id, { name: category.name, softDelete: true, refCount });
      return res.json({ success: true, softDeleted: true, refCount });
    }
    await Category.findByIdAndDelete(req.params.id);
    await log(req, 'category.delete', 'Category', req.params.id, { name: category.name, softDelete: false });
    res.json({ success: true, softDeleted: false });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi xóa danh mục' });
  }
});

// POST /api/admin/categories/backfill — gán category_id cho các Article còn thiếu (đồng bộ thủ
// công theo yêu cầu, không phải cron — cùng pattern nút "đồng bộ thủ công" đã có sẵn cho
// crawler/retry-errors, nlp/retry-errors, tags/recalculate-counts).
router.post('/categories/backfill', chiefEditorAccess, async (req, res) => {
  try {
    const result = await backfillArticleCategoryRefs();
    await log(req, 'category.update', 'Category', 'backfill', result);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi đồng bộ category_id', message: err.message });
  }
});

module.exports = router;
