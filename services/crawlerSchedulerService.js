const cron = require('node-cron');

const SystemSettings = require('../models/SystemSettings');
const crawlerManager = require('./crawlerManager');

class CrawlerSchedulerService {
  constructor() {
    this.task = null;
    this.config = {
      enabled: process.env.CRAWLER_SCHEDULER_ENABLED === 'true',
      cron: process.env.CRAWLER_CRON || '0 */2 * * *',
      mode: process.env.CRAWLER_MODE || '2',
      runOnStart: process.env.CRAWLER_RUN_ON_START === 'true',
      runNlpAfterCrawl: process.env.RUN_NLP_AFTER_CRAWL !== 'false',
      // 0 = xử lý hết backlog mỗi lần chạy — dùng ?? vì 0 là giá trị hợp lệ có ý nghĩa, "||" sẽ
      // coi 0 là falsy và rơi xuống fallback sai, khiến limit không bao giờ về được 0.
      nlpLimit: Number(process.env.NLP_WORKER_LIMIT ?? 0),
    };
  }

  async loadFromSettings({ startIfEnabled = true } = {}) {
    const settings = await SystemSettings.findOne({ key: 'main' }).lean();
    const crawler = settings?.crawler || {};
    this.config = {
      enabled: crawler.schedulerEnabled ?? this.config.enabled,
      cron: crawler.cron || this.config.cron,
      mode: String(crawler.mode || this.config.mode),
      runOnStart: crawler.runOnStart ?? this.config.runOnStart,
      runNlpAfterCrawl: crawler.runNlpAfterCrawl ?? this.config.runNlpAfterCrawl,
      nlpLimit: crawler.nlpLimit ?? this.config.nlpLimit,
    };

    if (startIfEnabled) {
      if (this.config.enabled) {
        this.start();
      } else {
        this.stop();
      }
    }
    return this.getStatus();
  }

  getStatus() {
    return {
      ...this.config,
      running: Boolean(this.task),
      validCron: cron.validate(this.config.cron),
    };
  }

  async updateConfig(nextConfig = {}) {
    const config = {
      ...this.config,
      ...nextConfig,
      mode: String(nextConfig.mode ?? this.config.mode),
    };

    if (!cron.validate(config.cron)) {
      throw new Error(`Cron expression không hợp lệ: ${config.cron}`);
    }

    await SystemSettings.findOneAndUpdate(
      { key: 'main' },
      {
        $set: {
          'crawler.schedulerEnabled': config.enabled === true,
          'crawler.cron': config.cron,
          'crawler.mode': config.mode,
          'crawler.runOnStart': config.runOnStart === true,
          'crawler.runNlpAfterCrawl': config.runNlpAfterCrawl !== false,
          'crawler.nlpLimit': Number(config.nlpLimit ?? 0),
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    this.config = config;
    if (this.config.enabled) {
      this.start();
    } else {
      this.stop();
    }
    return this.getStatus();
  }

  start() {
    if (!cron.validate(this.config.cron)) {
      throw new Error(`Cron expression không hợp lệ: ${this.config.cron}`);
    }
    this.stop();
    this.task = cron.schedule(this.config.cron, () => this.runOnce('schedule'));
    console.log('📅 Crawler Scheduler active');
    console.log(`Schedule: ${this.config.cron}`);
    console.log(`Mode: ${this.config.mode}`);
    console.log(`NLP after crawl: ${this.config.runNlpAfterCrawl ? 'ON' : 'OFF'}`);
  }

  stop() {
    if (!this.task) return;
    this.task.stop();
    this.task = null;
  }

  runOnce(triggerType = 'schedule') {
    return crawlerManager.startCrawler({
      mode: this.config.mode,
      triggerType,
      runNlpAfterCrawl: this.config.runNlpAfterCrawl,
      nlpLimit: this.config.nlpLimit,
    }).then((result) => {
      if (result.alreadyRunning) {
        console.log('⚠️ Crawler đang chạy, bỏ qua lịch lần này');
      } else {
        console.log(`🕷️ Scheduled crawler started: ${result.run?._id}`);
      }
      return result;
    }).catch((err) => {
      console.error('❌ Scheduled crawler failed to start:', err);
      return { started: false, error: err.message };
    });
  }
}

module.exports = new CrawlerSchedulerService();
