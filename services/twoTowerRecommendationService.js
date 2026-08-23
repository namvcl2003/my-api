// services/twoTowerRecommendationService.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const { spawn } = require('child_process');
const Article = require('../models/Article');
const ReadingHistory = require('../models/ReadingHistory');
const RecommendationEvent = require('../models/RecommendationEvent');
const UserPreference = require('../models/UserPreference');
const RecommendationService = require('./recommendationService');

const POSITIVE_EVENT_TYPES = ['click', 'read', 'bookmark', 'reaction'];

// ─────────────────────────────────────────────────────────────────────────
// Worker bền vững — nạp model PyTorch 1 lần lúc server khởi động, sau đó chỉ nhận request qua
// stdin/stdout, thay vì trước đây mỗi lượt gợi ý cá nhân hoá đều spawn 1 tiến trình Python MỚI
// rồi torch.load() lại từ đầu (đo thực tế 20-70s/lượt). Cùng kiến trúc và giao thức JSONL với
// services/semanticEncoderService.js (ml/semantic_encoder_worker.py) — chỉ khác worker này xử lý
// theo LÔ (nhiều bài/1 request) vì Two-Tower luôn được gọi để chấm điểm cả trăm ứng viên cùng lúc.
// Có dự phòng: nếu worker lỗi/crash, tự rơi về cách cũ (spawn rời rạc từng lượt) để không làm gãy
// tính năng, chỉ chậm lại như trước khi có worker.
const PYTHON_BIN = process.env.TWO_TOWER_PYTHON_BIN || process.env.PYTHON_BIN || 'python3';
const WORKER_SCRIPT = path.join(__dirname, '..', 'ml', 'infer_two_tower_worker.py');
const USE_WORKER = process.env.TWO_TOWER_WORKER !== 'false';
const WORKER_REQUEST_TIMEOUT_MS = Number(process.env.TWO_TOWER_WORKER_REQUEST_TIMEOUT_MS || 15000);
const WORKER_STARTUP_TIMEOUT_MS = Number(process.env.TWO_TOWER_WORKER_STARTUP_TIMEOUT_MS || 60000);

let worker = null;
let workerBuffer = '';
let workerReady = false;
let workerGeneration = 0;
let workerRequestSeq = 0;
const workerRequests = new Map();

function rejectWorkerRequests(error) {
  for (const [, request] of workerRequests.entries()) {
    clearTimeout(request.timeout);
    request.reject(error);
  }
  workerRequests.clear();
}

function stopWorker() {
  if (!worker) return;
  const processToStop = worker;
  worker = null;
  workerReady = false;
  workerBuffer = '';
  rejectWorkerRequests(new Error('Two-Tower worker stopped'));
  processToStop.kill('SIGTERM');
}

function handleWorkerLine(line) {
  if (!line.trim()) return;

  let payload;
  try {
    payload = JSON.parse(line);
  } catch (error) {
    console.warn('Two-Tower worker emitted invalid JSON:', line.slice(0, 200));
    return;
  }

  const request = workerRequests.get(payload.id);
  if (!request) return;

  clearTimeout(request.timeout);
  workerRequests.delete(payload.id);

  if (payload.error) {
    request.reject(new Error(payload.error));
    return;
  }
  request.resolve(payload.scores || []);
}

