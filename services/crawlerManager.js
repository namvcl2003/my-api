const path = require('path');
const { spawn } = require('child_process');

const CrawlerRun = require('../models/CrawlerRun');
const CrawlerSource = require('../models/CrawlerSource');
const SystemSettings = require('../models/SystemSettings');
const Article = require('../models/Article');
const { detectBlacklistedKeywords } = require('../utils/moderationRules');

function normalizeQualityThreshold(value, fallback) {
  const numeric = Number(value ?? fallback);
  if (!Number.isFinite(numeric)) return fallback;
  return numeric <= 10 ? numeric * 10 : numeric;
}

class CrawlerManager {
  constructor() {
    this.pythonBin = process.env.PYTHON_BIN || '/Users/h/miniconda3/envs/ml_env/bin/python';
    this.rootDir = path.join(__dirname, '..');
    this.crawlerScript = path.join(this.rootDir, 'crawler/Crawformongo.py');
    this.nlpScript = path.join(this.rootDir, 'crawler/nlp_worker.py');
    this.eventClusteringScript = path.join(this.rootDir, 'crawler/event_clustering.py');
    this.currentCrawler = null;
    this.currentNlp = null;
    this.currentEventClustering = null;
    this.maxLogLines = 300;
  }

  isCrawlerRunning() {
    const process = this.currentCrawler?.process;
    return Boolean(process && process.exitCode === null && process.signalCode === null);
  }

  isNlpRunning() {
    const process = this.currentNlp?.process;
    return Boolean(process && process.exitCode === null && process.signalCode === null);
  }

  isEventClusteringRunning() {
    const process = this.currentEventClustering?.process;
    return Boolean(process && process.exitCode === null && process.signalCode === null);
  }

  async startCrawler(options = {}) {
    if (this.isCrawlerRunning()) {
      const run = await CrawlerRun.findById(this.currentCrawler.runId).lean();
      return { started: false, alreadyRunning: true, run };
    }

    const {
      mode = '2',
      triggerType = 'manual',
      runNlpAfterCrawl = process.env.RUN_NLP_AFTER_CRAWL !== 'false',
      // 0 = xử lý hết backlog đang chờ (crawler/nlp_worker.py mặc định --limit=0 là "process all").
      // Trước đây mặc định 100 khiến NLP luôn xử lý ít hơn hẳn số bài crawl về mỗi lần, tích tụ
      // backlog hàng nghìn bài theo thời gian vì lịch crawl (mỗi 30 phút) chạy dày hơn nhiều so
      // với tốc độ NLP dọn hết 100 bài/lần.
      nlpLimit = process.env.NLP_WORKER_LIMIT || '0',
      requestedBy = null,
      sourceId = null,
    } = options;

    let source = null;
    if (sourceId) {
      source = await CrawlerSource.findById(sourceId).lean();
      if (!source) throw new Error('Không tìm thấy nguồn crawl');
      if (!source.enabled) throw new Error('Nguồn crawl đang bị tắt');
      if (!source.sourceKey) throw new Error('Nguồn crawl thiếu sourceKey');
    }

    const run = await CrawlerRun.create({
      type: 'crawler',
      triggerType,
      status: 'running',
      mode: String(mode),
      runNlpAfterCrawl,
      requestedBy,
      sourceId: source?._id?.toString(),
      sourceKey: source?.sourceKey,
      sourceName: source?.name,
      startedAt: new Date(),
    });

    const pipelineEnv = await this.buildPipelineEnv(source);

    const child = spawn(this.pythonBin, [this.crawlerScript], {
      cwd: this.rootDir,
      env: { ...process.env, ...pipelineEnv },
    });

    this.currentCrawler = {
      process: child,
      runId: run._id,
      startedAt: Date.now(),
      sourceId: source?._id?.toString() || null,
    };
    await CrawlerRun.findByIdAndUpdate(run._id, { pid: child.pid });

    await CrawlerSource.updateMany(
      source ? { _id: source._id } : { enabled: true },
      { crawlerStatus: 'running', lastErrorMsg: '' }
    ).catch(() => {});

    this.attachLogging(child, run._id);
    child.stdin.write(`${mode}\n`);
    child.stdin.end();

    child.on('close', async (code, signal) => {
      const stopped = signal || this.currentCrawler?.stopping;
      const status = stopped ? 'stopped' : code === 0 ? 'success' : 'failed';
      await this.finishRun(run._id, status, code, signal);
      await this.finishSourceRun(source?._id, status, signal || (code === 0 ? '' : `Exit code ${code}`));
      this.currentCrawler = null;

      if (status === 'success' && runNlpAfterCrawl) {
        this.startNlpWorker({ triggerType, limit: nlpLimit }).catch((err) => {
          console.error('[CrawlerManager] Failed to start NLP worker:', err);
        });
      }
    });

    return { started: true, run: await CrawlerRun.findById(run._id).lean() };
  }

