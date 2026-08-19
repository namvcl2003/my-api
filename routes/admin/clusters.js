// routes/admin/clusters.js — Event Clusters (gộp/tách bài trùng sự kiện). Domain đầy đủ nhất
// trong routes/admin.js gốc (CRUD hoàn chỉnh + DTO formatter + phân trang/filter + audit log hoạt
// động + 1 role gate duy nhất) — dùng làm khuôn mẫu cho các domain khác khi tách.
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const EventCluster = require('../../models/EventCluster');
const { staffAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const { escapeRegex } = require('./_lib/text');
const { SOURCE_DISPLAY } = require('./_lib/format');

function fmtCluster(c) {
  const obj = typeof c.toObject === 'function' ? c.toObject() : c;
  const articleCount = (obj.article_ids || []).length;
  const sourceCount  = (obj.sources || []).length;

  const pad = x => String(x).padStart(2, '0');
  let dateRange = '';
  if (obj.first_seen_at) {
    const d1 = new Date(obj.first_seen_at);
    const d2 = obj.last_updated_at ? new Date(obj.last_updated_at) : new Date();
    dateRange = `${pad(d1.getDate())}/${pad(d1.getMonth()+1)} – ${pad(d2.getDate())}/${pad(d2.getMonth()+1)}`;
  }

  return {
    _id:          obj._id,
    name:         obj.event_title,
    summary:      obj.event_summary || '',
    keywords:     obj.event_keywords || [],
    category:     obj.category || '',
    status:       obj.status || 'active',
    is_featured:  obj.is_featured || false,
    isManual:     obj.cluster_method === 'manual',
    articleCount,
    sourceCount,
    dateRange,
    clusterScore: obj.cluster_score || 0,
    sources:      obj.sources || [],
    updatedAt:    obj.last_updated_at || obj.updatedAt,
  };
}

function fmtDuplicateArticle(a = {}) {
  return {
    _id: a._id?.toString?.() || String(a._id || ''),
    title: a.title || '',
    source: SOURCE_DISPLAY[a.source] || a.source || '',
    category: a.category || '',
    duplicateOf: a.duplicate_of?.toString?.() || a.duplicate_of || '',
    duplicateReason: a.duplicate_reason || '',
    duplicateScore: Number(a.duplicate_score || 0),
    nearDuplicateHash: a.near_duplicate_hash || a.content_simhash || '',
    eventId: a.event_id?.toString?.() || a.event_id || '',
  };
}

// GET /api/admin/clusters
router.get('/clusters', staffAccess, async (req, res) => {
  try {
    const page   = Math.max(1, parseInt(req.query.page) || 1);
    const limit  = parseInt(req.query.limit) || 20;
    const skip   = (page - 1) * limit;
    const filter = {};
    if (req.query.status)   filter.status   = req.query.status;
    if (req.query.category) filter.category = req.query.category;
    if (req.query.search)   filter.event_title = { $regex: escapeRegex(req.query.search), $options: 'i' };

    const [clusters, filteredTotal, allTotal, activeCount, endedCount, archivedCount, featuredCount] = await Promise.all([
      EventCluster.find(filter)
        .sort({ last_updated_at: -1, updatedAt: -1 })
        .skip(skip).limit(limit)
        .select('_id event_title event_summary event_keywords article_ids sources category cluster_score is_featured cluster_method status first_seen_at last_updated_at updatedAt'),
      EventCluster.countDocuments(filter),
      EventCluster.countDocuments({}),
      EventCluster.countDocuments({ $or: [{ status: 'active' }, { status: { $exists: false } }] }),
      EventCluster.countDocuments({ status: 'ended' }),
      EventCluster.countDocuments({ status: 'archived' }),
      EventCluster.countDocuments({ is_featured: true }),
    ]);

    res.json({
      clusters: clusters.map(fmtCluster),
      total: filteredTotal,
      page,
      hasMore: page * limit < filteredTotal,
      kpis: { total: allTotal, active: activeCount, ended: endedCount, archived: archivedCount, featured: featuredCount },
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy clusters' });
  }
});

// POST /api/admin/clusters
router.post('/clusters', staffAccess, async (req, res) => {
  try {
    const { event_title, event_summary, event_keywords, category, status } = req.body;
    if (!event_title?.trim()) return res.status(400).json({ error: 'Tên cluster không được trống' });

    const keywordsArr = Array.isArray(event_keywords)
      ? event_keywords.map(k => String(k).trim()).filter(Boolean)
      : (typeof event_keywords === 'string'
          ? event_keywords.split(',').map(k => k.trim()).filter(Boolean)
          : []);

    const now = new Date();
    const cluster = await EventCluster.create({
      event_title:    event_title.trim(),
      event_summary:  event_summary?.trim() || '',
      event_keywords: keywordsArr,
      category:       category?.trim() || '',
      status:         ['active', 'ended', 'archived'].includes(status) ? status : 'active',
      is_featured:    false,
      cluster_method: 'manual',
      cluster_score:  0,
      article_ids:    [],
      sources:        [],
      first_seen_at:  now,
      last_updated_at: now,
    });
    await log(req, 'cluster.create', 'EventCluster', cluster._id, { title: cluster.event_title });
    res.status(201).json({ success: true, cluster: fmtCluster(cluster) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi tạo cluster' });
  }
});

// GET /api/admin/clusters/:id
router.get('/clusters/:id', staffAccess, async (req, res) => {
  try {
    const cluster = await EventCluster.findById(req.params.id).lean();
    if (!cluster) return res.status(404).json({ error: 'Không tìm thấy cluster' });

    const articleIds = (cluster.article_ids || []).map(id => id.toString());
    const articles = await Article.find({ _id: { $in: articleIds.slice(0, 40) } })
      .select('_id title source category crawl_timestamp quality_score image_url view_count duplicate_of duplicate_reason duplicate_score near_duplicate_hash content_simhash event_id')
      .sort({ view_count: -1 })
      .lean();

    const srcMap = {};
    for (const a of articles) {
      const src = SOURCE_DISPLAY[a.source] || a.source || 'Khác';
      srcMap[src] = (srcMap[src] || 0) + 1;
    }
    const totalArt = articles.length || 1;
    const sourceBreakdown = Object.entries(srcMap)
      .map(([name, count]) => ({ name, count, ratio: +(count / totalArt).toFixed(3) }))
      .sort((a, b) => b.count - a.count);

    const pad = x => String(x).padStart(2, '0');
    const fmtArticle = a => {
      const d = new Date(a.crawl_timestamp || a.createdAt || Date.now());
      const diffMs = Date.now() - d.getTime();
      const diffH  = Math.floor(diffMs / 3600000);
      const timeStr = diffH < 1 ? 'vừa xong'
        : diffH < 24 ? `${diffH}h trước`
        : `${Math.floor(diffH/24)} ngày trước`;
      return {
        _id:     a._id.toString(),
        title:   a.title || '',
        source:  SOURCE_DISPLAY[a.source] || a.source || '',
        time:    timeStr,
        quality: Math.round(Number(a.quality_score) || 0),
        views:   a.view_count || 0,
        image:   a.image_url || '',
        date:    `${pad(d.getDate())}/${pad(d.getMonth()+1)}/${d.getFullYear()}`,
        duplicateOf: a.duplicate_of?.toString?.() || a.duplicate_of || '',
        duplicateReason: a.duplicate_reason || '',
        duplicateScore: Number(a.duplicate_score || 0),
        nearDuplicateHash: a.near_duplicate_hash || a.content_simhash || '',
      };
    };

    const hashGroups = {};
    for (const article of articles) {
      const hash = article.near_duplicate_hash || article.content_simhash;
      if (!hash) continue;
      hashGroups[hash] = hashGroups[hash] || [];
      hashGroups[hash].push(fmtDuplicateArticle(article));
    }
    const duplicateGroups = Object.entries(hashGroups)
      .filter(([, items]) => items.length > 1)
      .map(([hash, items]) => ({
        hash,
        original: items.find(item => !item.duplicateOf) || items[0],
        duplicates: items.filter(item => item.duplicateOf),
        candidates: items,
        count: items.length,
      }));

    res.json({
      cluster: fmtCluster(cluster),
      articles: articles.map(fmtArticle),
      sourceBreakdown,
      duplicateGroups,
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy chi tiết cluster' });
  }
});

// PUT /api/admin/clusters/:id
router.put('/clusters/:id', staffAccess, async (req, res) => {
  try {
    const allowed = ['event_title', 'event_summary', 'event_keywords', 'is_featured', 'status', 'category'];
    const setFields = { last_updated_at: new Date() };
    for (const key of allowed) {
      if (req.body[key] !== undefined) setFields[key] = req.body[key];
    }

    const ops = { $set: setFields };
    const idsRemove = req.body.article_ids_remove;
    if (Array.isArray(idsRemove) && idsRemove.length) {
      ops.$pull = { article_ids: { $in: idsRemove } };
    }

    const cluster = await EventCluster.findByIdAndUpdate(req.params.id, ops, { new: true });
    if (!cluster) return res.status(404).json({ error: 'Không tìm thấy cluster' });
    if (Array.isArray(idsRemove) && idsRemove.length) {
      await Article.updateMany(
        { _id: { $in: idsRemove }, event_id: cluster._id },
        { $unset: { event_id: '' } }
      );
    }
    await log(req, 'cluster.update', 'EventCluster', req.params.id, setFields);
    res.json({ success: true, cluster: fmtCluster(cluster) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi cập nhật cluster' });
  }
});

// POST /api/admin/clusters/:id/duplicates
router.post('/clusters/:id/duplicates', staffAccess, async (req, res) => {
  try {
    const { originalArticleId, duplicateArticleIds = [], reason = 'Admin marked duplicate' } = req.body;
    const duplicateIds = Array.isArray(duplicateArticleIds)
      ? duplicateArticleIds.map(id => String(id).trim()).filter(Boolean)
      : [];
    if (!originalArticleId || duplicateIds.length === 0) {
      return res.status(400).json({ error: 'Cần chọn bài gốc và ít nhất một bài duplicate' });
    }

    const cluster = await EventCluster.findById(req.params.id);
    if (!cluster) return res.status(404).json({ error: 'Không tìm thấy cluster' });

    const allIds = [String(originalArticleId), ...duplicateIds];
    const articles = await Article.find({ _id: { $in: allIds } }).select('_id source').lean();
    if (articles.length !== allIds.length) {
      return res.status(404).json({ error: 'Một số bài viết không tồn tại' });
    }

    await Article.updateOne(
      { _id: originalArticleId },
      {
        $set: { event_id: cluster._id },
        $unset: { duplicate_of: '', duplicate_reason: '', duplicate_score: '' },
      }
    );
    await Article.updateMany(
      { _id: { $in: duplicateIds } },
      {
        $set: {
          duplicate_of: String(originalArticleId),
          duplicate_reason: reason,
          duplicate_score: 1,
          event_id: cluster._id,
        },
      }
    );

    cluster.article_ids = Array.from(new Set([...(cluster.article_ids || []).map(id => id.toString()), ...allIds]));
    cluster.sources = Array.from(new Set([...(cluster.sources || []), ...articles.map(a => a.source).filter(Boolean)]));
    cluster.last_updated_at = new Date();
    await cluster.save();

    await log(req, 'duplicate.merge', 'EventCluster', req.params.id, {
      originalArticleId,
      duplicateArticleIds: duplicateIds,
    });
    res.json({ success: true, cluster: fmtCluster(cluster) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi gộp bài trùng', message: err.message });
  }
});

// POST /api/admin/clusters/:id/split
router.post('/clusters/:id/split', staffAccess, async (req, res) => {
  try {
    const articleIds = Array.isArray(req.body.articleIds)
      ? req.body.articleIds.map(id => String(id).trim()).filter(Boolean)
      : [];
    if (articleIds.length === 0) {
      return res.status(400).json({ error: 'Cần chọn bài để tách khỏi cụm' });
    }

    const cluster = await EventCluster.findByIdAndUpdate(
      req.params.id,
      {
        $pull: { article_ids: { $in: articleIds } },
        $set: { last_updated_at: new Date() },
      },
      { new: true }
    );
    if (!cluster) return res.status(404).json({ error: 'Không tìm thấy cluster' });

    await Article.updateMany(
      { _id: { $in: articleIds } },
      {
        $unset: {
          event_id: '',
          duplicate_of: '',
          duplicate_reason: '',
          duplicate_score: '',
        },
      }
    );

    await log(req, 'duplicate.split', 'EventCluster', req.params.id, { articleIds });
    res.json({ success: true, cluster: fmtCluster(cluster) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi tách bài khỏi cụm', message: err.message });
  }
});

// DELETE /api/admin/clusters/:id
router.delete('/clusters/:id', staffAccess, async (req, res) => {
  try {
    const cluster = await EventCluster.findByIdAndDelete(req.params.id);
    if (!cluster) return res.status(404).json({ error: 'Không tìm thấy cluster' });
    await log(req, 'cluster.delete', 'EventCluster', req.params.id, { title: cluster.event_title });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi xóa cluster' });
  }
});

// POST /api/admin/clusters/bulk-archive — chuyển hàng loạt cluster sang trạng thái 'archived'.
// Cùng lý do với bulk-delete bên dưới: hệ thống tự tạo hàng trăm cluster/ngày qua NLP, BTV cần
// duyệt/dọn hàng loạt thay vì bấm từng cluster một.
router.post('/clusters/bulk-archive', staffAccess, async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.clusterIds)
      ? req.body.clusterIds.map((id) => String(id).trim()).filter(Boolean)
      : [];
    if (ids.length === 0) {
      return res.status(400).json({ error: 'Cần chọn ít nhất 1 cluster để lưu trữ' });
    }
    const result = await EventCluster.updateMany(
      { _id: { $in: ids } },
      { $set: { status: 'archived', last_updated_at: new Date() } }
    );
    await log(req, 'cluster.bulkArchive', 'EventCluster', 'bulk-archive', {
      count: result.modifiedCount, ids,
    });
    res.json({ success: true, archived: result.modifiedCount });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lưu trữ cluster hàng loạt', message: err.message });
  }
});

// POST /api/admin/clusters/bulk-delete
router.post('/clusters/bulk-delete', staffAccess, async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.clusterIds)
      ? req.body.clusterIds.map((id) => String(id).trim()).filter(Boolean)
      : [];
    if (ids.length === 0) {
      return res.status(400).json({ error: 'Cần chọn ít nhất 1 cluster để xóa' });
    }
    const result = await EventCluster.deleteMany({ _id: { $in: ids } });
    await log(req, 'cluster.bulkDelete', 'EventCluster', 'bulk-delete', {
      count: result.deletedCount, ids,
    });
    res.json({ success: true, deleted: result.deletedCount });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi xóa cluster hàng loạt', message: err.message });
  }
});

module.exports = router;
