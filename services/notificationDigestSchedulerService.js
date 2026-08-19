const cron = require('node-cron');

const SystemSettings = require('../models/SystemSettings');
const notificationDigestService = require('./notificationDigestService');

class NotificationDigestSchedulerService {
  constructor() {
    this.task = null;
    this.running = false;
    this.lastRun = null;
    this.lastResult = null;
    this.config = {
      enabled: process.env.NOTIFICATION_DIGEST_ENABLED === 'true',
      cron: process.env.NOTIFICATION_DIGEST_CRON || '0 */1 * * *',
      runOnStart: process.env.NOTIFICATION_DIGEST_RUN_ON_START === 'true',
      lookbackHours: Number(process.env.NOTIFICATION_DIGEST_LOOKBACK_HOURS || 6),
      maxArticles: Number(process.env.NOTIFICATION_DIGEST_MAX_ARTICLES || 3),
      minScore: Number(process.env.NOTIFICATION_DIGEST_MIN_SCORE || 45),
      cooldownMinutes: Number(process.env.NOTIFICATION_DIGEST_COOLDOWN_MINUTES || 60),
    };
  }

  async loadFromSettings({ startIfEnabled = true } = {}) {
    const settings = await SystemSettings.findOne({ key: 'main' }).lean();
    const digest = settings?.notificationDigest || {};
    this.config = {
      enabled: digest.enabled ?? this.config.enabled,
      cron: digest.cron || this.config.cron,
      runOnStart: digest.runOnStart ?? this.config.runOnStart,
      lookbackHours: Number(digest.lookbackHours || this.config.lookbackHours),
      maxArticles: Number(digest.maxArticles || this.config.maxArticles),
      minScore: Number(digest.minScore || this.config.minScore),
      cooldownMinutes: Number(digest.cooldownMinutes || this.config.cooldownMinutes),
    };

    if (startIfEnabled) {
      if (this.config.enabled) this.start();
      else this.stop();
    }
    return this.getStatus();
  }

  getStatus() {
    return {
      ...this.config,
      running: Boolean(this.task),
      inProgress: this.running,
      validCron: cron.validate(this.config.cron),
      lastRun: this.lastRun,
      lastResult: this.lastResult,
    };
  }

  async updateConfig(nextConfig = {}) {
    const config = {
      ...this.config,
      ...nextConfig,
      lookbackHours: Number(nextConfig.lookbackHours ?? this.config.lookbackHours),
      maxArticles: Number(nextConfig.maxArticles ?? this.config.maxArticles),
      minScore: Number(nextConfig.minScore ?? this.config.minScore),
      cooldownMinutes: Number(nextConfig.cooldownMinutes ?? this.config.cooldownMinutes),
    };
    if (!cron.validate(config.cron)) {
      throw new Error(`Cron expression không hợp lệ: ${config.cron}`);
    }

    await SystemSettings.findOneAndUpdate(
      { key: 'main' },
      {
        $set: {
          'notificationDigest.enabled': config.enabled === true,
          'notificationDigest.cron': config.cron,
          'notificationDigest.runOnStart': config.runOnStart === true,
          'notificationDigest.lookbackHours': config.lookbackHours,
          'notificationDigest.maxArticles': config.maxArticles,
          'notificationDigest.minScore': config.minScore,
          'notificationDigest.cooldownMinutes': config.cooldownMinutes,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    this.config = config;
    if (this.config.enabled) this.start();
    else this.stop();
    return this.getStatus();
  }

  start() {
    if (!cron.validate(this.config.cron)) {
      throw new Error(`Cron expression không hợp lệ: ${this.config.cron}`);
    }
    this.stop();
    this.task = cron.schedule(this.config.cron, () => this.runOnce('schedule'));
    console.log('🔔 Notification Digest Scheduler active');
    console.log(`Schedule: ${this.config.cron}`);
  }

  stop() {
    if (!this.task) return;
    this.task.stop();
    this.task = null;
  }

  async runOnce(triggerType = 'schedule', overrides = {}) {
    if (this.running) {
      return { started: false, alreadyRunning: true };
    }
    this.running = true;
    try {
      const result = await notificationDigestService.runNotificationDigest({
        ...this.config,
        ...overrides,
        dryRun: overrides.dryRun === true,
      });
      this.lastRun = new Date();
      this.lastResult = {
        triggerType,
        sent: result.sent,
        reason: result.reason,
        candidateCount: result.candidateCount,
        targetUserCount: result.targetUserCount,
        notificationId: result.notificationId,
      };
      console.log(`🔔 Notification digest ${result.sent ? 'sent' : 'skipped'} (${result.reason || result.notificationId || 'ok'})`);
      return result;
    } catch (err) {
      this.lastRun = new Date();
      this.lastResult = { triggerType, error: err.message };
      console.error('❌ Notification digest failed:', err);
      return { sent: false, error: err.message };
    } finally {
      this.running = false;
    }
  }
}

module.exports = new NotificationDigestSchedulerService();
