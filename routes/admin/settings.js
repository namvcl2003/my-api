// routes/admin/settings.js — Cài đặt hệ thống (GET/PUT /settings) + Cảnh báo hệ thống
// (/system-alerts/*). Gộp 2 domain vào 1 file vì cùng thao tác trên SystemSettings.main và
// share applySettingsPatch() — xem routes/admin/_lib/settings.js để biết vì sao PUT /settings
// (mega dot-path) và PUT /system-alerts/config (chỉ alertsConfig.*) KHÔNG được gộp thành 1
// endpoint dù cùng ghi 1 document, chỉ chuẩn hoá phần audit-log action.
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const AuditLog = require('../../models/AuditLog');
const CrawlerSource = require('../../models/CrawlerSource');
const SystemAlertAck = require('../../models/SystemAlertAck');
const crawlerScheduler = require('../../services/crawlerSchedulerService');
const notificationDigestScheduler = require('../../services/notificationDigestSchedulerService');
const { refreshSensitiveKeywordsCache } = require('../../utils/moderationRules');
const { refreshSearchSettingsCache, VALID_MODELS: VALID_SEARCH_MODELS } = require('../../utils/searchSettings');
const { staffAccess, systemAdminAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const { clampNumber } = require('./_lib/format');
const { getSettings, applySettingsPatch } = require('./_lib/settings');

function crawlIntervalToCron(minutes) {
  const value = Math.max(1, Math.min(1440, Number(minutes) || 120));
  if (value < 60) return `*/${value} * * * *`;
  if (value === 60) return '0 * * * *';
  if (value % 60 === 0 && value <= 1380) return `0 */${value / 60} * * *`;
  return `*/${Math.min(value, 59)} * * * *`;
}

// ── System Alerts ─────────────────────────────────────────────────────────────
// GET /api/admin/system-alerts/config
router.get('/system-alerts/config', staffAccess, async (req, res) => {
  try {
    const s = await getSettings();
    res.json(s.alertsConfig || {});
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy cấu hình cảnh báo' });
  }
});

// PUT /api/admin/system-alerts/config
router.put('/system-alerts/config', systemAdminAccess, async (req, res) => {
  try {
    const update = {};
    for (const [k, v] of Object.entries(req.body)) {
      update[`alertsConfig.${k}`] = v;
    }
    await applySettingsPatch(req, update, 'alerts.update', req.body);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lưu cấu hình cảnh báo' });
  }
});

// GET /api/admin/system-alerts/history
router.get('/system-alerts/history', staffAccess, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 50));
    const skip = (page - 1) * limit;
    const pad = n => String(n).padStart(2, '0');
    const fmtTime = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

    const actionLabels = {
      'crawler.trigger':         { label: 'Crawler được kích hoạt thủ công', severity: 'info' },
      'crawler.stop':            { label: 'Crawler bị dừng thủ công', severity: 'warning' },
      'crawler.restart':         { label: 'Crawler được khởi động lại', severity: 'info' },
      'crawler.schedule.update': { label: 'Lịch crawl được cập nhật', severity: 'info' },
    };

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [auditAlerts, historicalTotal, resolvedTodayCount, failedCount, errorSourceCount, acks] = await Promise.all([
      AuditLog.find({ action: { $in: Object.keys(actionLabels) } })
        .sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      AuditLog.countDocuments({ action: { $in: Object.keys(actionLabels) } }),
      AuditLog.countDocuments({ action: { $in: Object.keys(actionLabels) }, createdAt: { $gte: startOfToday } }),
      Article.countDocuments({ nlp_status: 'failed' }),
      CrawlerSource.countDocuments({ crawlerStatus: 'error' }),
      SystemAlertAck.find({ alertKey: { $in: ['syn_nlp', 'syn_src'] } }).lean(),
    ]);
    // Khớp theo alertKey + message hiện tại — nếu số liệu đổi (vd. lỗi tăng thêm) thì
    // message khác đi, ack cũ hết hiệu lực và cảnh báo tự hiện lại như sự cố mới.
    const ackedMessages = new Set(acks.map((a) => `${a.alertKey}::${a.message}`));

    // Cảnh báo tổng hợp (syn_nlp/syn_src) phản ánh trạng thái HIỆN TẠI của hệ thống, không phải
    // dữ liệu lịch sử nằm trong AuditLog nên không thuộc phần được phân trang — chỉ hiện ở trang 1
    // để không bị lặp lại (hoặc biến mất) một cách vô nghĩa khi người dùng chuyển trang.
    const synthetic = [];
    if (page === 1) {
      if (failedCount > 10) {
        const message = `Hàng đợi NLP có ${failedCount} task lỗi`;
        synthetic.push({
          _id: 'syn_nlp', severity: 'warning',
          resolved: ackedMessages.has(`syn_nlp::${message}`),
          message,
          triggeredAt: fmtTime(new Date()),
        });
      }
      if (errorSourceCount > 0) {
        const message = `${errorSourceCount} nguồn crawl đang ở trạng thái lỗi`;
        synthetic.push({
          _id: 'syn_src', severity: 'critical',
          resolved: ackedMessages.has(`syn_src::${message}`),
          message,
          triggeredAt: fmtTime(new Date()),
        });
      }
    }

    const formatted = auditAlerts.map(a => {
      const meta = actionLabels[a.action] || { label: a.action, severity: 'info' };
      const detail = a.details?.name ? ` — ${a.details.name}` : '';
      return {
        _id: a._id.toString(),
        severity: meta.severity,
        message: `${meta.label}${detail}`,
        triggeredAt: fmtTime(new Date(a.createdAt)),
        resolved: true,
      };
    });

    res.json({
      alerts: [...synthetic, ...formatted],
      total: historicalTotal,
      page,
      hasMore: skip + auditAlerts.length < historicalTotal,
      resolvedTodayCount,
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy lịch sử cảnh báo' });
  }
});

