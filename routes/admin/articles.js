// routes/admin/articles.js — CRUD bài viết quản trị (/articles/*, khác route công khai
// routes/articles.js). Tách từ routes/admin.js. Fix đi kèm:
//  - 'article.correct'/'article.draft_create'/'article.submit' trước đây KHÔNG có trong enum
//    AuditLog (nuốt lỗi im lặng) — đã bổ sung ở Giai đoạn 1 §A3.
//  - POST /articles/:id/nlp trước đây KHÔNG hề gọi log() (thiếu hẳn lời gọi) — đã thêm log() ở
//    đây với action 'article.nlp_trigger' (đã có sẵn trong enum).
const express = require('express');
const router = express.Router();
const crypto = require('crypto');

const Article = require('../../models/Article');
const Category = require('../../models/Category');
const CategoryCorrection = require('../../models/CategoryCorrection');
const CrawlQueue = require('../../models/CrawlQueue');
const RevisionRequest = require('../../models/RevisionRequest');
const User = require('../../models/User');
const nlpSuggestService = require('../../services/nlpSuggestService');
const { staffAccess } = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const { escapeRegex, uniqueArticleSlug } = require('./_lib/text');
const { localDateTimeString } = require('./_lib/format');
const { requiresChiefApproval } = require('../../utils/moderationRules');

// chief_editor/editor_in_chief/admin đã là cấp duyệt cao nhất — không còn ai "cao hơn" để gửi
// tới, nên tự đăng thẳng thay vì ép qua hàng chờ rồi tự đi duyệt lại bài của chính mình. Tách
// thành hàm dùng chung (thay vì lặp lại mảng role ở 2 route) để không lệch dần theo thời gian.
function isTopTierRole(role) {
  return ['editor_in_chief', 'chief_editor', 'admin'].includes(role);
}

// Khi BTV chọn danh mục qua category_id (danh sách chuẩn hoá mới, xem routes/admin/categories.js)
// thay vì gõ tay chuỗi category thô — category_id LUÔN thắng nếu có mặt, chuỗi `category` được
// denormalize lại từ Category.name để mọi nơi lọc theo chuỗi (routes/categories.js,
// CATEGORY_ALIASES) không cần đổi gì. Không tìm thấy category_id hợp lệ thì rơi về chuỗi category
// thô như hành vi cũ — tương thích ngược cho caller nào chưa gửi category_id.
async function resolveCategoryFields(body) {
  const categoryId = body?.category_id;
  if (categoryId) {
    const category = await Category.findById(categoryId).select('name').lean().catch(() => null);
    if (category) {
      const rawEnum = Article.schema.path('category').enumValues || [];
      // Một số tên Category chuẩn hoá (vd. 'Khác') là nhãn GỘP nhiều nhãn thô qua CATEGORY_ALIASES
      // (xem models/Article.js), không tồn tại trực tiếp trong enum `category` thô của Article —
      // lưu bằng nhãn thô đại diện (alias đầu tiên) để không vi phạm enum; category_id vẫn trỏ
      // đúng Category chuẩn hoá nên không mất thông tin.
      const storedCategory = rawEnum.includes(category.name)
        ? category.name
        : (Article.CATEGORY_ALIASES?.[category.name]?.[0] || category.name);
      return { category: storedCategory, category_id: category._id };
    }
  }
  return { category: body?.category, category_id: undefined };
}

// Mirror of Crawformongo.py calculate_quality_score — called for any non-crawled article
function computeQualityScore({ title, summary, content, category, image_url, author, tags, publish_date }) {
  let score = 0;
  if (title && title.trim().length >= 20)           score += 20;
  if (summary && summary.trim().length >= 50)       score += 15;
  const cLen = content ? content.trim().length : 0;
  if (cLen >= 500)      score += 30;
  else if (cLen >= 200) score += 15;
  if (publish_date)     score += 10;
  if (category)         score += 10;
  if (image_url)        score += 5;
  if (author)           score += 5;
  if (tags && tags.length > 0) score += 5;
  return Math.min(score, 100);
}

