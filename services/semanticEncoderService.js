const path = require('path');
const { spawn } = require('child_process');

const PYTHON_BIN = process.env.SEMANTIC_PYTHON_BIN
  || process.env.PYTHON_BIN
  || '/Users/h/miniconda3/envs/ml_env/bin/python';
const ENCODER_SCRIPT = path.join(__dirname, '..', 'ml', 'encode_text_embedding.py');
const WORKER_SCRIPT = path.join(__dirname, '..', 'ml', 'semantic_encoder_worker.py');

// Đăng ký model theo key ngắn gọn dùng ở tầng route/đánh giá — mỗi key giữ 1 tiến trình worker
// riêng, SỐNG SONG SONG (không dùng chung 1 worker rồi đổi model mỗi request, vì nạp lại trọng số
// từ đĩa mỗi lần tốn vài giây, mất hết lợi ích "giữ model sẵn trong RAM" của cơ chế worker).
// 'bkai' là model chính đang chạy thật (768 chiều, gắn với article_semantic_vector_index).
// 'aiteamvn' là model so sánh (1024 chiều, gắn với article_semantic_vector_index_aiteamvn) — xem
// models/AITeamVN-Vietnamese_Embedding, field embedding_aiteamvn trên Article.
const MODEL_REGISTRY = {
  bkai: process.env.ARTICLE_EMBEDDING_MODEL
    || process.env.CATEGORY_BI_ENCODER_MODEL
    || 'models/vietnamese-bi-encoder',
  aiteamvn: process.env.ARTICLE_EMBEDDING_MODEL_AITEAMVN
    || 'models/AITeamVN-Vietnamese_Embedding',
};
const DEFAULT_MODEL_KEY = 'bkai';

const TIMEOUT_MS = Number(process.env.SEMANTIC_ENCODER_TIMEOUT_MS || 60000);
const WORKER_REQUEST_TIMEOUT_MS = Number(process.env.SEMANTIC_WORKER_REQUEST_TIMEOUT_MS || 15000);
const CACHE_TTL_MS = Number(process.env.SEMANTIC_QUERY_CACHE_TTL_MS || 15 * 60 * 1000);
const MAX_CACHE_SIZE = Number(process.env.SEMANTIC_QUERY_CACHE_SIZE || 300);
const USE_WORKER = process.env.SEMANTIC_ENCODER_WORKER !== 'false';

const cache = new Map();
const pending = new Map();
let requestSeq = 0;

// 1 entry/model: { process, buffer, ready, startedAt, generation, requests: Map }
const workers = new Map();

function resolveModelPath(modelKey) {
  const path_ = MODEL_REGISTRY[modelKey];
  if (!path_) {
    throw new Error(`Không rõ model '${modelKey}' — các key hợp lệ: ${Object.keys(MODEL_REGISTRY).join(', ')}`);
  }
  return path_;
}

function normalizeQuery(text) {
  return String(text || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function cacheKey(modelKey, text) {
  return `${modelKey}::${normalizeQuery(text)}`;
}

function pruneCache() {
  const now = Date.now();
  for (const [key, item] of cache.entries()) {
    if (item.expiresAt <= now) cache.delete(key);
  }
  while (cache.size > MAX_CACHE_SIZE) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) break;
    cache.delete(oldestKey);
  }
}

function rejectWorkerRequests(entry, error) {
  for (const [, request] of entry.requests.entries()) {
    clearTimeout(request.timeout);
    request.reject(error);
  }
  entry.requests.clear();
}

function stopWorker(modelKey) {
  const entry = workers.get(modelKey);
  if (!entry || !entry.process) return;
  const processToStop = entry.process;
  entry.process = null;
  entry.ready = false;
  entry.buffer = '';
  rejectWorkerRequests(entry, new Error('Semantic encoder worker stopped'));
  processToStop.kill('SIGTERM');
}

function stopAllWorkers() {
  for (const modelKey of workers.keys()) stopWorker(modelKey);
}

function handleWorkerLine(entry, line) {
  if (!line.trim()) return;

  let payload;
  try {
    payload = JSON.parse(line);
  } catch (error) {
    console.warn('Semantic worker emitted invalid JSON:', line.slice(0, 200));
    return;
  }

  const request = entry.requests.get(payload.id);
  if (!request) return;

  clearTimeout(request.timeout);
  entry.requests.delete(payload.id);

  if (payload.error) {
    request.reject(new Error(payload.error));
    return;
  }
  if (!Array.isArray(payload.embedding) || payload.embedding.length === 0) {
    request.reject(new Error('Semantic worker returned empty embedding'));
    return;
  }

  request.resolve({
    ...payload,
    cacheHit: false,
    worker: true,
  });
}

