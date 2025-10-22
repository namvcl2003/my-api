// scripts/crawler-scheduler.js
require('dotenv').config();
const cron = require('node-cron');
const { spawn } = require('child_process');
const path = require('path');

class CrawlerScheduler {
  constructor() {
    this.pythonScript = path.join(__dirname, '../crawler/Crawformongo.py');
    this.isRunning = false;
  }

  runCrawler() {
    if (this.isRunning) {
      console.log('⚠️ Crawler đang chạy, bỏ qua lần này');
      return;
    }

    console.log(`\n🕷️ [${new Date().toLocaleString()}] Bắt đầu crawl...`);
    this.isRunning = true;

    const python = spawn('python3', [this.pythonScript]);

    python.stdout.on('data', (data) => {
      console.log(data.toString());
    });

    python.stderr.on('data', (data) => {
      console.error(data.toString());
    });

    python.on('close', (code) => {
      this.isRunning = false;
      if (code === 0) {
        console.log(`✅ [${new Date().toLocaleString()}] Crawl hoàn thành!`);
      } else {
        console.error(`❌ [${new Date().toLocaleString()}] Crawl thất bại với code ${code}`);
      }
    });

    // Gửi mode cho Python script
    python.stdin.write('2\n'); // mode 2 = medium
    python.stdin.end();
  }

  start() {
    console.log('📅 Crawler Scheduler started');
    console.log('Schedule: Chạy mỗi 2 giờ');
    
    // Chạy ngay khi start (optional)
    // this.runCrawler();

    // Cron format: phút giờ ngày tháng thứ
    // '0 */2 * * *' = mỗi 2 giờ
    // '0 0 * * *' = mỗi ngày lúc 0h
    // '0 8,20 * * *' = 8h sáng và 8h tối mỗi ngày
    
    cron.schedule('0 */2 * * *', () => {
      this.runCrawler();
    });

    console.log('Press Ctrl+C to stop');
  }
}

// Chạy scheduler
const scheduler = new CrawlerScheduler();
scheduler.start();

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n🔄 Đang dừng scheduler...');
  process.exit(0);
});