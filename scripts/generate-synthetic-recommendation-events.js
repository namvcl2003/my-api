// scripts/generate-synthetic-recommendation-events.js
//
// Sinh dữ liệu RecommendationEvent TỔNG HỢP (synthetic) để bootstrap tập train cho model
// two-tower khi dữ liệu tương tác thật còn quá ít (hiện chỉ 4-6 user thật). Mỗi "persona" mô
// phỏng 1 kiểu độc giả với sở thích chuyên mục rõ ràng, tương tác với bài viết THẬT (lấy từ
// DB, có embedding + đã duyệt) theo phễu impression -> click -> read -> bookmark/reaction có
// tỉ lệ hợp lý, cộng thêm 1 ít bài "trái sở thích" chỉ có impression để tạo nhãn âm cho model.
//
// MỌI document sinh ra đều đánh dấu synthetic:true (models/RecommendationEvent.js) — không
// phải hành vi người dùng thật, có thể truy vấn/xoá riêng biệt bất cứ lúc nào:
//   db.recommendation_events.deleteMany({ synthetic: true })
//
// Lý do KHÔNG tạo User document giả: build-two-tower-dataset.js chỉ dùng userId làm khoá
// nhóm lịch sử + Article.embedding, không join gì tới collection users.

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Article = require('../models/Article');
const RecommendationEvent = require('../models/RecommendationEvent');

// Chỉ những category có đủ bài approved + có embedding (kiểm tra thực tế trước khi viết:
// Giải trí 407, Kinh tế 105, Giáo dục 77, Quốc tế 62, Thời sự 51, Sức khỏe 46, Khoa học 46,
// Pháp luật 45 — các category còn lại như Thể thao/Du lịch/Xe chỉ 1-6 bài, không đủ mô phỏng).
const USABLE_CATEGORIES = [
  'Giải trí', 'Kinh tế', 'Giáo dục', 'Quốc tế',
  'Thời sự', 'Sức khỏe', 'Khoa học', 'Pháp luật',
];

// 20 persona — mỗi persona 1 category chính (trọng số 0.7) + 1 category phụ (0.3) khác category
// chính, xoay vòng qua danh sách trên để phủ đều mọi cặp phổ biến.
function buildPersonas() {
  const personas = [];
  const n = USABLE_CATEGORIES.length;
  for (let i = 0; i < 20; i += 1) {
    const primary = USABLE_CATEGORIES[i % n];
    const secondary = USABLE_CATEGORIES[(i + 3) % n]; // lệch 3 vị trí để không trùng primary
    personas.push({
      id: `persona-${String(i + 1).padStart(2, '0')}`,
      label: `Độc giả quan tâm ${primary}${secondary !== primary ? ` + ${secondary}` : ''}`,
      categories: secondary !== primary
        ? [{ category: primary, weight: 0.7 }, { category: secondary, weight: 0.3 }]
        : [{ category: primary, weight: 1 }],
    });
  }
  return personas;
}

const parseArgs = () => {
  const args = process.argv.slice(2);
  const options = {
    personas: 20,
    positivePerPersona: 15,
    negativePerPersona: 10,
    dryRun: false,
    manifestOutput: 'data/synthetic_personas_manifest.json',
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--personas') options.personas = parseInt(args[++i], 10);
    else if (arg === '--positive-per-persona') options.positivePerPersona = parseInt(args[++i], 10);
    else if (arg === '--negative-per-persona') options.negativePerPersona = parseInt(args[++i], 10);
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--manifest-output') options.manifestOutput = args[++i];
  }
  return options;
};

const rand = (min, max) => Math.random() * (max - min) + min;
const randInt = (min, max) => Math.floor(rand(min, max + 1));
const chance = (p) => Math.random() < p;
const pickN = (arr, n) => {
  const shuffled = [...arr].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, Math.min(n, shuffled.length));
};

// occurredAt rải ngẫu nhiên trong 45 ngày gần nhất — tránh dồn 1 thời điểm, giữ đặc trưng
// recency đa dạng khi build-two-tower-dataset.js tính article_age_hours/recency_hours.
const randomOccurredAt = () => new Date(Date.now() - rand(0, 45) * 24 * 60 * 60 * 1000);

const SYNTHETIC_MODEL_TAG = 'synthetic_bootstrap_v1';

