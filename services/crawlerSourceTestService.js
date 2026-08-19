const axios = require('axios').default;
const CrawlerSource = require('../models/CrawlerSource');
const CrawlQueue = require('../models/CrawlQueue');

const DEFAULT_TIMEOUT_MS = Number(process.env.CRAWLER_SOURCE_TEST_TIMEOUT_MS || 10000);
const USER_AGENT = 'VNNEWS Crawler Source Test/1.0';

function stripHtml(value = '') {
  return String(value)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeXml(value = '') {
  return String(value)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function uniq(list) {
  return [...new Set(list.filter(Boolean))];
}

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol);
  } catch {
    return false;
  }
}

function extractUrlsFromFeed(xml, sourceUrl) {
  const links = [];
  const linkTag = /<link[^>]*>([\s\S]*?)<\/link>/gi;
  const atomLink = /<link[^>]+href=["']([^"']+)["'][^>]*>/gi;
  const guidTag = /<guid[^>]*>(https?:\/\/[\s\S]*?)<\/guid>/gi;
  let match;

  while ((match = linkTag.exec(xml)) !== null) {
    links.push(decodeXml(stripHtml(match[1])));
  }
  while ((match = atomLink.exec(xml)) !== null) {
    links.push(decodeXml(match[1]));
  }
  while ((match = guidTag.exec(xml)) !== null) {
    links.push(decodeXml(stripHtml(match[1])));
  }

  let sourceHost = '';
  try {
    sourceHost = new URL(sourceUrl).hostname.replace(/^www\./, '');
  } catch {}

  return uniq(links)
    .filter(isHttpUrl)
    .filter(url => {
      try {
        const parsed = new URL(url);
        const host = parsed.hostname.replace(/^www\./, '');
        return !sourceHost || host === sourceHost || host.endsWith(`.${sourceHost}`) || sourceHost.endsWith(`.${host}`);
      } catch {
        return false;
      }
    })
    .slice(0, 50);
}

