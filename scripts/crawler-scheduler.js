require('dotenv').config();
const mongoose = require('mongoose');
const crawlerScheduler = require('../services/crawlerSchedulerService');
const crawlerManager = require('../services/crawlerManager');

async function main() {
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is required for crawler scheduler');
  }

  await mongoose.connect(process.env.MONGODB_URI, {
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
  });
  console.log('✅ Scheduler connected to MongoDB');

  await crawlerScheduler.loadFromSettings({ startIfEnabled: true });
  const status = crawlerScheduler.getStatus();
  if (!status.enabled) {
    console.log('⚠️ Crawler scheduler is disabled in SystemSettings');
  }

  process.on('SIGINT', async () => {
    console.log('\n🔄 Đang dừng scheduler...');
    crawlerScheduler.stop();
    await crawlerManager.stopCrawler();
    await mongoose.disconnect();
    process.exit(0);
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