// GET /api/admin/articles
router.get('/articles', staffAccess, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip = (page - 1) * limit;
    const filter = {};
    if (req.query.search) {
      const searchRx = escapeRegex(req.query.search);
      filter.$or = [
        { title: { $regex: searchRx, $options: 'i' } },
        { source: { $regex: searchRx, $options: 'i' } },
        { category: { $regex: searchRx, $options: 'i' } },
      ];
    }
    if (req.query.category) filter.category = req.query.category;
    if (req.query.crawl_status) filter.crawl_status = req.query.crawl_status;
    if (req.query.nlp_status) filter.nlp_status = req.query.nlp_status;
    if (req.query.moderation_status) filter.moderation_status = req.query.moderation_status;
    if (req.query.source) filter.source = req.query.source;
    if (req.query.is_manual === 'true') filter.is_manual = true;
    if (req.query.is_manual === 'false') filter.is_manual = { $ne: true };
    // ?mine=true — chỉ xem bài do chính mình tạo (dùng cho màn "Nháp của tôi", lọc theo created_by)
    if (req.query.mine === 'true') filter.created_by = req.user?._id;

    const sortMap = {
      newest: { crawl_timestamp: -1 },
      oldest: { crawl_timestamp: 1 },
      quality: { quality_score: -1, crawl_timestamp: -1 },
      views: { view_count: -1, crawl_timestamp: -1 },
    };
    const sort = sortMap[req.query.sort] || sortMap.newest;

    const [articles, total] = await Promise.all([
      Article.find(filter).sort(sort).skip(skip).limit(limit)
        .select('_id title source category publish_date view_count crawl_status quality_score nlp_status image_url moderation_status is_manual homepage_pinned homepage_pin_order homepage_boost homepage_hidden homepage_note'),
      Article.countDocuments(filter),
    ]);

    res.json({ articles, total, page, totalPages: Math.ceil(total / limit), hasMore: page * limit < total });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy danh sách bài viết' });
  }
});

// GET /api/admin/articles/:id — full single article for editor
router.get('/articles/:id', staffAccess, async (req, res) => {
  try {
    // ai_summary/summary_status/summary_model/summary_generated_at trước đây KHÔNG có trong
    // select() — form sửa bài luôn nạp ô "Tóm tắt AI" thành rỗng dù DB có dữ liệu thật, rồi lưu
    // lại chuỗi rỗng đó (ai_summary: '' khác undefined nên vẫn được ghi đè), xoá mất tóm tắt đã
    // có. Bổ sung đủ 4 field để form nạp đúng giá trị hiện có, không tự xoá dữ liệu khi lưu.
    // moderation_reason/moderation_note cũng thiếu tương tự — được ghi khi duyệt
    // (/moderation/:id/approve) nhưng chưa từng có chỗ nào đọc lại, nên BTV/TBT mở lại bài sau đó
    // không thấy gì.
    const article = await Article.findById(req.params.id)
      .select('_id title summary content source url author category tags image_url publish_date crawl_timestamp crawl_status nlp_status moderation_status moderation_reason moderation_note quality_score view_count is_manual homepage_pinned homepage_pin_order homepage_boost homepage_hidden correction_history last_corrected_at retraction_reason retracted_at scheduled_publish_at edit_history is_breaking_news slug meta_title meta_description ai_summary summary_status summary_model summary_generated_at')
      .populate('edit_history.edited_by', 'name email')
      .lean();
    if (!article) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    res.json({ article });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy bài viết', message: err.message });
  }
});