function metaContent(html, property) {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["'][^>]*>`, 'i');
  const reversePattern = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`, 'i');
  return decodeXml((html.match(pattern) || html.match(reversePattern) || [])[1] || '');
}

function extractArticleFields(html) {
  const title = stripHtml(
    metaContent(html, 'og:title') ||
    (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] ||
    (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] ||
    ''
  );
  const imageUrl = decodeXml(
    metaContent(html, 'og:image') ||
    metaContent(html, 'twitter:image') ||
    (html.match(/<img[^>]+src=["']([^"']+)["'][^>]*>/i) || [])[1] ||
    ''
  );
  const paragraphs = [];
  const paragraphPattern = /<p[^>]*>([\s\S]*?)<\/p>/gi;
  let match;
  while ((match = paragraphPattern.exec(html)) !== null) {
    const text = stripHtml(match[1]);
    if (text.length >= 30) paragraphs.push(text);
  }
  const content = paragraphs.join('\n');

  return {
    title,
    imageUrl,
    contentLength: content.length,
    hasTitle: title.length >= 10,
    hasContent: content.length >= 200,
    hasImage: isHttpUrl(imageUrl) || imageUrl.startsWith('//'),
  };
}

async function fetchText(url) {
  const start = Date.now();
  const response = await axios.get(url, {
    timeout: DEFAULT_TIMEOUT_MS,
    maxRedirects: 5,
    responseType: 'text',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/rss+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    validateStatus: () => true,
  });
  return {
    statusCode: response.status,
    contentType: response.headers['content-type'] || '',
    responseTimeMs: Date.now() - start,
    data: String(response.data || ''),
  };
}

async function queueStatsForSource(sourceKey) {
  if (!sourceKey) return { total: 0, failed: 0, errorRate: 0 };
  const rows = await CrawlQueue.aggregate([
    { $match: { source: sourceKey } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  const failed = rows
    .filter(row => ['failed', 'partial'].includes(row._id))
    .reduce((sum, row) => sum + row.count, 0);
  return {
    total,
    failed,
    errorRate: total > 0 ? Math.round((failed / total) * 1000) / 10 : 0,
  };
}

async function testSource(source, sampleSize = 3) {
  const sourceObj = source.toObject ? source.toObject() : source;
  const base = {
    sourceId: sourceObj._id?.toString?.() || String(sourceObj._id || ''),
    sourceKey: sourceObj.sourceKey || '',
    name: sourceObj.name || sourceObj.sourceKey || 'unknown',
    url: sourceObj.url || '',
    enabled: sourceObj.enabled !== false,
    rssAlive: false,
    rssStatusCode: 0,
    rssResponseTimeMs: 0,
    rssContentType: '',
    urlCount: 0,
    sampleSize,
    scrapeSuccess: 0,
    titleSuccess: 0,
    contentSuccess: 0,
    imageSuccess: 0,
    queueTotal: 0,
    queueFailed: 0,
    errorRate: 0,
    status: 'failed',
    error: '',
    samples: [],
  };

  try {
    if (!isHttpUrl(base.url)) {
      return { ...base, error: 'URL nguồn không hợp lệ' };
    }

    const [feed, queue] = await Promise.all([
      fetchText(base.url),
      queueStatsForSource(base.sourceKey),
    ]);
    base.rssStatusCode = feed.statusCode;
    base.rssResponseTimeMs = feed.responseTimeMs;
    base.rssContentType = feed.contentType;
    base.rssAlive = feed.statusCode >= 200 && feed.statusCode < 400;
    base.queueTotal = queue.total;
    base.queueFailed = queue.failed;
    base.errorRate = queue.errorRate;

    if (!base.rssAlive) {
      return { ...base, error: `RSS/Home URL trả HTTP ${feed.statusCode}` };
    }

    const urls = extractUrlsFromFeed(feed.data, base.url);
    base.urlCount = urls.length;
    if (urls.length === 0) {
      return { ...base, status: 'failed', error: 'Không lấy được URL bài viết từ RSS/home' };
    }

    const sampleUrls = urls.slice(0, sampleSize);
    const samples = [];
    for (const url of sampleUrls) {
      try {
        const article = await fetchText(url);
        const fields = extractArticleFields(article.data);
        samples.push({
          url,
          statusCode: article.statusCode,
          responseTimeMs: article.responseTimeMs,
          ...fields,
          error: article.statusCode >= 200 && article.statusCode < 400 ? '' : `HTTP ${article.statusCode}`,
        });
      } catch (error) {
        samples.push({
          url,
          statusCode: 0,
          responseTimeMs: 0,
          hasTitle: false,
          hasContent: false,
          hasImage: false,
          title: '',
          contentLength: 0,
          imageUrl: '',
          error: error.message,
        });
      }
    }

    base.samples = samples;
    base.scrapeSuccess = samples.filter(item => item.statusCode >= 200 && item.statusCode < 400).length;
    base.titleSuccess = samples.filter(item => item.hasTitle).length;
    base.contentSuccess = samples.filter(item => item.hasContent).length;
    base.imageSuccess = samples.filter(item => item.hasImage).length;
    base.status = base.scrapeSuccess === sampleUrls.length &&
      base.titleSuccess === sampleUrls.length &&
      base.contentSuccess === sampleUrls.length
      ? 'success'
      : base.scrapeSuccess > 0 || base.urlCount > 0
        ? 'partial'
        : 'failed';
    base.error = base.status === 'success' ? '' : 'Một số URL mẫu chưa đủ title/content/image';
    return base;
  } catch (error) {
    return { ...base, error: error.message, status: 'failed' };
  }
}

async function runCrawlerSourceTests({ sourceIds = [], sampleSize = 3, includeDisabled = false } = {}) {
  const safeSampleSize = Math.max(1, Math.min(5, parseInt(sampleSize, 10) || 3));
  const query = {};
  if (sourceIds.length > 0) query._id = { $in: sourceIds };
  if (!includeDisabled) query.enabled = { $ne: false };

  const sources = await CrawlerSource.find(query).sort({ createdAt: 1 }).lean();
  const results = [];
  for (const source of sources) {
    results.push(await testSource(source, safeSampleSize));
  }

  const failed = results.filter(item => item.status === 'failed').length;
  const partial = results.filter(item => item.status === 'partial').length;

  return {
    sourceCount: results.length,
    sampleSize: safeSampleSize,
    status: failed === results.length && results.length > 0 ? 'failed' : failed > 0 || partial > 0 ? 'partial' : 'success',
    sources: results,
  };
}

module.exports = {
  runCrawlerSourceTests,
  testSource,
};