function ensureWorker(modelPath) {
  if (!USE_WORKER) return null;
  if (worker && !worker.killed) return worker;

  workerGeneration += 1;
  workerReady = false;
  workerBuffer = '';

  const currentGeneration = workerGeneration;
  worker = spawn(
    PYTHON_BIN,
    [WORKER_SCRIPT, '--model', modelPath],
    {
      cwd: path.join(__dirname, '..'),
      stdio: ['pipe', 'pipe', 'pipe'],
    }
  );

  worker.stdout.on('data', (chunk) => {
    workerBuffer += chunk.toString();
    const lines = workerBuffer.split('\n');
    workerBuffer = lines.pop() || '';
    for (const line of lines) handleWorkerLine(line);
  });

  worker.stderr.on('data', (chunk) => {
    const message = chunk.toString().trim();
    if (!message) return;
    if (message.includes('"type": "ready"')) workerReady = true;
    console.log(`[two-tower-worker] ${message}`);
  });

  worker.on('error', (error) => {
    if (currentGeneration !== workerGeneration) return;
    console.warn('Two-Tower worker error:', error.message);
    worker = null;
    workerReady = false;
    rejectWorkerRequests(error);
  });

  worker.on('close', (code) => {
    if (currentGeneration !== workerGeneration) return;
    console.warn(`Two-Tower worker exited with code ${code}`);
    worker = null;
    workerReady = false;
    rejectWorkerRequests(new Error(`Two-Tower worker exited with code ${code}`));
  });

  return worker;
}

// 1 request = 1 LÔ (nhiều rows) — khác semanticEncoderService (1 request = 1 văn bản) vì
// getRecommendations() luôn cần chấm điểm hàng trăm bài ứng viên trong cùng 1 lượt gợi ý.
function runInferenceWithWorker(modelPath, rows) {
  return new Promise((resolve, reject) => {
    const proc = ensureWorker(modelPath);
    if (!proc || !proc.stdin.writable) {
      reject(new Error('Two-Tower worker is unavailable'));
      return;
    }

    const id = `${Date.now()}_${++workerRequestSeq}`;
    const timeoutMs = workerReady ? WORKER_REQUEST_TIMEOUT_MS : WORKER_STARTUP_TIMEOUT_MS;
    const timeout = setTimeout(() => {
      workerRequests.delete(id);
      reject(new Error('Two-Tower worker request timed out'));
    }, timeoutMs);

    workerRequests.set(id, { resolve, reject, timeout });

    try {
      proc.stdin.write(`${JSON.stringify({ id, rows })}\n`, (error) => {
        if (error) {
          clearTimeout(timeout);
          workerRequests.delete(id);
          reject(error);
        }
      });
    } catch (error) {
      clearTimeout(timeout);
      workerRequests.delete(id);
      reject(error);
    }
  });
}
// ─────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────
// Cache "vùng ứng viên" (bài đã duyệt + NLP/tóm tắt xong + có embedding) trong bộ nhớ tiến trình.
// Đo thực tế trên cluster Atlas shared-tier đang dùng: cùng 1 truy vấn, KHÔNG lấy field embedding
// chỉ mất 401ms, nhưng CÓ lấy embedding (mảng 768 số/bài) mất 16-39 GIÂY cho chỉ 250 bài (~4MB) —
// nút thắt nằm ở việc Atlas trả field embedding qua mạng, không phải ở chỉ mục hay logic lọc (đã
// xác nhận bằng .explain(): dùng đúng index, chỉ quét ~250 doc, executionTimeMillis 23-32ms).
// Toàn bộ dữ liệu này chỉ có ~1000/12706 bài (chưa tới 8%) và gần như tĩnh — chỉ đổi khi có job
// sinh embedding mới chạy hoặc trạng thái kiểm duyệt/NLP đổi — nên nạp 1 lần, dùng lại nhiều lượt
// thay vì trả giá mạng nặng này ở MỖI request cá nhân hoá, cùng tinh thần với worker bền vững ở
// trên và _homeCache của routes/articles.js.
//
// LƯU Ý quan trọng: có giới hạn số bài nạp vào pool (CANDIDATE_POOL_LIMIT), KHÔNG nạp toàn bộ
// ~1000 bài — đã thử nạp không giới hạn và một lượt tải duy nhất vượt quá 60s (cùng nút thắt
// truyền field embedding qua mạng, chỉ là nặng hơn theo đúng tỷ lệ số bài). 250 là mức đã đo thực
// tế nhiều lần (13-39s/lượt nạp, dao động do cluster Atlas shared-tier), đúng bằng candidateLimit
// mặc định của getRecommendations() nên đủ dùng cho tuyệt đại đa số request — chỉ khi phân trang
// rất sâu (routes/personalization.js: candidateLimit = limit*(page+3) có thể vượt 250) thì pool
// trả về ít hơn candidateLimit yêu cầu, chấp nhận được (giảm nhẹ số ứng viên, không lỗi/không treo).
// Bản đầy đủ nội dung (content/summary/tags/ảnh...) của CHÍNH tập ~250 bài trên cũng được cache
// kèm theo — vì bài "được chọn cuối cùng" cho BẤT KỲ user nào cũng luôn nằm trong đúng tập này
// (candidate pool dùng chung cho mọi user, chỉ thứ tự xếp hạng khác nhau), nên round-trip DB để
// lấy nội dung đầy đủ cho ~80 bài mỗi request (bước hydrate) hoàn toàn có thể thay bằng tra cứu
// bộ nhớ. Trước khi thêm cache này, bước hydrate đo thực tế mất 9-24s/lượt dù pool embedding đã
// ấm — cùng kiểu nút thắt truyền dữ liệu qua mạng như embedding, chỉ là với field content.
const CANDIDATE_POOL_TTL_MS = Number(process.env.TWO_TOWER_CANDIDATE_POOL_TTL_MS || 10 * 60 * 1000);
const CANDIDATE_POOL_LIMIT = Number(process.env.TWO_TOWER_CANDIDATE_POOL_LIMIT || 250);
const CANDIDATE_POOL_SELECT = '_id embedding category source published_at publish_date crawl_timestamp view_count quality_score event_id';

