// routes/admin/sources.js — Crawler Sources (/sources/*) + Crawler Control (/crawler/*). Gộp 2
// section gốc vào 1 file domain (đúng theo lộ trình tách) vì cùng thao tác trên CrawlerSource và
// crawlerManager/crawlerScheduler. Fix đi kèm: 'source.test_run' và 'crawler.retryErrors' trước
// đây KHÔNG có trong enum AuditLog nên bị nuốt lỗi im lặng — đã bổ sung ở Giai đoạn 1 §A3.
//
// Lưu ý phân quyền không đồng nhất giữ nguyên như bản gốc (không tự ý đổi khi tách): mọi route
// /sources/* và /crawler/* dùng systemAdminAccess (admin-only) TRỪ PATCH /sources/:id/toggle dùng
// staffAccess (3-tier) — nghĩa là moderator bật/tắt được nguồn nhưng không tạo/sửa/xoá được. Đây
// là phát hiện thật từ đợt audit (Users §3.8), không sửa ở lần tách này — xem ghi chú "Ngoài phạm
// vi" trong kế hoạch tổng thể.
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const CrawlerSource = require('../../models/CrawlerSource');
const CrawlerSourceTestRun = require('../../models/CrawlerSourceTestRun');
const CrawlQueue = require('../../models/CrawlQueue');
const CrawlerRun = require('../../models/CrawlerRun');
const crawlerManager = require('../../services/crawlerManager');
const crawlerScheduler = require('../../services/crawlerSchedulerService');
const crawlerSourceTestService = require('../../services/crawlerSourceTestService');
const { staffAccess, systemAdminAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const { relativeTime } = require('./_lib/format');
const { getSettings } = require('./_lib/settings');

// Default source definitions — used for auto-seeding
const DEFAULT_SOURCES = [
  { name: 'Dân Trí',    sourceKey: 'dantri',      url: 'https://dantri.com.vn/rss/trang-chu.rss',       crawlFreq: 30,  trustScore: 9, defaultCategory: 'Thời sự' },
  { name: 'VnExpress',  sourceKey: 'vnexpress',   url: 'https://vnexpress.net/rss/tin-moi-nhat.rss',     crawlFreq: 30,  trustScore: 9, defaultCategory: 'Thời sự' },
  { name: 'Vietnamnet', sourceKey: 'vietnamnet',  url: 'https://vietnamnet.vn/rss/tin-tuc-24h.rss',      crawlFreq: 60,  trustScore: 8, defaultCategory: 'Thời sự' },
  { name: 'Tuổi Trẻ',  sourceKey: 'tuoitre',     url: 'https://tuoitre.vn/rss/tin-moi-nhat.rss',        crawlFreq: 30,  trustScore: 9, defaultCategory: 'Thời sự' },
  { name: 'Thanh Niên', sourceKey: 'thanhnien',   url: 'https://thanhnien.vn/rss/home.rss',              crawlFreq: 60,  trustScore: 8, defaultCategory: 'Thời sự' },
];

function fmtSource(s, weekBarsMap) {
  const obj = typeof s.toObject === 'function' ? s.toObject() : s;
  const key = obj.sourceKey || '';
  const errorLogs = [];
  if (obj.crawlerStatus === 'error' && obj.lastErrorMsg) {
    errorLogs.push({ level: 'error', msg: obj.lastErrorMsg, time: relativeTime(obj.lastCrawlAt) });
  }
  return {
    _id: obj._id.toString(),
    name: obj.name,
    sourceKey: key,
    url: obj.url,
    crawlFreq: obj.crawlFreq,
    trustScore: obj.trustScore,
    defaultCategory: obj.defaultCategory,
    enabled: obj.enabled,
    crawlerStatus: obj.crawlerStatus || 'idle',
    lastCrawlAt: relativeTime(obj.lastCrawlAt),
    lastErrorMsg: obj.lastErrorMsg || '',
    articlesLast7Days: obj.articlesLast7Days || 0,
    successRate: obj.successRate ?? 0.8,
    weekBars: (weekBarsMap && key) ? (weekBarsMap[key] || []) : [],
    errorLogs,
  };
}

// Build 7-day bar chart data (normalized 0-1) per source
async function buildWeekBarsMap(sourceKeys) {
  if (!sourceKeys || sourceKeys.length === 0) return {};
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    .toISOString().substring(0, 10);
  const rows = await Article.aggregate([
    { $match: { source: { $in: sourceKeys }, crawl_timestamp: { $gte: since } } },
    { $group: {
      _id: {
        source: '$source',
        day: { $substr: ['$crawl_timestamp', 0, 10] }
      },
      count: { $sum: 1 }
    }}
  ]);

  // Group by source → array of 7 day counts
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (6 - i));
    return d.toISOString().substring(0, 10);
  });

  const map = {};
  for (const key of sourceKeys) map[key] = Array(7).fill(0);
  for (const row of rows) {
    const dayIdx = days.indexOf(row._id.day);
    if (dayIdx !== -1 && map[row._id.source]) {
      map[row._id.source][dayIdx] = row.count;
    }
  }

  // Normalize each source's bars to 0-1
  for (const key of sourceKeys) {
    const bars = map[key];
    const maxVal = Math.max(...bars, 1);
    map[key] = bars.map(v => parseFloat((v / maxVal).toFixed(3)));
  }
  return map;
}

