require('dotenv').config();

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const CrawlerSourceTestRun = require('../models/CrawlerSourceTestRun');
const { runCrawlerSourceTests } = require('../services/crawlerSourceTestService');

function parseArgs() {
  const options = {
    sampleSize: 3,
    output: 'data/crawler-source-test-latest.json',
    markdown: 'data/crawler-source-test-latest.md',
    save: true,
    includeDisabled: false,
    name: 'crawler-source-test-cli',
  };
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--sample-size') options.sampleSize = parseInt(args[++i], 10) || options.sampleSize;
    else if (arg === '--output') options.output = args[++i];
    else if (arg === '--markdown') options.markdown = args[++i];
    else if (arg === '--include-disabled') options.includeDisabled = true;
    else if (arg === '--no-save') options.save = false;
    else if (arg === '--name') options.name = args[++i];
  }
  return options;
}

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function toMarkdown(run) {
  const lines = [
    '# Crawler Source Test',
    '',
    `Generated at: ${new Date().toISOString()}`,
    '',
    `Sample size: ${run.sampleSize}`,
    '',
    '| Source | RSS | URLs | Scrape | Title | Content | Image | Queue error rate | Status |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  ];

  run.sources.forEach(source => {
    lines.push([
      source.name || source.sourceKey,
      source.rssAlive ? `OK ${source.rssStatusCode}` : `FAIL ${source.rssStatusCode || ''}`,
      source.urlCount || 0,
      `${source.scrapeSuccess || 0}/${source.sampleSize || 0}`,
      `${source.titleSuccess || 0}/${source.sampleSize || 0}`,
      `${source.contentSuccess || 0}/${source.sampleSize || 0}`,
      `${source.imageSuccess || 0}/${source.sampleSize || 0}`,
      `${Number(source.errorRate || 0).toFixed(1)}%`,
      source.status,
    ].join(' | ').replace(/^/, '| ').replace(/$/, ' |'));
  });

  lines.push('');
  lines.push('## Notes');
  lines.push('');
  lines.push('- RSS OK: nguồn trả HTTP 2xx/3xx trong thời gian timeout.');
  lines.push('- URLs: số URL bài viết lấy được từ RSS/home.');
  lines.push('- Scrape/Title/Content/Image: số URL mẫu đạt từng tiêu chí.');
  lines.push('- Queue error rate: tỉ lệ failed/partial trong collection `crawl_queue` theo nguồn.');

  return lines.join('\n');
}

async function main() {
  const options = parseArgs();
  if (!process.env.MONGODB_URI) {
    throw new Error('Missing MONGODB_URI in environment');
  }

  await mongoose.connect(process.env.MONGODB_URI);
  try {
    const result = await runCrawlerSourceTests({
      sampleSize: options.sampleSize,
      includeDisabled: options.includeDisabled,
    });

    let saved = null;
    if (options.save) {
      saved = await CrawlerSourceTestRun.create({
        name: options.name,
        ...result,
      });
    }

    const payload = {
      ...result,
      savedId: saved?._id || null,
      generatedAt: new Date().toISOString(),
    };

    ensureDir(options.output);
    fs.writeFileSync(options.output, JSON.stringify(payload, null, 2), 'utf8');

    if (options.markdown) {
      ensureDir(options.markdown);
      fs.writeFileSync(options.markdown, toMarkdown(payload), 'utf8');
    }

    console.log(`Crawler source test completed: ${result.sourceCount} sources, sampleSize=${result.sampleSize}, status=${result.status}`);
    console.log(`JSON written to ${options.output}`);
    if (options.markdown) console.log(`Markdown written to ${options.markdown}`);
    if (saved) console.log(`Saved test run id: ${saved._id}`);
  } finally {
    await mongoose.connection.close();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('Crawler source test failed:', error);
    process.exitCode = 1;
  });
}
