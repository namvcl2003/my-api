// routes/admin/nlp.js — Hàng đợi NLP (/nlp/queue, /nlp/run, /nlp/stop, /nlp/retry-errors) + trạng
// thái model AI (/nlp/models*). Tách từ routes/admin.js. Fix đi kèm: POST /nlp/run và
// POST /nlp/retry-errors trước đây KHÔNG hề gọi log() (không phải lỗi enum — thiếu hẳn lời gọi,
// khác các domain khác) — đã thêm log() ở đây với action 'nlp.run'/'nlp.retry_errors' (đã có sẵn
// trong enum từ Giai đoạn 1 §A3).
const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const axios = require('axios');

const Article = require('../../models/Article');
const CrawlerRun = require('../../models/CrawlerRun');
const CrawlQueue = require('../../models/CrawlQueue');
const crawlerManager = require('../../services/crawlerManager');
const { systemAdminAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const { distributionMap } = require('./_lib/format');
const { getSettings } = require('./_lib/settings');

// GET /api/admin/nlp/queue
// errors (lỗi) và pendingItems (chờ) dùng tham số phân trang RIÊNG (errorsPage/pendingPage) thay
// vì page/limit chung — vì 1 response này gộp nhiều danh sách khác nhau cùng lúc (dashboard-style),
// dùng chung 1 cặp page/limit sẽ không rõ áp dụng cho danh sách nào. Mặc định (không truyền tham
// số) giữ đúng hành vi cũ để không phá vỡ panel "Live Queue Feed" đang gộp preview từ 4 nguồn.
router.get('/nlp/queue', systemAdminAccess, async (req, res) => {
  try {
    const errorsPage = Math.max(1, parseInt(req.query.errorsPage) || 1);
    const errorsLimit = Math.min(50, Math.max(1, parseInt(req.query.errorsLimit) || 10));
    const errorsSkip = (errorsPage - 1) * errorsLimit;
    const pendingPage = Math.max(1, parseInt(req.query.pendingPage) || 1);
    const pendingLimit = Math.min(50, Math.max(1, parseInt(req.query.pendingLimit) || 12));
    const pendingSkip = (pendingPage - 1) * pendingLimit;

    const [
      pending,
      processing,
      failed,
      lastNlpRun,
      errors,
      pendingItems,
      processingItems,
      crawlQueueItems,
    ] = await Promise.all([
      Article.countDocuments({ nlp_status: 'pending' }),
      Article.countDocuments({ nlp_status: 'processing' }),
      Article.countDocuments({ nlp_status: 'failed' }),
      CrawlerRun.findOne({ type: 'nlp' }).sort({ startedAt: -1 }).lean(),
      Article.find({ nlp_status: 'failed' })
        .sort({ processed_at: -1, crawl_timestamp: -1 })
        .skip(errorsSkip).limit(errorsLimit)
        .select('_id title source crawl_timestamp crawl_error')
        .lean(),
      Article.find({ nlp_status: 'pending' })
        .sort({ crawl_timestamp: -1, discovered_at: -1, createdAt: -1 })
        .skip(pendingSkip).limit(pendingLimit)
        .select('_id title source category crawl_timestamp discovered_at createdAt quality_score summary_status nlp_status')
        .lean(),
      Article.find({ nlp_status: 'processing' })
        .sort({ processed_at: -1, crawl_timestamp: -1 })
        .limit(8)
        .select('_id title source category crawl_timestamp processed_at quality_score summary_status nlp_status')
        .lean(),
      CrawlQueue.find({ status: { $in: ['pending', 'processing', 'failed'] } })
        .sort({ status: 1, first_seen_at: -1 })
        .limit(12)
        .select('_id url source category_hint status retry_count first_seen_at last_attempt_at last_error article_id')
        .lean(),
    ]);

    res.json({
      pending,
      processing,
      failed,
      errors,
      errorsPage,
      errorsTotal: failed,
      errorsHasMore: errorsSkip + errors.length < failed,
      pendingItems,
      pendingPage,
      pendingTotal: pending,
      pendingHasMore: pendingSkip + pendingItems.length < pending,
      processingItems,
      crawlQueueItems,
      running: crawlerManager.isNlpRunning(),
      lastRun: lastNlpRun,
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy NLP queue', message: err.message });
  }
});

router.post('/nlp/run', systemAdminAccess, async (req, res) => {
  try {
    const { limit, reprocess } = req.body || {};
    const settings = await getSettings();
    const result = await crawlerManager.startNlpWorker({
      triggerType: 'admin',
      limit: limit ?? settings.crawler?.nlpLimit ?? process.env.NLP_WORKER_LIMIT ?? '0',
      reprocess: reprocess === true,
      requestedBy: { userId: req.user?._id?.toString(), email: req.user?.email },
    });
    await log(req, 'nlp.run', 'CrawlerRun', result.run?._id || result.runId, { limit, reprocess: reprocess === true });
    res.status(result.alreadyRunning ? 200 : 202).json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi chạy NLP worker', message: err.message });
  }
});

router.post('/nlp/stop', systemAdminAccess, async (req, res) => {
  try {
    const result = await crawlerManager.stopNlpWorker();
    await log(req, 'nlp.stop', 'CrawlerRun', result.runId, {});
    res.json({ success: true, message: result.stopped ? 'NLP worker đã dừng' : 'NLP worker không chạy', result });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi dừng NLP worker', message: err.message });
  }
});

// POST /api/admin/nlp/retry-errors
router.post('/nlp/retry-errors', systemAdminAccess, async (req, res) => {
  try {
    const result = await Article.updateMany(
      { nlp_status: 'failed' },
      {
        nlp_status: 'pending',
        summary_status: 'pending',
        nlp_error: '',
        processed_at: null,
      }
    );
    await log(req, 'nlp.retry_errors', 'Article', null, { retried: result.modifiedCount });
    res.json({ success: true, retried: result.modifiedCount });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi retry NLP' });
  }
});

// GET /api/admin/nlp/models
router.get('/nlp/models', systemAdminAccess, async (req, res) => {
  try {
    const settings = await getSettings();
    const vit5Url = settings.integrations?.vit5Url || 'http://localhost:5000';
    const biUrl = settings.integrations?.biEncoderUrl || 'http://localhost:5001';

    const resolveModelPath = (modelPath) => {
      if (!modelPath) return null;
      return path.isAbsolute(modelPath)
        ? modelPath
        : path.resolve(__dirname, '../..', modelPath);
    };

    const localModel = (name, envName) => {
      const rawPath = process.env[envName] || '';
      const resolvedPath = resolveModelPath(rawPath);
      const exists = resolvedPath ? fs.existsSync(resolvedPath) : false;
      return {
        name,
        status: exists ? 'local' : rawPath ? 'missing' : 'not_configured',
        latencyMs: null,
        url: rawPath || '',
        path: resolvedPath,
        mode: 'local',
      };
    };

    const modelStatus = (model) => {
      if (['local', 'online'].includes(model.status)) return 'available';
      if (model.status === 'missing') return 'missing';
      return 'not_configured';
    };

    const checkModel = async (url, name) => {
      try {
        const start = Date.now();
        await axios.get(`${url}/health`, { timeout: 4000 });
        return { name, status: 'online', latencyMs: Date.now() - start, url, mode: 'service' };
      } catch {
        return { name, status: 'offline', latencyMs: null, url, mode: 'service' };
      }
    };

    const models = [
      localModel('vit5-summary', 'VIT5_MODEL'),
      localModel('category-bi-encoder', 'CATEGORY_BI_ENCODER_MODEL'),
      localModel('phobert-category', 'PHOBERT_CATEGORY_MODEL'),
    ];

    if (process.env.NLP_SERVICE_HEALTH_CHECK === 'true') {
      const [vit5Service, biEncoderService] = await Promise.all([
        checkModel(vit5Url, 'vit5'),
        checkModel(biUrl, 'bi-encoder'),
      ]);
      models.push(vit5Service, biEncoderService);
    }

    const [
      lastRun,
      nlpStatusRows,
      summaryModelRows,
      classificationRows,
      embeddingCount,
      totalArticles,
    ] = await Promise.all([
      CrawlerRun.findOne({ type: 'nlp' })
        .sort({ startedAt: -1 })
        .select('status triggerType startedAt endedAt durationMs stats errorMessage requestedBy')
        .lean(),
      Article.aggregate([
        { $group: { _id: '$nlp_status', count: { $sum: 1 } } },
      ]),
      Article.aggregate([
        { $match: { summary_status: 'done' } },
        { $group: { _id: '$summary_model', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Article.aggregate([
        { $match: { nlp_status: 'done' } },
        { $group: { _id: '$classification_method', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Article.countDocuments({ embedding: { $exists: true, $type: 'array', $ne: [] } }),
      Article.countDocuments(),
    ]);

    const summaryModels = distributionMap(summaryModelRows);
    const classificationMethods = distributionMap(classificationRows);
    const nlpStatuses = distributionMap(nlpStatusRows);
    const vit5SummaryCount = summaryModelRows
      .filter(row => row._id && !String(row._id).startsWith('fallback'))
      .reduce((sum, row) => sum + row.count, 0);
    const fallbackSummaryCount = summaryModelRows
      .filter(row => !row._id || String(row._id).startsWith('fallback'))
      .reduce((sum, row) => sum + row.count, 0);
    const phobertCount = classificationRows
      .filter(row => String(row._id || '').startsWith('phobert'))
      .reduce((sum, row) => sum + row.count, 0);
    const biEncoderCount = classificationRows
      .filter(row => String(row._id || '').includes('bi-encoder'))
      .reduce((sum, row) => sum + row.count, 0);
    const classificationFallbackCount = classificationRows
      .filter(row => {
        const key = String(row._id || '');
        return !key || key.includes('fallback') || key.startsWith('keyword');
      })
      .reduce((sum, row) => sum + row.count, 0);

    const modelSummary = {
      vit5: modelStatus(models.find(model => model.name === 'vit5-summary') || {}),
      phobert: modelStatus(models.find(model => model.name === 'phobert-category') || {}),
      biEncoder: modelStatus(models.find(model => model.name === 'category-bi-encoder') || {}),
    };

    res.json({
      models,
      summary: {
        modelSummary,
        running: crawlerManager.isNlpRunning(),
        lastRun: lastRun ? {
          id: lastRun._id,
          status: lastRun.status,
          triggerType: lastRun.triggerType,
          startedAt: lastRun.startedAt,
          endedAt: lastRun.endedAt,
          durationSeconds: Math.round((lastRun.durationMs || 0) / 100) / 10,
          processed: lastRun.stats?.nlpProcessed || lastRun.stats?.totalProcessed || 0,
          vit5Summaries: lastRun.stats?.nlpVit5Summaries || 0,
          fallbackSummaries: lastRun.stats?.nlpFallbackSummaries || 0,
          errorMessage: lastRun.errorMessage || '',
        } : null,
        nlpStatuses,
        usage: {
          summaryModels,
          classificationMethods,
          vit5SummaryCount,
          fallbackSummaryCount,
          phobertCount,
          biEncoderCount,
          classificationFallbackCount,
          embeddingCount,
          embeddingCoverage: totalArticles > 0 ? Math.round((embeddingCount / totalArticles) * 1000) / 10 : 0,
        },
      },
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi kiểm tra models' });
  }
});

// POST /api/admin/nlp/models/:name/ping
router.post('/nlp/models/:name/ping', systemAdminAccess, async (req, res) => {
  try {
    const settings = await getSettings();
    const urlMap = {
      vit5: settings.integrations?.vit5Url || 'http://localhost:5000',
      'bi-encoder': settings.integrations?.biEncoderUrl || 'http://localhost:5001',
    };
    const url = urlMap[req.params.name];
    if (!url) return res.status(404).json({ error: 'Model không tồn tại' });

    const start = Date.now();
    await axios.get(`${url}/health`, { timeout: 5000 });
    res.json({ status: 'online', latencyMs: Date.now() - start });
  } catch {
    res.json({ status: 'offline', latencyMs: null });
  }
});

module.exports = router;