let candidatePoolCache = null;
let candidateFullDocsCache = null; // Map<_id string, full article doc>
let candidatePoolFetchedAt = 0;
let candidatePoolPromise = null;

async function loadCandidatePool() {
  const query = Article.publishableQuery({ embedding: { $exists: true, $ne: [] } });
  const slim = await Article.find(query)
    .select(CANDIDATE_POOL_SELECT)
    .sort({ crawl_timestamp: -1 })
    .limit(CANDIDATE_POOL_LIMIT)
    .hint('recommendation_candidates_crawl_timestamp')
    .lean();

  const ids = slim.map((doc) => doc._id);
  const fullDocs = ids.length > 0
    ? await Article.find({ _id: { $in: ids } }, Article.PUBLIC_FIELD_PROJECTION_EXCLUDE).lean()
    : [];
  const fullDocsById = new Map(fullDocs.map((doc) => [String(doc._id), doc]));

  return { slim, fullDocsById };
}

async function refreshCandidatePool() {
  if (!candidatePoolPromise) {
    const __t0 = Date.now();
    candidatePoolPromise = loadCandidatePool()
      .then(({ slim, fullDocsById }) => {
        candidatePoolCache = slim;
        candidateFullDocsCache = fullDocsById;
        candidatePoolFetchedAt = Date.now();
        console.log(`[two-tower-pool] Nạp xong ${slim.length} bài (+ ${fullDocsById.size} bản đầy đủ) trong ${Date.now() - __t0}ms`);
        return slim;
      })
      .finally(() => {
        candidatePoolPromise = null;
      });
  }
  return candidatePoolPromise;
}

// Trả về cache ngay nếu còn hạn hoặc đang có sẵn (dù hết hạn) để không chặn request hiện tại —
// làm mới chạy nền, request chỉ chờ nạp lần đầu tiên (khi chưa từng có cache).
async function getCandidatePool() {
  const isFresh = candidatePoolCache && (Date.now() - candidatePoolFetchedAt < CANDIDATE_POOL_TTL_MS);
  if (isFresh) return candidatePoolCache;
  if (candidatePoolCache) {
    refreshCandidatePool().catch((error) => {
      console.warn('Two-Tower candidate pool refresh lỗi (dùng tạm cache cũ):', error.message);
    });
    return candidatePoolCache;
  }
  return refreshCandidatePool();
}
// ─────────────────────────────────────────────────────────────────────────