// Auto-seed sources from DEFAULT_SOURCES if collection is empty
async function ensureSourcesSeeded() {
  const count = await CrawlerSource.countDocuments();
  if (count > 0) return;

  // Pull real article counts per source
  const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    .toISOString().substring(0, 10);
  const articleCounts = await Article.aggregate([
    { $match: { source: { $in: DEFAULT_SOURCES.map(s => s.sourceKey) }, crawl_timestamp: { $gte: since7d } } },
    { $group: { _id: '$source', count: { $sum: 1 } } }
  ]);
  const countMap = Object.fromEntries(articleCounts.map(r => [r._id, r.count]));

  const docs = DEFAULT_SOURCES.map(s => ({
    ...s,
    enabled: true,
    crawlerStatus: 'idle',
    articlesLast7Days: countMap[s.sourceKey] || 0,
    successRate: 0.9,
  }));
  await CrawlerSource.insertMany(docs, { ordered: false });
}

// Sync articlesLast7Days on each source from real Article counts
async function syncSourceStats() {
  const sources = await CrawlerSource.find({ sourceKey: { $exists: true, $ne: '' } }).select('_id sourceKey');
  if (sources.length === 0) return;
  const keys = sources.map(s => s.sourceKey);
  const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    .toISOString().substring(0, 10);
  const rows = await Article.aggregate([
    { $match: { source: { $in: keys }, crawl_timestamp: { $gte: since7d } } },
    { $group: { _id: '$source', count: { $sum: 1 } } }
  ]);
  const countMap = Object.fromEntries(rows.map(r => [r._id, r.count]));
  await Promise.all(sources.map(s =>
    CrawlerSource.updateOne({ _id: s._id }, { $set: { articlesLast7Days: countMap[s.sourceKey] || 0 } })
  ));
}

// GET /api/admin/sources
router.get('/sources', systemAdminAccess, async (req, res) => {
  try {
    await ensureSourcesSeeded();
    await syncSourceStats();

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    // Danh sách nguồn crawl vốn nhỏ (curated) nên lấy hết 1 lần rồi cắt trang trong bộ nhớ —
    // articles24h vẫn phải tính trên TOÀN BỘ nguồn (không chỉ trang hiện tại), nếu không KPI sẽ
    // đổi giá trị tuỳ theo người dùng đang xem trang nào.
    const allSources = await CrawlerSource.find().sort({ createdAt: 1 });
    const total = allSources.length;
    const pageSources = allSources.slice(skip, skip + limit);
    const sourceKeys = pageSources.map(s => s.sourceKey).filter(Boolean);
    const weekBarsMap = await buildWeekBarsMap(sourceKeys);

    const articles24h = allSources.reduce((sum, s) => sum + Math.round((s.articlesLast7Days || 0) / 7), 0);
    // activeCount/errorCount phải tính trên toàn bộ nguồn (không chỉ trang hiện tại) — cùng lý do
    // với articles24h — để làm KPI header, tách biệt với "sources" (chỉ chứa dữ liệu trang hiện tại).
    const activeCount = allSources.filter(s => s.enabled).length;
    const errorCount = allSources.filter(s => (s.crawlerStatus || 'idle') === 'error').length;
    res.json({
      sources: pageSources.map(s => fmtSource(s, weekBarsMap)),
      total,
      page,
      hasMore: skip + pageSources.length < total,
      articles24h,
      activeCount,
      errorCount,
    });
  } catch (err) {
    console.error('GET /admin/sources error:', err);
    res.status(500).json({ error: 'Lỗi lấy nguồn crawl' });
  }
});

