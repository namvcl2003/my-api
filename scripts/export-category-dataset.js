// scripts/export-category-dataset.js

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Article = require('../models/Article');

const SOURCE_CATEGORY_MAP = {
  'Xã hội': 'Thời sự',
  'Thời sự': 'Thời sự',
  'Kinh doanh': 'Kinh tế',
  'Kinh tế': 'Kinh tế',
  'Bất động sản': 'Kinh tế',
  'Số hóa': 'Công nghệ',
  'Công nghệ': 'Công nghệ',
  'Khoa học': 'Công nghệ',
  'Startup': 'Công nghệ',
  'Thể thao': 'Thể thao',
  'Giải trí': 'Giải trí',
  'Sức khỏe': 'Sức khỏe',
  'Đời sống': 'Sức khỏe',
  'Giáo dục': 'Giáo dục',
  'Pháp luật': 'Pháp luật',
  'Du lịch': 'Du lịch',
  'Thế giới': 'Quốc tế',
  'Quốc tế': 'Quốc tế'
};

const parseArgs = () => {
  const args = process.argv.slice(2);
  const options = {
    output: 'data/category_dataset.jsonl',
    limitPerLabel: 2000,
    minTextLength: 80,
    maxContentChars: 1200
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--output') options.output = args[++i];
    else if (arg === '--limit-per-label') options.limitPerLabel = parseInt(args[++i], 10);
    else if (arg === '--min-text-length') options.minTextLength = parseInt(args[++i], 10);
    else if (arg === '--max-content-chars') options.maxContentChars = parseInt(args[++i], 10);
  }

  return options;
};

const cleanText = (text = '') => String(text).replace(/\s+/g, ' ').trim();

const buildText = (article, maxContentChars) => cleanText([
  article.title,
  article.raw_summary || article.summary,
  (article.raw_content || article.content || '').slice(0, maxContentChars)
].filter(Boolean).join('. '));

const shuffle = (items) => {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
};

const main = async () => {
  const options = parseArgs();
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is required');
  }

  await mongoose.connect(process.env.MONGODB_URI);

  const buckets = new Map();
  const labels = new Set(Object.values(SOURCE_CATEGORY_MAP));

  const cursor = Article.find({
    title: { $exists: true, $ne: '' },
    category: { $exists: true, $ne: '' },
    $or: [
      { crawl_status: { $in: ['success', 'partial'] } },
      { crawl_status: { $exists: false } }
    ]
  }).lean().cursor();

  for await (const article of cursor) {
    const rawLabel = article.original_category || article.category;
    const label = SOURCE_CATEGORY_MAP[rawLabel] || rawLabel;
    if (!labels.has(label)) continue;

    const text = buildText(article, options.maxContentChars);
    if (text.length < options.minTextLength) continue;

    if (!buckets.has(label)) buckets.set(label, []);
    buckets.get(label).push({
      text,
      label,
      article_id: article._id,
      source: article.source,
      url: article.url,
      original_category: rawLabel
    });
  }

  const rows = [];
  const stats = {};
  for (const [label, items] of buckets.entries()) {
    const selected = shuffle(items).slice(0, options.limitPerLabel);
    rows.push(...selected);
    stats[label] = selected.length;
  }

  shuffle(rows);
  fs.mkdirSync(path.dirname(options.output), { recursive: true });
  fs.writeFileSync(
    options.output,
    rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''),
    'utf8'
  );

  console.log(`Exported ${rows.length} rows to ${options.output}`);
  Object.entries(stats)
    .sort(([a], [b]) => a.localeCompare(b, 'vi'))
    .forEach(([label, count]) => console.log(`- ${label}: ${count}`));

  await mongoose.disconnect();
};

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exit(1);
});