class TwoTowerRecommendationService {
  static eventWeight(eventType) {
    return {
      click: 1,
      read: 1.5,
      reaction: 2,
      bookmark: 2.5
    }[eventType] || 0;
  }

  static normalize(vector) {
    const norm = Math.sqrt(vector.reduce((sum, value) => sum + (value * value), 0));
    if (!norm) return vector;
    return vector.map(value => value / norm);
  }

  static cosine(left, right) {
    if (!left?.length || !right?.length || left.length !== right.length) return 0;
    let dot = 0;
    for (let i = 0; i < left.length; i += 1) {
      dot += left[i] * right[i];
    }
    return dot;
  }

  static hoursSince(dateValue) {
    if (!dateValue) return 9999;
    const parsed = this.parseDate(dateValue);
    if (Number.isNaN(parsed.getTime())) return 9999;
    return Math.max(0, (Date.now() - parsed.getTime()) / (1000 * 60 * 60));
  }

  static parseDate(dateValue) {
    if (!dateValue) return new Date('invalid');
    if (dateValue instanceof Date) return dateValue;
    return new Date(String(dateValue).replace(' ', 'T'));
  }

  static articlePublishedDate(article) {
    return article.published_at || article.publish_date || article.crawl_timestamp;
  }

  static crawlDelayHours(article) {
    const published = this.parseDate(article.published_at || article.publish_date);
    const crawled = this.parseDate(article.crawl_timestamp);
    if (Number.isNaN(published.getTime()) || Number.isNaN(crawled.getTime())) return 0;
    return Math.max(0, (crawled.getTime() - published.getTime()) / (1000 * 60 * 60));
  }

  static buildDenseFeatures(article, position = 0, ruleScore = 0) {
    const articleAgeHours = this.hoursSince(this.articlePublishedDate(article));
    const crawlDelayHours = this.crawlDelayHours(article);
    return {
      recency_hours: articleAgeHours,
      article_age_hours: articleAgeHours,
      crawl_delay_hours: crawlDelayHours,
      is_stale: articleAgeHours > 168 || crawlDelayHours > 48 ? 1 : 0,
      popularity_log: Math.min(1, Math.log10((article.view_count || 0) + 1) / 6),
      quality_score: Number(article.quality_score || 0) / 100,
      position,
      rule_score: Number(ruleScore || 0) / 100,
      has_event_cluster: article.event_id ? 1 : 0
    };
  }

  static async buildUserEmbedding(userId, maxHistory = 30) {
    const events = await RecommendationEvent.find({
      userId,
      eventType: { $in: POSITIVE_EVENT_TYPES }
    })
      .sort({ occurredAt: -1 })
      .limit(maxHistory * 2)
      .lean();

    let history = events.map(event => ({
      articleId: event.articleId,
      eventType: event.eventType
    }));

    if (history.length === 0) {
      const readHistory = await ReadingHistory.find({ userId })
        .sort({ lastReadAt: -1 })
        .limit(maxHistory)
        .lean();
      history = readHistory.map(item => ({
        articleId: item.articleId,
        eventType: item.completedReading ? 'read' : 'click'
      }));
    }

    const articleIds = [...new Set(history.map(item => item.articleId))];
    // Chỉ cần _id + embedding để tính vector trung bình có trọng số — trước đây lấy nguyên văn cả
    // bài (content/summary/tags...) cho tới 60 bài lịch sử chỉ để dùng đúng 1 field embedding.
    const articles = await Article.find({
      _id: { $in: articleIds },
      embedding: { $exists: true, $ne: [] }
    }).select('_id embedding').lean();
    const articlesById = new Map(articles.map(article => [String(article._id), article]));
    const first = articles.find(article => article.embedding?.length);
    if (!first) return null;

    const dim = first.embedding.length;
    const vector = Array.from({ length: dim }, () => 0);
    let totalWeight = 0;

    for (const item of history.slice(0, maxHistory)) {
      const article = articlesById.get(String(item.articleId));
      if (!article?.embedding?.length || article.embedding.length !== dim) continue;
      const weight = this.eventWeight(item.eventType);
      if (!weight) continue;

      for (let i = 0; i < dim; i += 1) {
        vector[i] += article.embedding[i] * weight;
      }
      totalWeight += weight;
    }

    if (!totalWeight) return null;
    return this.normalize(vector.map(value => value / totalWeight));
  }