// POST /api/admin/sources
router.post('/sources', systemAdminAccess, async (req, res) => {
  try {
    const source = await CrawlerSource.create(req.body);
    await log(req, 'source.create', 'CrawlerSource', source._id, { name: source.name });
    res.status(201).json({ success: true, source: fmtSource(source, null) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi tạo nguồn: ' + err.message });
  }
});

// POST /api/admin/sources/test-url
router.post('/sources/test-url', systemAdminAccess, async (req, res) => {
  try {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'URL không được trống' });

    let target;
    try {
      target = new URL(url);
    } catch (_) {
      return res.status(400).json({ error: 'URL không hợp lệ' });
    }
    if (!['http:', 'https:'].includes(target.protocol)) {
      return res.status(400).json({ error: 'Chỉ hỗ trợ HTTP/HTTPS' });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const startedAt = Date.now();
    let response;
    try {
      response = await fetch(target.toString(), {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'VNNEWS Admin Source Tester/1.0',
          Accept: 'text/html,application/rss+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });
    } finally {
      clearTimeout(timeout);
    }

    const contentType = response.headers.get('content-type') || '';
    res.json({
      success: response.ok,
      statusCode: response.status,
      contentType,
      responseTimeMs: Date.now() - startedAt,
      message: response.ok ? 'Kết nối thành công' : `HTTP ${response.status}`,
    });
  } catch (err) {
    res.status(200).json({
      success: false,
      message: err.name === 'AbortError' ? 'Kết nối quá thời gian' : err.message,
    });
  }
});

// GET /api/admin/sources/test-runs
router.get('/sources/test-runs', systemAdminAccess, async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(20, parseInt(req.query.limit, 10) || 10));
    const runs = await CrawlerSourceTestRun.find()
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();
    res.json({ runs });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy lịch sử test nguồn crawl', message: err.message });
  }
});

// GET /api/admin/sources/test-runs/latest
router.get('/sources/test-runs/latest', systemAdminAccess, async (req, res) => {
  try {
    const run = await CrawlerSourceTestRun.findOne()
      .sort({ createdAt: -1 })
      .lean();
    res.json({ run });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy lần test nguồn crawl mới nhất', message: err.message });
  }
});

// POST /api/admin/sources/test-runs/run
router.post('/sources/test-runs/run', systemAdminAccess, async (req, res) => {
  try {
    const sourceIds = Array.isArray(req.body?.sourceIds) ? req.body.sourceIds.filter(Boolean) : [];
    const sampleSize = Math.max(1, Math.min(5, parseInt(req.body?.sampleSize, 10) || 3));
    const includeDisabled = req.body?.includeDisabled === true;
    const result = await crawlerSourceTestService.runCrawlerSourceTests({
      sourceIds,
      sampleSize,
      includeDisabled,
    });
    const run = await CrawlerSourceTestRun.create({
      name: String(req.body?.name || 'crawler-source-test-admin').trim(),
      ...result,
      createdBy: {
        userId: req.user?._id?.toString?.() || req.user?._id || '',
        email: req.user?.email || '',
      },
    });

    await log(req, 'source.test_run', 'CrawlerSourceTestRun', run._id, {
      sourceCount: run.sourceCount,
      sampleSize: run.sampleSize,
      status: run.status,
    });

    res.status(201).json({
      message: 'Đã chạy bộ test nguồn crawl',
      run,
    });
  } catch (err) {
    console.error('Crawler source test run error:', err);
    res.status(500).json({ error: 'Lỗi chạy test nguồn crawl', message: err.message });
  }
});