// POST /api/admin/articles/manual — tạo bài thủ công
router.post('/articles/manual', staffAccess, async (req, res) => {
  try {
    const { title, summary, content, source, imageUrl, aiSummary, tags, triggerNlp } = req.body;
    if (!title) return res.status(400).json({ error: 'Thiếu tiêu đề' });
    const { category, category_id } = await resolveCategoryFields(req.body);
    // BTV đã xem qua/sửa qua tóm tắt AI (nút "AI hỗ trợ" lúc soạn bài) trước khi lưu — coi như
    // đã xong, không để nlp_worker tự động ghi đè lại sau này (xem guard cùng tên ở process_article).
    const hasAiSummary = typeof aiSummary === 'string' && aiSummary.trim().length > 0;
    // status: 'draft' (lưu nháp riêng tư, chưa vào hàng chờ duyệt) | 'pending' (gửi duyệt ngay, mặc định
    // giữ nguyên hành vi cũ cho các caller khác không gửi field này)
    const isDraft = req.body.status === 'draft';
    const isTopTier = isTopTierRole(req.user?.role);
    const sourceValue = ['dantri', 'vnexpress', 'vietnamnet', 'tuoitre', 'thanhnien'].includes(source)
      ? source
      : 'dantri';
    const id = crypto.createHash('md5')
      .update(`${title}-${Date.now()}-${Math.random()}`)
      .digest('hex');
    const manualUrl = req.body.url && /^https?:\/\//i.test(req.body.url)
      ? req.body.url
      : `manual://${id}`;
    const now = new Date();
    const nowString = localDateTimeString(now);
    const qualityScore = computeQualityScore({
      title, summary, content, category,
      image_url: imageUrl,
      author: req.body.author || '',
      tags,
      publish_date: nowString,
    });

    const article = await Article.create({
      _id: id,
      url: manualUrl,
      title,
      summary,
      content,
      category: category || 'Thời sự',
      category_id,
      source: sourceValue,
      image_url: imageUrl, tags,
      // BTV có thể tự sửa slug gợi ý trên UI trước khi lưu — chỉ tự sinh khi họ để trống
      slug: (req.body.slug && String(req.body.slug).trim()) || uniqueArticleSlug(title, id),
      meta_title: req.body.metaTitle || undefined,
      meta_description: req.body.metaDescription || undefined,
      crawl_status: 'success',
      ai_summary: hasAiSummary ? aiSummary.trim() : undefined,
      summary_model: hasAiSummary ? 'editor_reviewed' : undefined,
      summary_generated_at: hasAiSummary ? now : undefined,
      nlp_status: triggerNlp ? 'pending' : 'done',
      summary_status: hasAiSummary ? 'done' : (triggerNlp ? 'pending' : 'done'),
      // Bài BTV thường tự soạn (khi gửi duyệt) vẫn phải qua hàng chờ kiểm duyệt như bài crawl —
      // không tự duyệt. GET /moderation lọc moderation_status:'pending' không điều kiện nên bài
      // sẽ tự vào hàng chờ; POST /moderation/:id/approve đã có sẵn requiresChiefApproval() cho
      // nội dung nhạy cảm. isTopTier thì đăng thẳng — không có ai "cao hơn" để gửi duyệt tới, ép
      // qua hàng chờ chỉ khiến họ phải tự duyệt lại bài của chính mình.
      // Nếu lưu nháp (isDraft) thì chưa "gửi duyệt" nên không stamp submitted_at/submitted_by —
      // 2 field đó chỉ có ý nghĩa khi bài thực sự vào hàng chờ (lúc tạo với status=pending, hoặc
      // sau này qua POST /articles/:id/submit).
      moderation_status: isDraft ? 'draft' : (isTopTier ? 'approved' : 'pending'),
      moderated_at: (!isDraft && isTopTier) ? now : undefined,
      moderated_by: (!isDraft && isTopTier) ? req.user?._id : undefined,
      submitted_at: isDraft ? null : now,
      submitted_by: isDraft ? null : req.user?._id,
      created_by: req.user?._id,
      is_manual: true,
      quality_score: qualityScore,
      crawl_timestamp: nowString,
      discovered_at: now,
      published_at: now,
      publish_date: nowString,
    });

    if (triggerNlp) {
      await CrawlQueue.findOneAndUpdate(
        { url: manualUrl },
        {
          url: manualUrl,
          source: sourceValue,
          category_hint: category || 'Thời sự',
          discovered_from: 'admin_manual',
          status: 'pending',
          article_id: article._id,
        },
        { upsert: true, new: true }
      );
    }

    await log(req, isDraft ? 'article.draft_create' : 'article.create', 'Article', article._id, { title });
    res.status(201).json({ success: true, article });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi tạo bài viết: ' + err.message });
  }
});