  static getModelPath() {
    return process.env.TWO_TOWER_MODEL_PATH ||
      path.join(process.cwd(), 'models/recommender-two-tower/model.pt');
  }

  // Ưu tiên worker bền vững (model đã nạp sẵn, chỉ mất thời gian suy luận thật — thường dưới 1s
  // thay vì 20-70s) — chỉ rơi về cách spawn rời rạc dưới đây khi worker chưa sẵn sàng/vừa lỗi,
  // để tính năng luôn hoạt động được (chậm hơn) thay vì gãy hẳn.
  static async runPythonInference(rows) {
    if (rows.length === 0) return null;
    const modelPath = this.getModelPath();
    if (!fs.existsSync(modelPath)) return null;

    try {
      const scoreRows = await runInferenceWithWorker(modelPath, rows);
      const scores = new Map();
      for (const row of scoreRows) scores.set(row.article_id, row.score);
      return scores;
    } catch (error) {
      console.warn(`Two-Tower worker fallback (${error.message}) — dùng lại cách spawn rời rạc.`);
      return this.runPythonInferenceOneShot(rows, modelPath);
    }
  }

  // Cách cũ trước khi có worker bền vững — spawn 1 tiến trình Python mới + torch.load() lại từ
  // đầu MỖI LẦN gọi. Giữ lại làm dự phòng khi worker lỗi/crash, không xoá hẳn.
  static runPythonInferenceOneShot(rows, modelPath) {
    return new Promise((resolve) => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'two-tower-'));
      const inputPath = path.join(tempDir, 'input.jsonl');
      const outputPath = path.join(tempDir, 'output.jsonl');

      fs.writeFileSync(
        inputPath,
        rows.map(row => JSON.stringify(row)).join('\n') + '\n',
        'utf8'
      );

      const child = spawn(
        PYTHON_BIN,
        [
          path.join(process.cwd(), 'ml/infer_two_tower.py'),
          '--model', modelPath,
          '--input', inputPath,
          '--output', outputPath
        ],
        { cwd: process.cwd() }
      );

      let stderr = '';
      let stdout = '';
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.stdout.on('data', (chunk) => { stdout += chunk; });

      const timer = setTimeout(() => {
        child.kill('SIGKILL');
      }, 30000);