  async startNlpWorker(options = {}) {
    if (this.isNlpRunning()) {
      const run = await CrawlerRun.findById(this.currentNlp.runId).lean();
      return { started: false, alreadyRunning: true, run };
    }

    const {
      triggerType = 'manual',
      limit = process.env.NLP_WORKER_LIMIT || '0', // 0 = xử lý hết backlog đang chờ
      reprocess = false,
      requestedBy = null,
    } = options;

    const args = [this.nlpScript, '--limit', String(limit)];
    if (reprocess) args.push('--reprocess');

    const run = await CrawlerRun.create({
      type: 'nlp',
      triggerType,
      status: 'running',
      mode: reprocess ? 'reprocess' : 'pending',
      requestedBy,
      startedAt: new Date(),
    });

    const pipelineEnv = await this.buildPipelineEnv();

    const child = spawn(this.pythonBin, args, {
      cwd: this.rootDir,
      env: { ...process.env, ...pipelineEnv },
    });

    this.currentNlp = { process: child, runId: run._id, startedAt: Date.now() };
    await CrawlerRun.findByIdAndUpdate(run._id, { pid: child.pid });

    this.attachLogging(child, run._id);
    child.on('close', async (code, signal) => {
      const stopped = signal || this.currentNlp?.stopping;
      const status = stopped ? 'stopped' : code === 0 ? 'success' : 'failed';
      await this.finishRun(run._id, status, code, signal);
      this.currentNlp = null;

      if (status === 'success') {
        this.autoRejectBlacklistedArticles().catch((err) => {
          console.error('[CrawlerManager] Auto-reject blacklist pass failed:', err);
        });
        this.startEventClustering({ triggerType }).catch((err) => {
          console.error('[CrawlerManager] Event clustering pass failed:', err);
        });
      }
    });

    return { started: true, run: await CrawlerRun.findById(run._id).lean() };
  }

  // Gom cụm sự kiện chạy sau NLP (bài cần category/nlp_status đã xong để cluster có ý nghĩa).
  // Không chặn/ảnh hưởng luồng NLP chính — chạy nền, lỗi chỉ log chứ không làm hỏng pipeline.
  async startEventClustering(options = {}) {
    if (this.isEventClusteringRunning()) {
      const run = await CrawlerRun.findById(this.currentEventClustering.runId).lean();
      return { started: false, alreadyRunning: true, run };
    }

    const { triggerType = 'manual', requestedBy = null } = options;

    const run = await CrawlerRun.create({
      type: 'event_clustering',
      triggerType,
      status: 'running',
      requestedBy,
      startedAt: new Date(),
    });

    const child = spawn(this.pythonBin, [this.eventClusteringScript], {
      cwd: this.rootDir,
      env: { ...process.env },
    });

    this.currentEventClustering = { process: child, runId: run._id, startedAt: Date.now() };
    await CrawlerRun.findByIdAndUpdate(run._id, { pid: child.pid });

    this.attachLogging(child, run._id);
    child.on('close', async (code, signal) => {
      const stopped = signal || this.currentEventClustering?.stopping;
      const status = stopped ? 'stopped' : code === 0 ? 'success' : 'failed';
      await this.finishRun(run._id, status, code, signal);
      this.currentEventClustering = null;
    });

    return { started: true, run: await CrawlerRun.findById(run._id).lean() };
  }

  // Theo yêu cầu nghiệp vụ: TẤT CẢ bài crawl phải qua hàng đợi kiểm duyệt thủ công ở
  // /admin/moderation — không còn bước tự động duyệt sau NLP (trước đây hàm này auto-approve luôn
  // những bài đạt ngưỡng chất lượng + không nhạy cảm, khiến phần lớn bài crawl (~99%) không bao
  // giờ qua tay BTV). Chỉ còn giữ lại việc tự động TỪ CHỐI bài khớp blacklist admin tự cấu hình —
  // đây không phải "bỏ qua kiểm duyệt" mà là chặn nội dung cấm hẳn, tương tự bộ lọc spam.
  async autoRejectBlacklistedArticles() {
    const settings = await SystemSettings.findOne({ key: 'main' }).lean().catch(() => null);
    const blacklist = settings?.contentFilters?.blacklistKeywords || [];
    if (blacklist.length === 0) return { blacklisted: 0 };

    const allNewArticles = await Article.find({
      nlp_status: 'done',
      summary_status: 'done',
      moderation_status: { $nin: ['approved', 'rejected', 'unpublished', 'scheduled', 'draft', 'pending'] },
      moderated_at: { $exists: false },
      is_manual: { $ne: true },
    }).select('_id title summary ai_summary content').lean();

    if (allNewArticles.length === 0) return { blacklisted: 0 };

    const blacklistedIds = allNewArticles
      .filter((article) => detectBlacklistedKeywords(article, blacklist).length > 0)
      .map((article) => article._id);

    if (blacklistedIds.length > 0) {
      await Article.updateMany(
        { _id: { $in: blacklistedIds } },
        {
          $set: {
            moderation_status: 'rejected',
            moderated_at: new Date(),
            moderation_reason: 'Tự động từ chối: khớp từ khoá blacklist',
          },
        }
      );
      console.log(`[CrawlerManager] Auto-reject blacklist: ${blacklistedIds.length} bài bị từ chối tự động`);
    }

    return { blacklisted: blacklistedIds.length };
  }