// POST /api/admin/articles/:id/submit — gửi duyệt 1 bài đang ở trạng thái nháp (draft → pending,
// hoặc draft → approved thẳng nếu người gửi thuộc isTopTierRole — xem POST /articles/manual)
router.post('/articles/:id/submit', staffAccess, async (req, res) => {
  try {
    const article = await Article.findById(req.params.id).select('moderation_status');
    if (!article) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    if (article.moderation_status !== 'draft') {
      return res.status(400).json({ error: 'Bài viết không ở trạng thái nháp' });
    }

    const now = new Date();
    const isTopTier = isTopTierRole(req.user?.role);
    const update = {
      moderation_status: isTopTier ? 'approved' : 'pending',
      submitted_at: now,
      submitted_by: req.user?._id,
    };
    if (isTopTier) {
      update.moderated_at = now;
      update.moderated_by = req.user?._id;
    }
    const updated = await Article.findByIdAndUpdate(req.params.id, update, { new: true });

    await log(req, 'article.submit', 'Article', req.params.id, {});
    res.json({ success: true, article: updated });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi gửi duyệt bài viết: ' + err.message });
  }
});

// POST /api/admin/articles/:id/nlp — trigger NLP cho bài đã có
router.post('/articles/:id/nlp', staffAccess, async (req, res) => {
  try {
    const article = await Article.findById(req.params.id);
    if (!article) return res.status(404).json({ error: 'Không tìm thấy bài viết' });

    await CrawlQueue.findOneAndUpdate(
      { article_id: article._id },
      { article_id: article._id, status: 'pending', priority: 1, retries: 0, updatedAt: new Date() },
      { upsert: true, new: true }
    );
    await Article.findByIdAndUpdate(req.params.id, {
      nlp_status: 'pending',
      summary_status: 'pending',
      nlp_error: '',
    });

    await log(req, 'article.nlp_trigger', 'Article', req.params.id, {});
    res.json({ success: true, message: 'Đã đẩy vào hàng đợi NLP' });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi trigger NLP' });
  }
});

// POST /api/admin/articles/suggest — gợi ý AI (danh mục + tóm tắt) đồng bộ cho bản nháp
// đang soạn, chưa lưu (khác /articles/:id/nlp — route đó chỉ áp dụng cho bài đã có _id
// và chạy nền qua hàng đợi, không phù hợp cho UX "bấm nút, nhận gợi ý ngay").
router.post('/articles/suggest', staffAccess, async (req, res) => {
  try {
    const { title, content } = req.body;
    if (!title) return res.status(400).json({ error: 'Thiếu tiêu đề' });
    if (!content || content.trim().length < 30) {
      return res.status(400).json({ error: 'Cần nhập nội dung trước khi dùng AI hỗ trợ' });
    }
    const result = await nlpSuggestService.suggest({ title, content });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi gợi ý AI: ' + err.message });
  }
});

// DELETE /api/admin/articles/bulk — bulk delete (must be before /:id)
router.delete('/articles/bulk', staffAccess, async (req, res) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Thiếu danh sách ids' });
    }
    const safeIds = ids.slice(0, 200);
    const result = await Article.deleteMany({ _id: { $in: safeIds } });
    await log(req, 'article.bulk_delete', 'Article', null, { ids: safeIds, deleted: result.deletedCount });
    res.json({ success: true, deleted: result.deletedCount });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi xóa hàng loạt', message: err.message });
  }
});

// POST /api/admin/articles/bulk-nlp — bulk trigger NLP
router.post('/articles/bulk-nlp', staffAccess, async (req, res) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Thiếu danh sách ids' });
    }
    const safeIds = ids.slice(0, 200);
    const articles = await Article.find({ _id: { $in: safeIds } }).select('_id url source category').lean();
    await Article.updateMany({ _id: { $in: safeIds } }, { nlp_status: 'pending', summary_status: 'pending', nlp_error: '' });
    await Promise.all(articles.map((a) =>
      CrawlQueue.findOneAndUpdate(
        { article_id: a._id },
        { article_id: a._id, url: a.url, source: a.source, status: 'pending', priority: 1, retries: 0, updatedAt: new Date() },
        { upsert: true, new: true }
      ).catch(() => {})
    ));
    await log(req, 'article.bulk_nlp', 'Article', null, { ids: safeIds });
    res.json({ success: true, queued: articles.length });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi kích hoạt NLP hàng loạt', message: err.message });
  }
});

