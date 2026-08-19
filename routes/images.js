const express = require('express');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');
const multer = require('multer');
const { Readable } = require('stream');
const { initCloudinary } = require('../config/cloudinary');
const { staffAccess } = require('../middleware/roleGates');
const { log } = require('../utils/auditLog');

const router = express.Router();

// ── Upload ảnh bài viết lên Cloudinary ──────────────────────────────────────
// Chỉ BTV/Admin/TKTS được upload — cùng nhóm quyền với tạo/sửa bài (routes/articles.js editorOnly)
const editorOnly = staffAccess;

const articleImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }, // 8MB
  fileFilter: (req, file, cb) => {
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)) {
      return cb(new Error('Chỉ hỗ trợ ảnh JPEG, PNG, WebP hoặc GIF'));
    }
    cb(null, true);
  },
});

router.post('/upload', editorOnly, (req, res) => {
  articleImageUpload.single('image')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: err.message || 'Không thể tải ảnh lên', code: 'IMAGE_UPLOAD_ERROR' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Thiếu file ảnh', code: 'MISSING_FILE' });
    }

    try {
      const cloudinary = initCloudinary();
      const uploadResult = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            folder: 'articles',
            // Tự tối ưu chất lượng/định dạng khi serve, giới hạn kích thước tối đa để tiết kiệm băng thông
            transformation: [{ width: 1600, height: 1600, crop: 'limit', quality: 'auto', fetch_format: 'auto' }],
          },
          (error, result) => (error ? reject(error) : resolve(result))
        );
        Readable.from(req.file.buffer).pipe(stream);
      });

      await log(req, 'image.upload', 'CloudinaryImage', uploadResult.public_id, {
        url: uploadResult.secure_url,
      });

      res.status(201).json({
        success: true,
        url: uploadResult.secure_url,
        publicId: uploadResult.public_id,
      });
    } catch (error) {
      console.error('Cloudinary upload error:', error);
      res.status(500).json({ error: 'Lỗi khi tải ảnh lên Cloudinary', code: 'CLOUDINARY_ERROR' });
    }
  });
});

// ── Media Library — liệt kê/tái sử dụng ảnh đã upload lên Cloudinary ────────
// Không dùng collection Mongo riêng để tránh lệch dữ liệu với Cloudinary (nguồn chân lý duy
// nhất) — gọi thẳng Cloudinary Admin API mỗi lần, có phân trang qua next_cursor.
router.get('/library', editorOnly, async (req, res) => {
  try {
    const cloudinary = initCloudinary();
    const maxResults = Math.min(Number(req.query.limit) || 40, 100);
    const result = await cloudinary.api.resources({
      type: 'upload',
      prefix: 'articles/',
      max_results: maxResults,
      next_cursor: req.query.cursor || undefined,
      context: true,
    });
    res.json({
      items: result.resources.map((r) => ({
        publicId: r.public_id,
        url: r.secure_url,
        width: r.width,
        height: r.height,
        bytes: r.bytes,
        format: r.format,
        createdAt: r.created_at,
      })),
      nextCursor: result.next_cursor || null,
    });
  } catch (error) {
    console.error('List media library error:', error);
    res.status(500).json({ error: 'Lỗi khi tải thư viện ảnh', code: 'MEDIA_LIBRARY_ERROR' });
  }
});

// Wildcard (không dùng :publicId thường) vì public_id Cloudinary có dạng "articles/xyz" chứa "/"
router.delete('/library/*', editorOnly, async (req, res) => {
  try {
    const cloudinary = initCloudinary();
    const publicId = req.params[0];
    const result = await cloudinary.uploader.destroy(publicId);
    if (result.result !== 'ok' && result.result !== 'not found') {
      return res.status(500).json({ error: 'Không thể xoá ảnh', code: 'MEDIA_DELETE_FAILED' });
    }
    await log(req, 'image.delete', 'CloudinaryImage', publicId, {});
    res.json({ success: true });
  } catch (error) {
    console.error('Delete media error:', error);
    res.status(500).json({ error: 'Lỗi khi xoá ảnh', code: 'MEDIA_DELETE_ERROR' });
  }
});

const ALLOWED_IMAGE_HOSTS = new Set([
  'static-images.vnncdn.net',
  'static.vnncdn.net',
  'vnn-res.vgcloud.vn'
]);

const IMAGE_CONTENT_TYPES_BY_EXTENSION = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
};

const BROWSER_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';