// PUT /api/admin/sources/:id
router.put('/sources/:id', systemAdminAccess, async (req, res) => {
  try {
    const source = await CrawlerSource.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!source) return res.status(404).json({ error: 'Không tìm thấy nguồn' });
    await log(req, 'source.update', 'CrawlerSource', req.params.id, req.body);
    const weekBarsMap = source.sourceKey ? await buildWeekBarsMap([source.sourceKey]) : null;
    res.json({ success: true, source: fmtSource(source, weekBarsMap) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi cập nhật nguồn' });
  }
});

// DELETE /api/admin/sources/:id
router.delete('/sources/:id', systemAdminAccess, async (req, res) => {
  try {
    const source = await CrawlerSource.findByIdAndDelete(req.params.id);
    if (!source) return res.status(404).json({ error: 'Không tìm thấy nguồn' });
    await log(req, 'source.delete', 'CrawlerSource', req.params.id, { name: source.name });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi xóa nguồn' });
  }
});

// PATCH /api/admin/sources/:id/toggle
router.patch('/sources/:id/toggle', staffAccess, async (req, res) => {
  try {
    const { enabled } = req.body;
    const source = await CrawlerSource.findByIdAndUpdate(
      req.params.id,
      { enabled, crawlerStatus: enabled ? 'idle' : 'stopped' },
      { new: true }
    );
    if (!source) return res.status(404).json({ error: 'Không tìm thấy nguồn' });
    await log(req, 'source.toggle', 'CrawlerSource', req.params.id, { enabled });
    const weekBarsMap = source.sourceKey ? await buildWeekBarsMap([source.sourceKey]) : null;
    res.json({ success: true, source: fmtSource(source, weekBarsMap) });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi toggle nguồn' });
  }
});

// GET /api/admin/crawler/status
router.get('/crawler/status', systemAdminAccess, async (req, res) => {
  try {
    const [managerStatus, sources, recentErrors, queueStats] = await Promise.all([
      crawlerManager.getStatus(),
      CrawlerSource.find({ enabled: true })
        .select('_id name crawlerStatus lastCrawlAt lastErrorMsg'),
      Article.find({ crawl_status: 'failed' })
        .sort({ crawl_timestamp: -1 }).limit(5)
        .select('title source crawl_timestamp'),
      CrawlQueue.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ])
    ]);

    const running = sources.filter(s => s.crawlerStatus === 'running').length;
    const errors = sources.filter(s => s.crawlerStatus === 'error').length;

    res.json({
      ...managerStatus,
      scheduler: crawlerScheduler.getStatus(),
      status: managerStatus.crawlerRunning ? 'running' : errors > 0 ? 'error' : running > 0 ? 'running' : 'idle',
      sources: sources.map(s => ({
        id: s._id, name: s.name,
        status: s.crawlerStatus, lastCrawlAt: s.lastCrawlAt, errorMsg: s.lastErrorMsg,
      })),
      queue: queueStats.reduce((acc, item) => {
        acc[item._id || 'unknown'] = item.count;
        return acc;
      }, {}),
      recentErrors,
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy trạng thái crawler' });
  }
});

router.get('/crawler/schedule', systemAdminAccess, async (req, res) => {
  try {
    await crawlerScheduler.loadFromSettings({ startIfEnabled: false });
    res.json({ scheduler: crawlerScheduler.getStatus() });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy cấu hình lịch crawl', message: err.message });
  }
});

router.put('/crawler/schedule', systemAdminAccess, async (req, res) => {
  try {
    const { enabled, cron, mode, runOnStart, runNlpAfterCrawl, nlpLimit } = req.body || {};
    const scheduler = await crawlerScheduler.updateConfig({
      enabled: enabled === true,
      cron: cron || crawlerScheduler.getStatus().cron,
      mode: mode || crawlerScheduler.getStatus().mode,
      runOnStart: runOnStart === true,
      runNlpAfterCrawl: runNlpAfterCrawl !== false,
      // ?? (không phải ||) vì 0 là giá trị hợp lệ có ý nghĩa ("xử lý hết backlog") — 0 || x sẽ
      // sai vì 0 bị coi là falsy, luôn rơi xuống fallback dù người dùng cố tình đặt 0.
      nlpLimit: Number(nlpLimit ?? crawlerScheduler.getStatus().nlpLimit ?? 0),
    });
    await log(req, 'crawler.schedule.update', 'SystemSettings', 'main', scheduler);
    res.json({ success: true, scheduler });
  } catch (err) {
    res.status(400).json({ error: 'Lỗi lưu cấu hình lịch crawl', message: err.message });
  }
});

// POST /api/admin/crawler/trigger
router.post('/crawler/trigger', systemAdminAccess, async (req, res) => {
  try {
    const { sourceId, mode = '2', runNlpAfterCrawl } = req.body;
    const settings = await getSettings();
    const result = await crawlerManager.startCrawler({
      mode,
      triggerType: 'admin',
      runNlpAfterCrawl: runNlpAfterCrawl ?? settings.crawler?.runNlpAfterCrawl ?? true,
      nlpLimit: settings.crawler?.nlpLimit ?? process.env.NLP_WORKER_LIMIT ?? '0',
      requestedBy: { userId: req.user?._id?.toString(), email: req.user?.email },
      sourceId,
    });
    await log(req, 'crawler.trigger', 'CrawlerSource', sourceId, {});
    res.status(result.alreadyRunning ? 200 : 202).json({
      success: true,
      alreadyRunning: result.alreadyRunning || false,
      message: result.alreadyRunning ? 'Crawler đang chạy' : 'Đã kích hoạt crawler',
      run: result.run
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi kích hoạt crawler', message: err.message });
  }
});

// POST /api/admin/crawler/retry-errors
router.post('/crawler/retry-errors', systemAdminAccess, async (req, res) => {
  try {
    const settings = await getSettings();
    const failedCount = await CrawlQueue.countDocuments({ status: 'failed' });
    const result = await crawlerManager.startCrawler({
      mode: 'r',
      triggerType: 'retry',
      runNlpAfterCrawl: req.body?.runNlpAfterCrawl ?? settings.crawler?.runNlpAfterCrawl ?? true,
      nlpLimit: settings.crawler?.nlpLimit ?? process.env.NLP_WORKER_LIMIT ?? '0',
      requestedBy: { userId: req.user?._id?.toString(), email: req.user?.email },
    });
    await log(req, 'crawler.retryErrors', 'CrawlQueue', 'failed', { failedCount });
    res.status(result.alreadyRunning ? 200 : 202).json({
      success: true,
      failedCount,
      alreadyRunning: result.alreadyRunning || false,
      message: result.alreadyRunning ? 'Crawler đang chạy' : 'Đã kích hoạt retry các URL crawl lỗi',
      run: result.run
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi retry crawl', message: err.message });
  }
});

// POST /api/admin/crawler/stop   POST /api/admin/crawler/restart
router.post('/crawler/:action', systemAdminAccess, async (req, res) => {
  try {
    const { action } = req.params;
    const { sourceId, mode = '2' } = req.body;
    if (!['stop', 'restart'].includes(action)) return res.status(400).json({ error: 'Hành động không hợp lệ' });

    let result;
    if (action === 'stop') {
      result = await crawlerManager.stopCrawler();
      await CrawlerSource.updateMany(sourceId ? { _id: sourceId } : {}, { crawlerStatus: 'stopped' });
    } else {
      result = await crawlerManager.restartCrawler({
        mode,
        triggerType: 'admin',
        requestedBy: { userId: req.user?._id?.toString(), email: req.user?.email },
        sourceId,
      });
    }

    await log(req, `crawler.${action}`, 'CrawlerSource', sourceId, {});
    res.status(action === 'restart' ? 202 : 200).json({ success: true, message: `Crawler đã ${action}`, result });
  } catch (err) {
    res.status(500).json({ error: `Lỗi ${req.params.action} crawler`, message: err.message });
  }
});

router.get('/crawler/runs', systemAdminAccess, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    const [runs, total] = await Promise.all([
      CrawlerRun.find().sort({ startedAt: -1 }).skip(skip).limit(limit).lean(),
      CrawlerRun.countDocuments(),
    ]);
    res.json({ runs, total, page, hasMore: skip + runs.length < total });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy lịch sử crawler', message: err.message });
  }
});

module.exports = router;