function ensureWorker(modelKey = DEFAULT_MODEL_KEY) {
  if (!USE_WORKER) return null;
  const modelPath = resolveModelPath(modelKey);

  let entry = workers.get(modelKey);
  if (entry && entry.process && !entry.process.killed) return entry.process;

  entry = {
    process: null,
    buffer: '',
    ready: false,
    startedAt: Date.now(),
    generation: (entry?.generation || 0) + 1,
    requests: new Map(),
  };
  workers.set(modelKey, entry);

  const currentGeneration = entry.generation;
  const child = spawn(
    PYTHON_BIN,
    [WORKER_SCRIPT, '--model', modelPath],
    {
      cwd: path.join(__dirname, '..'),
      env: {
        ...process.env,
        ARTICLE_EMBEDDING_MODEL: modelPath,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    }
  );
  entry.process = child;

  child.stdout.on('data', chunk => {
    entry.buffer += chunk.toString();
    const lines = entry.buffer.split('\n');
    entry.buffer = lines.pop() || '';
    for (const line of lines) handleWorkerLine(entry, line);
  });

  child.stderr.on('data', chunk => {
    const message = chunk.toString().trim();
    if (!message) return;
    if (message.includes('"type": "ready"')) entry.ready = true;
    console.log(`[semantic-worker:${modelKey}] ${message}`);
  });

  child.on('error', error => {
    if (workers.get(modelKey)?.generation !== currentGeneration) return;
    console.warn(`Semantic worker (${modelKey}) error:`, error.message);
    entry.process = null;
    entry.ready = false;
    rejectWorkerRequests(entry, error);
  });

  child.on('close', code => {
    if (workers.get(modelKey)?.generation !== currentGeneration) return;
    console.warn(`Semantic worker (${modelKey}) exited with code ${code}`);
    entry.process = null;
    entry.ready = false;
    rejectWorkerRequests(entry, new Error(`Semantic worker exited with code ${code}`));
  });

  return child;
}

function encodeWithWorker(text, modelKey) {
  return new Promise((resolve, reject) => {
    const child = ensureWorker(modelKey);
    const entry = workers.get(modelKey);
    if (!child || !entry || !child.stdin.writable) {
      return reject(new Error(`Semantic worker (${modelKey}) is unavailable`));
    }

    const id = `${Date.now()}_${++requestSeq}`;
    const timeout = setTimeout(() => {
      entry.requests.delete(id);
      reject(new Error('Semantic worker request timed out'));
    }, entry.ready ? WORKER_REQUEST_TIMEOUT_MS : TIMEOUT_MS);

    entry.requests.set(id, { resolve, reject, timeout });

    try {
      child.stdin.write(`${JSON.stringify({ id, text, model: resolveModelPath(modelKey) })}\n`, error => {
        if (error) {
          clearTimeout(timeout);
          entry.requests.delete(id);
          reject(error);
        }
      });
    } catch (error) {
      clearTimeout(timeout);
      entry.requests.delete(id);
      reject(error);
    }
  });
}

function encodeWithPython(text, modelKey) {
  const modelPath = resolveModelPath(modelKey);
  return new Promise((resolve, reject) => {
    const child = spawn(
      PYTHON_BIN,
      [ENCODER_SCRIPT, '--text', text, '--model', modelPath],
      {
        cwd: path.join(__dirname, '..'),
        env: {
          ...process.env,
          ARTICLE_EMBEDDING_MODEL: modelPath,
        },
      }
    );

    let stdout = '';
    let stderr = '';
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Semantic encoder timed out'));
    }, TIMEOUT_MS);

    child.stdout.on('data', chunk => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString();
    });
    child.on('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on('close', code => {
      clearTimeout(timeout);
      if (code !== 0) {
        return reject(new Error(stderr.trim() || `Semantic encoder exited with code ${code}`));
      }

      try {
        const jsonLine = stdout.trim().split('\n').filter(Boolean).pop();
        const payload = JSON.parse(jsonLine);
        if (!Array.isArray(payload.embedding) || payload.embedding.length === 0) {
          return reject(new Error('Semantic encoder returned empty embedding'));
        }
        resolve({
          ...payload,
          cacheHit: false,
        });
      } catch (error) {
        reject(new Error(`Invalid semantic encoder output: ${error.message}`));
      }
    });
  });
}

async function encode(text, modelKey = DEFAULT_MODEL_KEY) {
  resolveModelPath(modelKey); // throws early nếu modelKey không hợp lệ
  const key = cacheKey(modelKey, text);
  if (!normalizeQuery(text)) throw new Error('Text is required');

  pruneCache();

  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    cache.delete(key);
    cache.set(key, cached);
    return {
      ...cached.payload,
      cacheHit: true,
    };
  }

  if (pending.has(key)) {
    const payload = await pending.get(key);
    return {
      ...payload,
      cacheHit: true,
      sharedPending: true,
    };
  }

  const promise = (async () => {
    try {
      return await encodeWithWorker(text, modelKey);
    } catch (error) {
      console.warn(`Semantic worker fallback (${modelKey}): ${error.message}`);
      return encodeWithPython(text, modelKey);
    }
  })();
  pending.set(key, promise);

  try {
    const payload = await promise;
    cache.set(key, {
      payload,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    pruneCache();
    return payload;
  } finally {
    pending.delete(key);
  }
}

function stats() {
  pruneCache();
  const perModel = {};
  for (const modelKey of Object.keys(MODEL_REGISTRY)) {
    const entry = workers.get(modelKey);
    perModel[modelKey] = {
      model: MODEL_REGISTRY[modelKey],
      workerReady: entry?.ready || false,
      workerRunning: Boolean(entry?.process && !entry.process.killed),
      workerPending: entry?.requests.size || 0,
      workerUptimeMs: entry?.startedAt ? Date.now() - entry.startedAt : 0,
    };
  }
  return {
    models: perModel,
    cacheSize: cache.size,
    pending: pending.size,
    ttlMs: CACHE_TTL_MS,
    maxSize: MAX_CACHE_SIZE,
    workerEnabled: USE_WORKER,
  };
}

module.exports = {
  encode,
  stats,
  ensureWorker,
  stopWorker,
  stopAllWorkers,
  MODEL_REGISTRY,
  DEFAULT_MODEL_KEY,
};

if (USE_WORKER && process.env.SEMANTIC_ENCODER_PRELOAD !== 'false') {
  setImmediate(() => {
    try {
      ensureWorker(DEFAULT_MODEL_KEY);
    } catch (error) {
      console.warn('Semantic worker preload skipped:', error.message);
    }
  });
}

process.once('exit', stopAllWorkers);