function fetchImage(url, callback) {
  const parsed = new URL(url);
  const client = parsed.protocol === 'http:' ? http : https;

  const request = client.get(parsed, {
    timeout: 15000,
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
      'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
      'Referer': 'https://vietnamnet.vn/',
      'Origin': 'https://vietnamnet.vn',
    }
  }, callback);

  request.on('timeout', () => {
    request.destroy(new Error('Image request timeout'));
  });

  return request;
}

function normalizeVietnamnetImageUrl(url) {
  return new URL(url).toString();
}

router.get('/proxy', (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : req.query.url;

  if (!rawUrl || typeof rawUrl !== 'string') {
    return res.status(400).json({ error: 'Missing image url' });
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (error) {
    return res.status(400).json({ error: 'Invalid image url' });
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!['https:', 'http:'].includes(parsed.protocol) || !ALLOWED_IMAGE_HOSTS.has(hostname)) {
    return res.status(403).json({ error: 'Image host is not allowed' });
  }

  const normalizedUrl = normalizeVietnamnetImageUrl(parsed.toString());
  const normalizedParsed = new URL(normalizedUrl);
  if (hostname.endsWith('vnncdn.net') || hostname === 'vnn-res.vgcloud.vn') {
    return pipeImageWithCurl(normalizedUrl, res);
  }

  const upstream = fetchImage(normalizedUrl, upstreamRes => {
    if (upstreamRes.statusCode >= 300 && upstreamRes.statusCode < 400 && upstreamRes.headers.location) {
      const redirectedUrl = new URL(upstreamRes.headers.location, normalizedParsed).toString();
      upstreamRes.resume();
      fetchImage(redirectedUrl, redirectedRes => pipeImageResponse(redirectedRes, res))
        .on('error', error => res.status(502).json({ error: error.message }));
      return;
    }

    pipeImageResponse(upstreamRes, res);
  });

  upstream.on('error', error => {
    if (!res.headersSent) {
      res.status(502).json({ error: error.message });
    }
  });
});

function pipeImageResponse(upstreamRes, res) {
  const contentType = upstreamRes.headers['content-type'] || '';
  const inferredContentType = inferImageContentType(upstreamRes.responseUrl || upstreamRes.req?.path || '');
  const responseContentType = contentType.startsWith('image/')
    ? contentType
    : inferredContentType;

  if (!responseContentType) {
    upstreamRes.resume();
    return res.status(415).json({ error: 'URL does not return an image' });
  }

  res.status(upstreamRes.statusCode || 200);
  res.set({
    'Content-Type': responseContentType,
    'Cache-Control': 'public, max-age=86400',
    'Access-Control-Allow-Origin': '*',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff',
  });

  if (upstreamRes.headers['content-length']) {
    res.set('Content-Length', upstreamRes.headers['content-length']);
  }

  upstreamRes.pipe(res);
}

function inferImageContentType(pathOrUrl) {
  const lowerPath = String(pathOrUrl).split('?')[0].toLowerCase();
  const extension = Object.keys(IMAGE_CONTENT_TYPES_BY_EXTENSION)
    .find(ext => lowerPath.endsWith(ext));
  return extension ? IMAGE_CONTENT_TYPES_BY_EXTENSION[extension] : '';
}

function pipeImageWithCurl(url, res) {
  const contentType = inferImageContentType(url) || 'image/jpeg';
  const curl = spawn('curl', [
    '-sSL',
    '--fail',
    '--max-time', '20',
    '-A', BROWSER_USER_AGENT,
    '-H', 'Accept: image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
    '-H', 'Accept-Language: vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
    '-H', 'Referer: https://vietnamnet.vn/',
    url,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const chunks = [];
  const errorChunks = [];
  let totalBytes = 0;
  const maxBytes = 15 * 1024 * 1024;

  curl.stdout.on('data', chunk => {
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) {
      curl.kill('SIGTERM');
      return;
    }
    chunks.push(chunk);
  });

  curl.stderr.on('data', chunk => {
    errorChunks.push(chunk);
  });

  curl.on('error', error => {
    if (!res.headersSent) {
      res.status(502).json({ error: error.message });
    }
  });

  curl.on('close', code => {
    if (res.headersSent) return;
    if (totalBytes > maxBytes) {
      return res.status(413).json({ error: 'Image is too large' });
    }
    if (code !== 0 || chunks.length === 0) {
      return res.status(502).json({
        error: 'Image fetch failed',
        detail: Buffer.concat(errorChunks).toString('utf8').slice(0, 300),
      });
    }
    const body = Buffer.concat(chunks);
    res.status(200);
    res.set({
      'Content-Type': contentType,
      'Content-Length': String(body.length),
      'Cache-Control': 'public, max-age=86400',
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  });
}

module.exports = router;