// PATCH /api/admin/articles/bulk-status — bulk update status
router.patch('/articles/bulk-status', staffAccess, async (req, res) => {
  try {
    const { ids, status, field = 'crawl_status' } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Thiếu danh sách ids' });
    }
    const allowedFields = ['crawl_status', 'moderation_status', 'nlp_status'];
    if (!allowedFields.includes(field)) {
      return res.status(400).json({ error: 'Field không hợp lệ' });
    }
    let safeIds = ids.slice(0, 200);

    if (field === 'moderation_status') {
      // 'unpublished'/'scheduled' có luồng riêng bắt buộc lý do/thời điểm — không cho đặt hàng loạt qua đây
      if (['unpublished', 'scheduled'].includes(status)) {
        return res.status(400).json({
          error: 'Không thể đặt hàng loạt trạng thái này — dùng chức năng Gỡ bài / Lên lịch cho từng bài',
        });
      }
      // 'draft' chỉ được tạo lúc soạn bài (POST /articles/manual) hoặc giữ nguyên khi sửa —
      // không có nghiệp vụ nào cần đặt hàng loạt về nháp
      if (status === 'draft') {
        return res.status(400).json({ error: 'Không thể đặt trạng thái nháp hàng loạt' });
      }
      // Bài nhạy cảm/đã chuyển cấp: chặn đúng như route approve/reject đơn lẻ, tránh bulk-update né guard
      if (['approved', 'rejected'].includes(status) && !isTopTierRole(req.user.role)) {
        const candidates = await Article.find({ _id: { $in: safeIds } })
          .select('_id title summary ai_summary content moderation_reason');
        const blocked = candidates.filter((a) => requiresChiefApproval(a)).map((a) => String(a._id));
        if (blocked.length > 0) {
          safeIds = safeIds.filter((id) => !blocked.includes(String(id)));
          if (safeIds.length === 0) {
            return res.status(403).json({
              error: 'Toàn bộ bài trong lựa chọn đều nhạy cảm/đã chuyển cấp — cần Thư ký tòa soạn/Tổng biên tập quyết định',
              code: 'CHIEF_APPROVAL_REQUIRED',
            });
          }
        }
      }
    }

    await Article.updateMany({ _id: { $in: safeIds } }, { [field]: status });
    await log(req, 'article.bulk_status', 'Article', null, { ids: safeIds, field, status });
    res.json({ success: true, updated: safeIds.length });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi cập nhật trạng thái hàng loạt', message: err.message });
  }
});

// DELETE /api/admin/articles/:id
router.delete('/articles/:id', staffAccess, async (req, res) => {
  try {
    const article = await Article.findByIdAndDelete(req.params.id);
    if (!article) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    await log(req, 'article.delete', 'Article', req.params.id, { title: article.title });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi xóa bài viết' });
  }
});