// POST /api/admin/system-alerts/:key/acknowledge — xác nhận đã xử lý 1 cảnh báo tổng hợp
router.post('/system-alerts/:key/acknowledge', staffAccess, async (req, res) => {
  try {
    const { key } = req.params;
    if (!['syn_nlp', 'syn_src'].includes(key)) {
      return res.status(400).json({ error: 'Loại cảnh báo không hợp lệ' });
    }
    const message = String(req.body.message || '').trim();
    if (!message) return res.status(400).json({ error: 'Thiếu nội dung cảnh báo cần xác nhận' });

    await SystemAlertAck.findOneAndUpdate(
      { alertKey: key, message },
      { alertKey: key, message, acknowledgedAt: new Date(), acknowledgedBy: req.user?._id },
      { upsert: true }
    );
    await log(req, 'alert.acknowledge', 'SystemAlertAck', key, { message });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi xác nhận cảnh báo', message: err.message });
  }
});

// ── System Settings ───────────────────────────────────────────────────────────
// GET /api/admin/settings
router.get('/settings', systemAdminAccess, async (req, res) => {
  try {
    const s = await getSettings();
    res.json({
      thresholds: s.thresholds,
      integrations: s.integrations,
      crawler: s.crawler,
      contentFilters: s.contentFilters || { blacklistKeywords: [], sensitiveKeywords: [] },
      royalty: s.royalty || { ratePerArticle: 50000, ratePerThousandViews: 5000 },
      recommender: s.recommender,
      search: s.search || { semanticEmbeddingModel: 'bkai' },
      notificationDigest: {
        ...(s.notificationDigest?.toObject?.() || s.notificationDigest || {}),
        scheduler: notificationDigestScheduler.getStatus(),
      },
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy cài đặt' });
  }
});

// PUT /api/admin/settings
router.put('/settings', systemAdminAccess, async (req, res) => {
  try {
    const { thresholds, integrations, crawler, contentFilters, royalty, recommender, notificationDigest, search } = req.body;
    const update = {};
    if (thresholds) {
      for (const [k, v] of Object.entries(thresholds)) update[`thresholds.${k}`] = v;
      if (thresholds.crawlIntervalMinutes !== undefined) {
        update['crawler.cron'] = crawlIntervalToCron(thresholds.crawlIntervalMinutes);
      }
    }
    if (integrations) {
      // Chỉ nhận đúng 2 field còn tồn tại trên model (xem models/SystemSettings.js) — tránh ghi
      // lại các field đã bỏ (mongoUri/redisUrl) nếu client cũ nào đó vẫn còn gửi lên.
      for (const key of ['vit5Url', 'biEncoderUrl']) {
        if (integrations[key] !== undefined) update[`integrations.${key}`] = integrations[key];
      }
    }
    if (crawler) {
      for (const [k, v] of Object.entries(crawler)) update[`crawler.${k}`] = v;
    }
    if (contentFilters) {
      if (Array.isArray(contentFilters.blacklistKeywords)) {
        update['contentFilters.blacklistKeywords'] = contentFilters.blacklistKeywords
          .map((kw) => String(kw || '').trim())
          .filter((kw) => kw.length > 0)
          .slice(0, 200);
      }
      if (Array.isArray(contentFilters.sensitiveKeywords)) {
        update['contentFilters.sensitiveKeywords'] = contentFilters.sensitiveKeywords
          .map((kw) => String(kw || '').trim())
          .filter((kw) => kw.length > 0)
          .slice(0, 200);
      }
    }
    if (royalty) {
      if (royalty.ratePerArticle !== undefined) {
        update['royalty.ratePerArticle'] = Math.max(0, Number(royalty.ratePerArticle) || 0);
      }
      if (royalty.ratePerThousandViews !== undefined) {
        update['royalty.ratePerThousandViews'] =
          Math.max(0, Number(royalty.ratePerThousandViews) || 0);
      }
    }
    if (recommender) {
      const allowedStrategies = new Set(['latest', 'trending', 'rule_based', 'two_tower', 'hybrid']);
      if (recommender.strategy !== undefined) {
        if (!allowedStrategies.has(recommender.strategy)) {
          return res.status(400).json({ error: 'Chiến lược gợi ý không hợp lệ' });
        }
        update['recommender.strategy'] = recommender.strategy;
      }
      if (recommender.allowClientOverride !== undefined) {
        update['recommender.allowClientOverride'] = !!recommender.allowClientOverride;
      }
    }
    if (notificationDigest) {
      const cronExpr = String(notificationDigest.cron || '0 */1 * * *').trim();
      update['notificationDigest.enabled'] = notificationDigest.enabled === true;
      update['notificationDigest.cron'] = cronExpr;
      update['notificationDigest.runOnStart'] = notificationDigest.runOnStart === true;
      update['notificationDigest.lookbackHours'] = clampNumber(notificationDigest.lookbackHours, 6, 1, 48);
      update['notificationDigest.maxArticles'] = clampNumber(notificationDigest.maxArticles, 3, 1, 5);
      update['notificationDigest.minScore'] = clampNumber(notificationDigest.minScore, 45, 0, 100);
      update['notificationDigest.cooldownMinutes'] = clampNumber(notificationDigest.cooldownMinutes, 60, 15, 1440);
    }
    if (search) {
      if (search.semanticEmbeddingModel !== undefined) {
        if (!VALID_SEARCH_MODELS.includes(search.semanticEmbeddingModel)) {
          return res.status(400).json({ error: 'Model tìm kiếm ngữ nghĩa không hợp lệ' });
        }
        update['search.semanticEmbeddingModel'] = search.semanticEmbeddingModel;
      }
    }
    await applySettingsPatch(req, update, 'settings.update', { keys: Object.keys(update) });
    if (crawler || thresholds?.crawlIntervalMinutes !== undefined) {
      await crawlerScheduler.loadFromSettings({ startIfEnabled: true });
    }
    if (notificationDigest) {
      await notificationDigestScheduler.loadFromSettings({ startIfEnabled: true });
    }
    if (contentFilters?.sensitiveKeywords) {
      await refreshSensitiveKeywordsCache();
    }
    if (search?.semanticEmbeddingModel !== undefined) {
      await refreshSearchSettingsCache();
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lưu cài đặt' });
  }
});

module.exports = router;