  async stopCrawler() {
    if (!this.isCrawlerRunning()) return { stopped: false };
    this.currentCrawler.stopping = true;
    this.currentCrawler.process.kill('SIGTERM');
    return { stopped: true, runId: this.currentCrawler.runId };
  }

  async stopNlpWorker() {
    if (!this.isNlpRunning()) return { stopped: false };
    this.currentNlp.stopping = true;
    this.currentNlp.process.kill('SIGTERM');
    return { stopped: true, runId: this.currentNlp.runId };
  }

  async restartCrawler(options = {}) {
    if (this.isCrawlerRunning()) {
      await this.stopCrawler();
      await this.waitFor(() => !this.isCrawlerRunning(), 8000);
    }
    return this.startCrawler(options);
  }

  async waitFor(predicate, timeoutMs = 8000) {
    const startedAt = Date.now();
    while (!predicate()) {
      if (Date.now() - startedAt >= timeoutMs) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  async buildPipelineEnv(source = null) {
    const settings = await SystemSettings.findOne({ key: 'main' }).lean().catch(() => null);
    const thresholds = settings?.thresholds || {};
    const crawler = settings?.crawler || {};
    const successMin = normalizeQualityThreshold(thresholds.minQualityScore, 70);
    const partialMin = normalizeQualityThreshold(thresholds.moderationThreshold, 40);
    const env = {
      CRAWL_SUCCESS_MIN_SCORE: String(successMin),
      CRAWL_PARTIAL_MIN_SCORE: String(partialMin),
      DEDUP_SIMILARITY_THRESHOLD: String(thresholds.deduplicateSimilarity ?? 0.85),
      NLP_CONFIDENCE_THRESHOLD: String(thresholds.nlpConfidence ?? 0.75),
      NLP_WORKER_LIMIT: String(crawler.nlpLimit ?? process.env.NLP_WORKER_LIMIT ?? 0),
    };
    if (source) {
      env.CRAWLER_SOURCE_ID = source._id.toString();
      env.CRAWLER_SOURCE_KEY = source.sourceKey || '';
      env.CRAWLER_SOURCE_NAME = source.name || '';
      env.CRAWLER_SOURCE_URL = source.url || '';
      env.CRAWLER_SOURCE_CATEGORY = source.defaultCategory || '';
    }
    return env;
  }

  async getStatus() {
    const [lastCrawlerRun, lastNlpRun, recentRuns] = await Promise.all([
      CrawlerRun.findOne({ type: 'crawler' }).sort({ startedAt: -1 }).lean(),
      CrawlerRun.findOne({ type: 'nlp' }).sort({ startedAt: -1 }).lean(),
      CrawlerRun.find().sort({ startedAt: -1 }).limit(10).lean(),
    ]);

    const crawlerRun = this.currentCrawler?.runId
      ? await CrawlerRun.findById(this.currentCrawler.runId).lean()
      : null;
    const nlpRun = this.currentNlp?.runId
      ? await CrawlerRun.findById(this.currentNlp.runId).lean()
      : null;

    return {
      status: this.isCrawlerRunning() ? 'running' : 'idle',
      crawlerRunning: this.isCrawlerRunning(),
      nlpRunning: this.isNlpRunning(),
      currentCrawlerRun: crawlerRun,
      currentNlpRun: nlpRun,
      lastCrawlerRun,
      lastNlpRun,
      recentRuns,
      pythonBin: this.pythonBin,
      schedulerEnabled: process.env.CRAWLER_SCHEDULER_ENABLED === 'true',
      cron: process.env.CRAWLER_CRON || '0 */2 * * *',
    };
  }

  attachLogging(child, runId) {
    const handle = (stream) => async (chunk) => {
      const lines = chunk.toString().split(/\r?\n/).filter(Boolean);
      if (!lines.length) return;

      const updates = lines.map((line) => ({
        at: new Date(),
        stream,
        line: line.slice(0, 2000),
      }));
      const parsedStats = this.extractStatsFromLines(lines);
      const statsSet = Object.fromEntries(
        Object.entries(parsedStats).map(([key, value]) => [`stats.${key}`, value])
      );

      await CrawlerRun.findByIdAndUpdate(runId, {
        $push: { logsTail: { $each: updates, $slice: -this.maxLogLines } },
        ...(Object.keys(statsSet).length ? { $set: statsSet } : {}),
      }).catch(() => {});
    };

    child.stdout.on('data', handle('stdout'));
    child.stderr.on('data', handle('stderr'));
    child.on('error', async (error) => {
      await CrawlerRun.findByIdAndUpdate(runId, {
        status: 'failed',
        errorMessage: error.message,
        endedAt: new Date(),
      }).catch(() => {});
    });
  }

  extractStatsFromLines(lines) {
    const stats = {};
    for (const line of lines) {
      const pairs = [
        ['totalProcessed', /Total processed:\s*(\d+)/i],
        ['saved', /Successfully saved:\s*(\d+)/i],
        ['rejected', /Rejected:\s*(\d+)/i],
        ['summariesGenerated', /Summaries generated:\s*(\d+)/i],
        ['duplicates', /Duplicates found:\s*(\d+)/i],
        ['categoriesChanged', /Categories changed:\s*(\d+)/i],
      ];
      for (const [key, regex] of pairs) {
        const match = line.match(regex);
        if (match) stats[key] = Number(match[1]);
      }

      const nlpDoneMatch = line.match(/\[NLP\]\s+Done:\s*(\d+)\s+articles/i);
      if (nlpDoneMatch) stats.nlpProcessed = Number(nlpDoneMatch[1]);

      const nlpSummaryMatch = line.match(/ViT5 summaries:\s*(\d+)\s*\|\s*fallback:\s*(\d+)/i);
      if (nlpSummaryMatch) {
        stats.nlpVit5Summaries = Number(nlpSummaryMatch[1]);
        stats.nlpFallbackSummaries = Number(nlpSummaryMatch[2]);
      }

      const retryLineMatch = line.match(/Retry failed URLs:\s*attempted=(\d+),\s*saved=(\d+),\s*duplicates=(\d+),\s*still_failed=(\d+)/i);
      if (retryLineMatch) {
        stats.retryAttempted = Number(retryLineMatch[1]);
        stats.retrySaved = Number(retryLineMatch[2]);
        stats.retryDuplicates = Number(retryLineMatch[3]);
        stats.retryStillFailed = Number(retryLineMatch[4]);
      }

      const retryLabelMatches = [
        ['retryAttempted', /Attempted\s*:\s*(\d+)/i],
        ['retrySaved', /Saved\s*:\s*(\d+)/i],
        ['retryDuplicates', /Duplicates\s*:\s*(\d+)/i],
        ['retryStillFailed', /Still failed\s*:\s*(\d+)/i],
      ];
      for (const [key, regex] of retryLabelMatches) {
        const match = line.match(regex);
        if (match) stats[key] = Number(match[1]);
      }
    }
    return stats;
  }

  async finishRun(runId, status, exitCode, signal) {
    const run = await CrawlerRun.findById(runId);
    if (!run) return;
    const endedAt = new Date();
    run.status = status;
    run.exitCode = exitCode;
    run.endedAt = endedAt;
    run.durationMs = endedAt.getTime() - run.startedAt.getTime();
    if (signal) run.errorMessage = `Terminated by ${signal}`;
    await run.save();
  }

  async finishSourceRun(sourceId, status, errorMessage = '') {
    if (!sourceId) {
      const update = status === 'success'
        ? { crawlerStatus: 'idle', lastCrawlAt: new Date(), lastErrorMsg: '' }
        : { crawlerStatus: status === 'stopped' ? 'stopped' : 'error', lastErrorMsg: errorMessage || 'Crawler failed' };
      await CrawlerSource.updateMany({ enabled: true, crawlerStatus: 'running' }, update).catch(() => {});
      return;
    }

    const update = status === 'success'
      ? { crawlerStatus: 'idle', lastCrawlAt: new Date(), lastErrorMsg: '' }
      : {
          crawlerStatus: status === 'stopped' ? 'stopped' : 'error',
          lastErrorMsg: errorMessage || 'Crawler failed',
        };
    await CrawlerSource.findByIdAndUpdate(sourceId, update).catch(() => {});
  }
}

module.exports = new CrawlerManager();