function buildPositiveEvents(userId, articleId, baseTime) {
  const events = [{
    userId, articleId, eventType: 'impression', source: 'feed',
    recommendationModel: SYNTHETIC_MODEL_TAG, synthetic: true, occurredAt: baseTime,
  }];
  if (!chance(0.7)) return events;

  const clickTime = new Date(baseTime.getTime() + randInt(1, 30) * 1000);
  events.push({
    userId, articleId, eventType: 'click', source: 'feed',
    recommendationModel: SYNTHETIC_MODEL_TAG, synthetic: true, occurredAt: clickTime,
  });

  if (chance(0.6)) {
    const readTime = new Date(clickTime.getTime() + randInt(2, 15) * 1000);
    const completed = chance(0.6);
    events.push({
      userId, articleId, eventType: 'read', source: 'article_detail',
      recommendationModel: SYNTHETIC_MODEL_TAG, synthetic: true, occurredAt: readTime,
      engagement: {
        dwellTimeSeconds: randInt(30, 180),
        scrollDepth: completed ? randInt(85, 100) : randInt(40, 84),
        completedReading: completed,
      },
    });

    if (chance(0.1)) {
      events.push({
        userId, articleId, eventType: 'bookmark', source: 'article_detail',
        recommendationModel: SYNTHETIC_MODEL_TAG, synthetic: true,
        occurredAt: new Date(readTime.getTime() + randInt(1, 60) * 1000),
      });
    }
    if (chance(0.15)) {
      events.push({
        userId, articleId, eventType: 'reaction', source: 'article_detail',
        recommendationModel: SYNTHETIC_MODEL_TAG, synthetic: true,
        occurredAt: new Date(readTime.getTime() + randInt(1, 60) * 1000),
        engagement: { reactionType: pickN(['like', 'love', 'wow'], 1)[0] },
      });
    }
  }
  return events;
}

function buildNegativeEvents(userId, articleId, baseTime) {
  const events = [{
    userId, articleId, eventType: 'impression', source: 'feed',
    recommendationModel: SYNTHETIC_MODEL_TAG, synthetic: true, occurredAt: baseTime,
  }];
  // Nhiễu tự nhiên: thỉnh thoảng vẫn click bài ngoài sở thích chính, không tuyệt đối sạch.
  if (chance(0.05)) {
    events.push({
      userId, articleId, eventType: 'click', source: 'feed',
      recommendationModel: SYNTHETIC_MODEL_TAG, synthetic: true,
      occurredAt: new Date(baseTime.getTime() + randInt(1, 30) * 1000),
    });
  }
  return events;
}

async function pickArticlesForCategories(categoryWeights, count) {
  const perCategory = Math.max(1, Math.ceil(count / categoryWeights.length));
  const picked = [];
  for (const { category } of categoryWeights) {
    const articles = await Article.find({
      category,
      embedding: { $exists: true, $ne: [] },
      moderation_status: 'approved',
    }).select('_id category').limit(perCategory * 3).lean();
    picked.push(...pickN(articles, perCategory));
  }
  return pickN(picked, count);
}

async function pickNegativeArticles(excludeCategories, count) {
  const articles = await Article.find({
    category: { $nin: excludeCategories, $in: USABLE_CATEGORIES },
    embedding: { $exists: true, $ne: [] },
    moderation_status: 'approved',
  }).select('_id category').limit(count * 3).lean();
  return pickN(articles, count);
}

async function main() {
  const options = parseArgs();
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');

  await mongoose.connect(process.env.MONGODB_URI);

  const personas = buildPersonas().slice(0, options.personas);
  const manifest = [];
  const allEvents = [];

  for (const persona of personas) {
    const userId = new mongoose.Types.ObjectId();
    const positiveArticles = await pickArticlesForCategories(
      persona.categories, options.positivePerPersona
    );
    const negativeArticles = await pickNegativeArticles(
      persona.categories.map((c) => c.category), options.negativePerPersona
    );

    for (const article of positiveArticles) {
      allEvents.push(...buildPositiveEvents(userId, article._id, randomOccurredAt()));
    }
    for (const article of negativeArticles) {
      allEvents.push(...buildNegativeEvents(userId, article._id, randomOccurredAt()));
    }

    manifest.push({
      personaId: persona.id,
      label: persona.label,
      userId: userId.toString(),
      categories: persona.categories,
      positiveArticleCount: positiveArticles.length,
      negativeArticleCount: negativeArticles.length,
    });
  }

  const eventCounts = allEvents.reduce((acc, e) => {
    acc[e.eventType] = (acc[e.eventType] || 0) + 1;
    return acc;
  }, {});

  console.log(`Sinh dữ liệu tổng hợp cho ${personas.length} persona${options.dryRun ? ' (dry-run)' : ''}`);
  console.log(`- tổng số document: ${allEvents.length}`);
  console.log(`- theo loại: ${JSON.stringify(eventCounts)}`);

  if (!options.dryRun) {
    if (allEvents.length > 0) {
      await RecommendationEvent.insertMany(allEvents, { ordered: false });
    }
    const manifestPath = path.join(__dirname, '..', options.manifestOutput);
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    console.log(`- đã ghi ${allEvents.length} document vào recommendation_events (synthetic:true)`);
    console.log(`- manifest: ${manifestPath}`);
  } else {
    console.log('- dry-run: KHÔNG ghi vào DB, KHÔNG ghi manifest');
    console.log(JSON.stringify(manifest, null, 2));
  }

  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exit(1);
});
