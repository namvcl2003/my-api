const path = require('path');
const { spawn } = require('child_process');

const PYTHON_BIN = process.env.NLP_SUGGEST_PYTHON_BIN
  || process.env.PYTHON_BIN
  || '/Users/h/miniconda3/envs/ml_env/bin/python';
const WORKER_SCRIPT = path.join(__dirname, '..', 'ml', 'nlp_suggest_worker.py');
// Cold start phải nạp ViT5 + PhoBERT (+ bi-encoder) — chậm hơn semantic encoder nhiều,
// nên timeout mặc định rộng hơn hẳn services/semanticEncoderService.js.
const TIMEOUT_MS = Number(process.env.NLP_SUGGEST_TIMEOUT_MS || 90000);
const WORKER_REQUEST_TIMEOUT_MS = Number(process.env.NLP_SUGGEST_WORKER_REQUEST_TIMEOUT_MS || 20000);
const USE_WORKER = process.env.NLP_SUGGEST_WORKER !== 'false';

// Không cache theo nội dung như semanticEncoderService — mỗi bản nháp là văn bản
// khác nhau, cache theo full text không có giá trị tái sử dụng.
const workerRequests = new Map();

let worker = null;
let workerBuffer = '';
let workerReady = false;
let workerStartedAt = 0;
let workerGeneration = 0;
let requestSeq = 0;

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
  rejectWorkerRequests(new Error('NLP suggest worker stopped'));
  processToStop.kill('SIGTERM');
}

function handleWorkerLine(line) {
  if (!line.trim()) return;

  let payload;
  try {
    payload = JSON.parse(line);
  } catch (error) {
    console.warn('NLP suggest worker emitted invalid JSON:', line.slice(0, 200));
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

  request.resolve({
    category: payload.category || null,
    confidence: typeof payload.confidence === 'number' ? payload.confidence : null,
    classification_method: payload.classification_method || null,
    // content_summary = tóm tắt dài dùng cho tính năng "Nghe đọc" (TTS). Sapo không nằm trong
    // gợi ý AI — xem ml/nlp_suggest_worker.py.
    content_summary: payload.content_summary || '',
    content_summary_model: payload.content_summary_model || null,
  });
}

function ensureWorker() {
  if (!USE_WORKER) return null;
  if (worker && !worker.killed) return worker;

  workerGeneration += 1;
  workerReady = false;
  workerBuffer = '';
  workerStartedAt = Date.now();

  const currentGeneration = workerGeneration;
  worker = spawn(
    PYTHON_BIN,
    [WORKER_SCRIPT],
    {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    }
  );

  worker.stdout.on('data', chunk => {
    workerBuffer += chunk.toString();
    const lines = workerBuffer.split('\n');
    workerBuffer = lines.pop() || '';
    for (const line of lines) handleWorkerLine(line);
  });

  worker.stderr.on('data', chunk => {
    const message = chunk.toString().trim();
    if (!message) return;
    if (message.includes('"type": "ready"')) workerReady = true;
    console.log(`[nlp-suggest-worker] ${message}`);
  });

  worker.on('error', error => {
    if (currentGeneration !== workerGeneration) return;
    console.warn('NLP suggest worker error:', error.message);
    worker = null;
    workerReady = false;
    rejectWorkerRequests(error);
  });

  worker.on('close', code => {
    if (currentGeneration !== workerGeneration) return;
    console.warn(`NLP suggest worker exited with code ${code}`);
    worker = null;
    workerReady = false;
    rejectWorkerRequests(new Error(`NLP suggest worker exited with code ${code}`));
  });

  return worker;
}

function suggestWithWorker(title, content) {
  return new Promise((resolve, reject) => {
    const process = ensureWorker();
    if (!process || !process.stdin.writable) {
      return reject(new Error('NLP suggest worker is unavailable'));
    }

    const id = `${Date.now()}_${++requestSeq}`;
    const timeout = setTimeout(() => {
      workerRequests.delete(id);
      reject(new Error('NLP suggest worker request timed out'));
    }, workerReady ? WORKER_REQUEST_TIMEOUT_MS : TIMEOUT_MS);

    workerRequests.set(id, { resolve, reject, timeout });

    try {
      process.stdin.write(`${JSON.stringify({ id, title, content })}\n`, error => {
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

function suggestWithPython(title, content) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      PYTHON_BIN,
      [WORKER_SCRIPT, '--title', title, '--content', content],
      {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env },
      }
    );

    let stdout = '';
    let stderr = '';
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('NLP suggest (one-shot) timed out'));
    }, TIMEOUT_MS);

    child.stdout.on('data', chunk => { stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.on('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on('close', code => {
      clearTimeout(timeout);
      if (code !== 0) {
        return reject(new Error(stderr.trim() || `NLP suggest (one-shot) exited with code ${code}`));
      }
      try {
        const jsonLine = stdout.trim().split('\n').filter(Boolean).pop();
        const payload = JSON.parse(jsonLine);
        if (payload.error) return reject(new Error(payload.error));
        resolve({
          category: payload.category || null,
          confidence: typeof payload.confidence === 'number' ? payload.confidence : null,
          classification_method: payload.classification_method || null,
          content_summary: payload.content_summary || '',
          content_summary_model: payload.content_summary_model || null,
        });
      } catch (error) {
        reject(new Error(`Invalid NLP suggest output: ${error.message}`));
      }
    });
  });
}

async function suggest({ title, content }) {
  const cleanTitle = String(title || '').trim();
  const cleanContent = String(content || '').trim();
  if (!cleanTitle) throw new Error('Title is required');
  if (!cleanContent) throw new Error('Content is required');

  try {
    return await suggestWithWorker(cleanTitle, cleanContent);
  } catch (error) {
    console.warn(`NLP suggest worker fallback: ${error.message}`);
    return suggestWithPython(cleanTitle, cleanContent);
  }
}

function stats() {
  return {
    workerEnabled: USE_WORKER,
    workerReady,
    workerRunning: Boolean(worker && !worker.killed),
    workerPending: workerRequests.size,
    workerUptimeMs: workerStartedAt ? Date.now() - workerStartedAt : 0,
  };
}

module.exports = {
  suggest,
  stats,
  ensureWorker,
  stopWorker,
};

// Không preload lúc server khởi động (khác semanticEncoderService.js) — chạy đồng thời
// cả 2 worker sẽ nạp bi-encoder 2 lần + thêm ViT5/PhoBERT, tốn RAM đáng kể. Chỉ spawn
// khi có request gợi ý AI đầu tiên.
process.once('exit', stopWorker);