      child.on('error', (err) => {
        clearTimeout(timer);
        console.warn('Two-Tower Python inference unavailable:', err.message);
        resolve(null);
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0 || !fs.existsSync(outputPath)) {
          console.warn('Two-Tower Python inference unavailable:', stderr || stdout);
          resolve(null);
          return;
        }

        try {
          const scores = new Map();
          const lines = fs.readFileSync(outputPath, 'utf8').split('\n').filter(Boolean);
          for (const line of lines) {
            const row = JSON.parse(line);
            scores.set(row.article_id, row.score);
          }
          resolve(scores);
        } catch (err) {
          console.warn('Two-Tower Python inference output không đọc được:', err.message);
          resolve(null);
        }
      });
    });
  }

  // Danh mục/nguồn "ưa thích" mà user tự chọn ở Cài đặt (UserPreference.explicitPreferences) —
  // trước đây chỉ RecommendationService (rule-based) đọc field này, còn Two-Tower hoàn toàn
  // không biết tới nó, nên hễ user có bất kỳ hành vi thật nào (chiến lược 'hybrid' ưu tiên
  // two-tower ngay khi nó ra kết quả) thì lựa chọn thủ công ở Cài đặt bị lờ đi hoàn toàn.
  // Áp hệ số nhân nhẹ (không lấn át điểm mô hình đã học) để domain vẫn được tôn trọng dù đang
  // xếp hạng bằng two-tower.
  static preferenceBoost(article, preferences) {
    if (!preferences) return 1;
    let boost = 1;
    if (preferences.favoriteCategories?.includes(article.category)) boost *= 1.15;
    if (preferences.favoriteSources?.includes(article.source)) boost *= 1.08;
    return boost;
  }

  // 2 slider "Ưu tiên tin mới"/"Ưu tiên tin phổ biến" (UserPreference.settings) trước đây CHỈ được
  // RecommendationService (rule-based) đọc — nhánh Two-Tower (được 'hybrid' ưu tiên chạy trước)
  // hoàn toàn bỏ qua, nên với user có đủ lịch sử đọc để Two-Tower hoạt động, 2 slider này không hề
  // có tác dụng. Tái dùng đúng công thức tính điểm recency/popularity của RecommendationService
  // (đã publicly static) để không lặp lại logic, rồi trung tâm hoá quanh 0.5 — bài "trung bình"
  // không đổi điểm, chỉ đẩy/hạ nhẹ theo đúng mức user đã chọn, giữ biên độ ±25% để không lấn át
  // điểm mô hình đã học (cùng tinh thần với preferenceBoost ở trên).
  static recencyPopularityBoost(article, settings) {
    const recencyWeight = typeof settings?.recencyWeight === 'number' ? settings.recencyWeight : 0.4;
    const popularityWeight = typeof settings?.popularityWeight === 'number' ? settings.popularityWeight : 0.2;

    const recencyScore01 = RecommendationService.calculateRecencyScore(
      RecommendationService.getArticleDate(article)
    ) / 100;
    const popularityScore01 = RecommendationService.calculatePopularityScore(article) / 100;

    const adjustment =
      (recencyScore01 - 0.5) * recencyWeight * 0.5 +
      (popularityScore01 - 0.5) * popularityWeight * 0.5;

    return Math.max(0.75, Math.min(1.25, 1 + adjustment));
  }

  static async getRecommendations(userId, options = {}) {
    const {
      limit = 20,
      excludeRead = true,
      minScore = 0,
      candidateLimit = 250
    } = options;

    const userEmbedding = await this.buildUserEmbedding(userId);
    if (!userEmbedding) return [];

    const userPreference = await UserPreference.findOne({ userId })
      .select('explicitPreferences settings')
      .lean();
    const explicitPreferences = userPreference?.explicitPreferences || null;
    const settings = userPreference?.settings || null;

    let excludedIds = null;
    if (excludeRead) {
      const readHistory = await ReadingHistory.find({ userId }).select('articleId').lean();
      if (readHistory.length > 0) excludedIds = new Set(readHistory.map(item => String(item.articleId)));
    }

    // Vùng ứng viên lấy từ cache trong bộ nhớ (getCandidatePool, khai báo phía trên class) thay vì
    // query Mongo trực tiếp mỗi lượt — xem chú thích ở đó về lý do (field embedding nặng, tốn
    // 16-39s/lượt để tải qua mạng trên cluster Atlas shared-tier đang dùng, dù đã có index đúng).
    // Loại bài đã đọc + cắt còn candidateLimit ngay trên bộ nhớ, không cần round-trip DB nữa.
    const pool = await getCandidatePool();
    const candidates = (excludedIds
      ? pool.filter((article) => !excludedIds.has(String(article._id)))
      : pool
    ).slice(0, candidateLimit);
    const candidatesById = new Map(candidates.map((article) => [String(article._id), article]));

    const inferenceRows = candidates
      .filter(article => article.embedding?.length === userEmbedding.length)
      .map((article, index) => ({
        request_id: `${article._id}`,
        article_id: `${article._id}`,
        user_embedding: userEmbedding,
        article_embedding: article.embedding,
        dense_features: this.buildDenseFeatures(article, index, 0)
      }));

    const modelScores = await this.runPythonInference(inferenceRows);

    const scored = inferenceRows.map((row, index) => {
      const article = candidatesById.get(row.article_id);
      const cosineScore = Math.max(0, Math.min(1, (this.cosine(userEmbedding, article.embedding) + 1) / 2));
      const mlScore = modelScores?.get(row.article_id);
      const stalePenalty = row.dense_features.is_stale ? 0.82 : 1;
      const crawlDelayPenalty = Math.max(0.75, 1 - Math.min(row.dense_features.crawl_delay_hours || 0, 168) / 672);
      const preferenceBoost = this.preferenceBoost(article, explicitPreferences);
      const recencyPopularityBoost = this.recencyPopularityBoost(article, settings);
      const score = (typeof mlScore === 'number' ? mlScore : cosineScore)
        * stalePenalty * crawlDelayPenalty * preferenceBoost * recencyPopularityBoost;

      return {
        // article ở đây vẫn là bản RÚT GỌN (đủ cho applyDiversity đọc category/source) — hydrate
        // đầy đủ nội dung diễn ra sau khi đã chọn xong nhóm bài cuối cùng, xem getRecommendations().
        article,
        scores: {
          ml: score * 100,
          cosine: cosineScore * 100,
          adjusted: score * 100,
          final: score * 100,
          preference: preferenceBoost,
          recencyPopularity: recencyPopularityBoost,
          model: modelScores ? 'two_tower_v1' : 'embedding_cosine_fallback',
          position: index
        }
      };
    }).filter(item => item.scores.adjusted >= minScore);

    scored.sort((a, b) => b.scores.adjusted - a.scores.adjusted);
    const diversityFactor = typeof settings?.diversityFactor === 'number' ? settings.diversityFactor : 0.3;
    const selected = this.applyDiversity(scored, limit, diversityFactor);
    return this.hydrateArticles(selected);
  }

  // Lấy đầy đủ nội dung bài viết (content/summary/tags/ảnh...) CHỈ cho đúng nhóm đã thắng ở bước
  // chọn/đa dạng nguồn phía trên (tối đa `limit` bài, không phải toàn bộ `candidateLimit` ứng
  // viên) — cùng mẫu "tính điểm trên bản rút gọn rồi mới hydrate" đã áp dụng ở
  // Article.buildHomepageFeed(). Ưu tiên tra cứu từ candidateFullDocsCache (đã nạp kèm candidate
  // pool, xem chú thích ở khối cache phía trên) — bài đã thắng luôn nằm trong đúng tập candidate
  // pool nên hầu như luôn có sẵn trong cache, không cần round-trip DB (trước đây round-trip này
  // đo thực tế 9-24s/lượt trên cluster Atlas đang dùng). Chỉ fallback query DB cho phần hiếm gặp
  // thiếu trong cache (vd. pool vừa refresh xong nhưng còn lệch nhịp, hoặc bài bị xoá).
  static async hydrateArticles(selected) {
    if (selected.length === 0) return [];
    const cache = candidateFullDocsCache;
    const result = new Array(selected.length).fill(null);
    const missing = [];

    selected.forEach((item, index) => {
      const full = cache?.get(String(item.article._id));
      if (full) {
        result[index] = { ...item, article: full };
      } else {
        missing.push({ index, item });
      }
    });

    if (missing.length > 0) {
      const fullDocs = await Article.find(
        { _id: { $in: missing.map(({ item }) => item.article._id) } },
        Article.PUBLIC_FIELD_PROJECTION_EXCLUDE
      ).lean();
      const fallbackById = new Map(fullDocs.map((doc) => [String(doc._id), doc]));
      for (const { index, item } of missing) {
        const full = fallbackById.get(String(item.article._id));
        if (full) result[index] = { ...item, article: full }; // không tìm thấy: hiếm gặp, bài bị xoá giữa 2 lượt query
      }
    }

    return result.filter(Boolean);
  }

  // diversityFactor (UserPreference.settings, slider "Độ đa dạng nội dung") nội suy giữa "bỏ qua
  // hẳn phạt đa dạng" (0 → giữ nguyên điểm mô hình) và "áp đủ 100% mức phạt" (1) — CÙNG công thức
  // RecommendationService (rule-based) đã dùng, để 2 nhánh xử lý slider này nhất quán với nhau.
  static applyDiversity(scored, limit, diversityFactor = 0.3) {
    const selected = [];
    const categoryCounts = new Map();
    const sourceCounts = new Map();

    for (const item of scored) {
      if (selected.length >= limit) break;

      const categoryCount = categoryCounts.get(item.article.category) || 0;
      const sourceCount = sourceCounts.get(item.article.source) || 0;
      const diversityPenalty = Math.max(0.65, 1 - (categoryCount * 0.08) - (sourceCount * 0.04));
      const appliedPenalty = 1 - diversityFactor + (diversityFactor * diversityPenalty);

      selected.push({
        ...item,
        scores: {
          ...item.scores,
          diversity: diversityPenalty,
          adjusted: item.scores.adjusted * appliedPenalty
        }
      });

      categoryCounts.set(item.article.category, categoryCount + 1);
      sourceCounts.set(item.article.source, sourceCount + 1);
    }

    selected.sort((a, b) => b.scores.adjusted - a.scores.adjusted);
    return selected.slice(0, limit);
  }

  static workerStats() {
    return {
      enabled: USE_WORKER,
      ready: workerReady,
      running: Boolean(worker && !worker.killed),
      pendingRequests: workerRequests.size,
    };
  }
}