// PUT /api/admin/articles/:id
router.put('/articles/:id', staffAccess, async (req, res) => {
  try {
    const existing = await Article.findById(req.params.id)
      .select('title summary ai_summary content moderation_status moderation_reason category classification_method');
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy bài viết' });

    const allowed = ['category', 'crawl_status', 'nlp_status', 'title', 'summary', 'content', 'image_url', 'tags', 'source', 'url', 'author', 'moderation_status', 'slug', 'meta_title', 'meta_description', 'ai_summary'];
    const update = {};
    for (const key of allowed) {
      if (req.body[key] !== undefined) update[key] = req.body[key];
    }
    // category_id (nếu gửi) thắng chuỗi category thô — xem giải thích ở resolveCategoryFields().
    if (req.body.category_id !== undefined) {
      const resolved = await resolveCategoryFields(req.body);
      update.category = resolved.category;
      update.category_id = resolved.category_id;
    }
    // Vòng lặp phản hồi cho model phân loại: nếu category trước đó do AI gán (classification_method
    // chỉ được set bởi nlp_worker.py, KHÔNG BAO GIỜ set khi tạo bài thủ công — xem POST
    // /articles/manual) và BTV vừa đổi sang category khác, lưu lại cặp (văn bản, nhãn AI đoán,
    // nhãn đúng) vào hàng chờ category_corrections — định kỳ export ra qua
    // scripts/export-category-corrections.js để fine-tune lại PhoBERT, thay vì để lỗi phân loại
    // lặp lại vô hạn mà hệ thống không học được gì từ lần sửa đó.
    if (
      update.category &&
      existing.classification_method &&
      update.category !== existing.category
    ) {
      const classificationText = [existing.title, existing.summary, (existing.content || '').slice(0, 1200)]
        .filter(Boolean)
        .join(' ');
      if (classificationText.trim()) {
        await CategoryCorrection.create({
          articleId: req.params.id,
          text: classificationText,
          predictedCategory: existing.category,
          correctedCategory: update.category,
          classificationMethod: existing.classification_method,
          correctedBy: req.user?._id,
        }).catch((err) => {
          console.error('[CategoryCorrection] Ghi hàng chờ retrain lỗi (bỏ qua, không chặn lưu bài):', err.message);
        });
      }
    }
    // BTV gửi kèm ai_summary đã xem qua/sửa qua (nút "AI hỗ trợ") trong cùng lần lưu này — coi
    // như đã xong, không để triggerNlp đặt lại pending rồi bị nlp_worker ghi đè mất công sửa.
    const hasReviewedAiSummary = typeof update.ai_summary === 'string' && update.ai_summary.trim().length > 0;
    if (hasReviewedAiSummary) {
      update.summary_status = 'done';
      update.summary_model = 'editor_reviewed';
      update.summary_generated_at = new Date();
    }
    if (req.body.triggerNlp === true) {
      update.nlp_status = 'pending';
      if (!hasReviewedAiSummary) {
        update.summary_status = 'pending';
      }
    }

    // 'unpublished' và 'scheduled' có luồng riêng (yêu cầu lý do/thời điểm + chỉ chiefEditorOnly) —
    // route sửa metadata chung này không được phép đặt thẳng 2 trạng thái đó, tránh né tránh guard tương ứng.
    if (['unpublished', 'scheduled'].includes(update.moderation_status)) {
      return res.status(400).json({
        error: update.moderation_status === 'unpublished'
          ? 'Dùng chức năng "Gỡ bài" để gỡ bài đã xuất bản (cần lý do)'
          : 'Dùng chức năng "Lên lịch xuất bản" để đặt lịch (cần thời điểm xuất bản)',
      });
    }

    // 'draft' chỉ được tạo lúc soạn bài mới (POST /articles/manual) — route sửa chung này không
    // được phép đặt/giữ giá trị này tường minh, tránh vô tình đưa 1 bài đã gửi/duyệt về lại nháp.
    // Sửa nội dung 1 bài đang là nháp thì chỉ cần không gửi field moderation_status trong body.
    if (update.moderation_status === 'draft') {
      return res.status(400).json({
        error: 'Không thể đặt trạng thái nháp qua route này — sửa nội dung nháp thì không cần gửi moderation_status',
      });
    }

    // Cả 2 guard dưới đây chỉ nên chặn khi đây thực sự là 1 QUYẾT ĐỊNH duyệt/từ chối MỚI — tức
    // moderation_status gửi lên phải KHÁC trạng thái hiện tại. Trình soạn bài (Flutter) luôn gửi
    // kèm moderation_status hiện tại trong MỌI lần lưu (kể cả chỉ sửa nội dung/danh mục, không hề
    // đổi quyết định duyệt) — nếu không có điều kiện "thực sự đổi" này, 1 bài đã approved/rejected
    // từ trước sẽ khiến MỌI lần lưu tiếp theo bị 2 guard này chặn nhầm, kể cả lưu bình thường lẫn
    // luồng "Gửi tới TBT duyệt luôn" (BTV được giao sửa theo yêu cầu — chính là ca bị chặn nhầm
    // nghiêm trọng nhất, vì luồng đó CHỈ hoạt động khi đang có RevisionRequest active).
    const decidingModeration =
      ['approved', 'rejected'].includes(update.moderation_status) &&
      update.moderation_status !== existing.moderation_status;

    // Bài nhạy cảm/đã chuyển cấp thì mọi quyết định duyệt/từ chối phải qua Thư ký tòa soạn/TBT —
    // áp lại đúng rule đã có ở /moderation/:id/approve và /reject, tránh né tránh qua route này.
    if (
      decidingModeration &&
      requiresChiefApproval(existing) &&
      !isTopTierRole(req.user.role)
    ) {
      return res.status(403).json({
        error: 'Bài viết nhạy cảm hoặc đã chuyển cấp — cần Thư ký tòa soạn/Tổng biên tập quyết định',
        code: 'CHIEF_APPROVAL_REQUIRED',
      });
    }
    // Đang có RevisionRequest chưa đóng (open/submitted) — chặn duyệt/từ chối qua route sửa chung
    // này y hệt /moderation/:id/approve|reject, tránh né tránh guard bằng cách sửa moderation_status
    // trực tiếp từ trình soạn bài. Áp cho MỌI role kể cả admin/chief_editor — đây không phải rào
    // phân quyền mà là ràng buộc nghiệp vụ (đừng quyết định trong lúc người khác đang sửa dở).
    if (decidingModeration) {
      const activeRevision = await RevisionRequest.exists({
        article_id: String(req.params.id),
        status: { $in: ['open', 'submitted'] },
      });
      if (activeRevision) {
        return res.status(409).json({
          error: 'Bài đang chờ Biên tập viên sửa theo yêu cầu đã giao — huỷ yêu cầu chỉnh sửa trước khi duyệt/từ chối',
          code: 'REVISION_REQUEST_ACTIVE',
        });
      }
    }

    // Bài đã xuất bản mà sửa nội dung phải đi kèm ghi chú đính chính — không sửa âm thầm
    const isPublished = existing.moderation_status === 'approved';
    const contentChanged = ['title', 'summary', 'content'].some(
      (key) => update[key] !== undefined && update[key] !== existing[key]
    );

    let correctionNote = '';
    if (isPublished && contentChanged) {
      correctionNote = String(req.body.correctionNote || '').trim();
      if (!correctionNote) {
        return res.status(400).json({ error: 'Cần ghi chú đính chính khi sửa bài đã xuất bản' });
      }
    }

    const pushOps = {};
    if (contentChanged) {
      const editedAt = new Date();
      // Nhật ký chỉnh sửa nội bộ — ghi cho MỌI lần đổi nội dung, bất kể bài đã xuất bản hay chưa.
      // Lưu cả previous_content (không chỉ title/summary) để dựng lại được toàn văn bản cũ. Kèm
      // note khi có (bài đã xuất bản, bắt buộc đính chính) để màn Lịch sử phiên bản đọc trực tiếp
      // tại đây, không cần đối chiếu chéo sang correction_history theo timestamp.
      pushOps.edit_history = {
        $each: [{
          previous_title: existing.title,
          previous_summary: existing.summary,
          previous_content: existing.content,
          edited_at: editedAt,
          edited_by: req.user?._id,
          note: correctionNote || undefined,
        }],
        $slice: -20,
      };
      if (isPublished) {
        pushOps.correction_history = {
          $each: [{
            note: correctionNote,
            previous_title: existing.title,
            previous_summary: existing.summary,
            previous_content: existing.content,
            corrected_at: editedAt,
            corrected_by: req.user?._id,
          }],
          // Trước đây không giới hạn — bài bị đính chính lặp nhiều lần có thể phình tài liệu vô hạn.
          $slice: -50,
        };
        update.last_corrected_at = editedAt;
      }
    }
    if (Object.keys(pushOps).length > 0) update.$push = pushOps;

    const { $push, ...setFields } = update;
    const mongoUpdate = $push ? { $set: setFields, $push } : setFields;

    const article = await Article.findByIdAndUpdate(req.params.id, mongoUpdate, { new: true });
    if (req.body.triggerNlp === true) {
      await CrawlQueue.findOneAndUpdate(
        { article_id: article._id },
        { article_id: article._id, url: article.url, source: article.source, status: 'pending', priority: 1, retries: 0, updatedAt: new Date() },
        { upsert: true, new: true }
      ).catch(() => {});
    }
    await log(req, isPublished && contentChanged ? 'article.correct' : 'article.update', 'Article', req.params.id, setFields);
    res.json({ success: true, article });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi cập nhật bài viết' });
  }
});

module.exports = router;