module.exports = TwoTowerRecommendationService;

// Nạp sẵn worker + model lúc server khởi động (không đợi tới lượt gợi ý cá nhân hoá đầu tiên mới
// bắt đầu nạp) — cùng cách semanticEncoderService.js đang làm. setImmediate để không chặn phần
// còn lại của quá trình khởi động server.
if (USE_WORKER && process.env.TWO_TOWER_WORKER_PRELOAD !== 'false') {
  setImmediate(() => {
    try {
      const modelPath = TwoTowerRecommendationService.getModelPath();
      if (fs.existsSync(modelPath)) ensureWorker(modelPath);
    } catch (error) {
      console.warn('Two-Tower worker preload skipped:', error.message);
    }
  });
}

process.once('exit', stopWorker);

// Nạp sẵn candidate pool ngay khi có kết nối Mongo — nếu không, request cá nhân hoá ĐẦU TIÊN sau
// khi server khởi động (hoặc sau khi TTL hết hạn và không có request nào tới trong lúc chờ) vẫn
// phải chịu nguyên cái giá 16-39s tải field embedding, chỉ là chuyển từ "mọi lượt" thành "lượt
// đầu". Module này thường được require() TRƯỚC khi server.js gọi mongoose.connect() xong (thứ tự
// require ở đầu server.js), nên không thể gọi Mongo ngay ở setImmediate như preload worker phía
// trên (worker không đụng DB nên không bị ảnh hưởng) — phải đợi sự kiện 'connected'.
if (process.env.TWO_TOWER_CANDIDATE_POOL_PRELOAD !== 'false') {
  const triggerCandidatePoolPreload = () => {
    refreshCandidatePool().catch((error) => {
      console.warn('Two-Tower candidate pool preload lỗi:', error.message);
    });
  };
  if (mongoose.connection.readyState === 1) {
    setImmediate(triggerCandidatePoolPreload);
  } else {
    mongoose.connection.once('connected', triggerCandidatePoolPreload);
  }
}
