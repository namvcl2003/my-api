// routes/admin/moderation.js — Hàng đợi kiểm duyệt bài viết (/moderation/*) + danh sách nhân sự
// (/staff). Tách từ routes/admin.js. Fix đi kèm: cụm action lớn nhất bị vỡ trong toàn bộ audit —
// 'article.unpublish', 'article.republish', 'article.schedule', 'article.cancel_schedule',
// 'article.assign', 'article.unassign' trước đây KHÔNG có trong enum AuditLog (nuốt lỗi im lặng)
// — đã bổ sung ở Giai đoạn 1 §A3.
//
// Phân quyền: approve/reject dùng staffAccess (BTV tự quyết được bài đạt chuẩn; bài nhạy cảm hoặc
// đã chuyển cấp — requiresChiefApproval — bắt buộc TKTS/TBT/Admin), escalate dùng staffAccess
// nhưng tự chặn nội bộ nếu người gọi đã là chief_editor/editor_in_chief (không có "cấp cao hơn" để
// chuyển lên). unpublish/republish dùng editorInChiefAccess (chỉ TBT/Admin — quyết định cuối cùng,
// chịu trách nhiệm pháp lý). schedule/cancel-schedule/assign/unassign dùng chiefEditorAccess (TKTS
// trở lên — vận hành hàng ngày).
//
// Mọi bài crawl về đều phải qua hàng đợi này — không còn bước tự động duyệt sau NLP (xem
// services/crawlerManager.js, đã bỏ autoApproveEligibleArticles). baseFilter dưới đây vì vậy gom
// TẤT CẢ bài chưa từng được quyết định (approved/rejected/unpublished/scheduled/draft), không chỉ
// nhóm nhạy cảm/điểm chất lượng thấp như trước.
const express = require('express');
const router = express.Router();

const Article = require('../../models/Article');
const User = require('../../models/User');
const AdminNotification = require('../../models/AdminNotification');
const RevisionRequest = require('../../models/RevisionRequest');
const {
  staffAccess,
  chiefEditorAccess,
  editorInChiefAccess,
} = require('../../middleware/roleGates');
const { log } = require('../../utils/auditLog');
const { sourceDisplayName, relativeTimeVi } = require('./_lib/format');
const { getSettings } = require('./_lib/settings');
const {
  ESCALATED_REASON,
  getSensitiveTitleRegex,
  requiresChiefApproval,
  chiefApprovalReason,
  detectSensitiveKeywords,
} = require('../../utils/moderationRules');

// TKTS/TBT/Admin — duyệt được cả bài đạt chuẩn lẫn bài cần duyệt cấp cao. moderator (BTV) thì
// KHÔNG, xem giải thích ở GET /moderation bên dưới.
const CHIEF_TIER_ROLES = ['admin', 'editor_in_chief', 'chief_editor'];

// Điều kiện "bài chưa từng được quyết định" — dùng chung giữa baseFilter (liệt kê hàng đợi, xem GET
// /moderation) và approve/reject (compare-and-swap trong findOneAndUpdate). Trước đây approve/reject
// ghi thẳng bằng findByIdAndUpdate không kiểm tra moderation_status hiện tại, nên staffAccess
// (moderator, quyền thấp nhất) gọi thẳng approve lên 1 bài đang 'unpublished' (đã bị TBT gỡ vì lý do
// pháp lý, chỉ editorInChiefAccess mới được /republish) vẫn thành công — bỏ qua hoàn toàn phân
// quyền của /republish. Tương tự reject có thể gỡ 1 bài đang 'approved' khỏi trang công khai mà
// không cần lý do/quyền như /unpublish yêu cầu. Dùng cùng điều kiện với baseFilter cũng đóng luôn
// race condition (2 admin approve/reject cùng lúc 1 bài — người ghi sau sẽ nhận 409 vì bài không
// còn khớp điều kiện "chưa quyết định" nữa).
function undecidedOrFilter() {
  return [
    { moderation_status: 'pending' },
    {
      moderation_status: { $nin: ['approved', 'rejected', 'unpublished', 'scheduled', 'draft'] },
      moderated_at: { $exists: false },
    },
  ];
}

// Dùng ở cả GET /moderation (ẩn khỏi danh sách) lẫn approve/reject (khoá cứng, phòng trường hợp
// gọi thẳng API bỏ qua danh sách) — 1 bài đang có RevisionRequest chưa đóng thì KHÔNG ai được
// duyệt/từ chối trực tiếp nữa, kể cả TBT vừa tạo yêu cầu đó, tới khi yêu cầu đóng lại.
async function hasActiveRevisionRequest(articleId) {
  const active = await RevisionRequest.exists({
    article_id: String(articleId),
    status: { $in: ['open', 'submitted'] },
  });
  return !!active;
}

function normalizeQualityThreshold(value, fallback) {
  const numeric = Number(value ?? fallback);
  if (!Number.isFinite(numeric)) return fallback;
  return numeric <= 10 ? numeric * 10 : numeric;
}

function parseArticleDate(article) {
  const raw = article.published_at || article.discovered_at || article.crawl_timestamp || article.publish_date;
  if (!raw) return null;
  const date = raw instanceof Date ? raw : new Date(String(raw).replace(' ', 'T'));
  return Number.isNaN(date.getTime()) ? null : date;
}

function moderationSourceReliability(source) {
  return {
    vnexpress: 94,
    tuoitre: 90,
    thanhnien: 86,
    vietnamnet: 84,
    dantri: 82,
  }[source] || 70;
}

function buildModerationTags(article, thresholds) {
  const tags = [];
  const qualityScore = Number(article.quality_score || 0);
  const confidence = Number(article.classification_confidence ?? 1);

  if (requiresChiefApproval(article)) tags.push('Cần duyệt cấp cao');
  if (article.moderation_status === 'pending') tags.push('Chờ duyệt');
  if (qualityScore > 0 && qualityScore < thresholds.autoThreshold) tags.push('Quality thấp');
  if (confidence < thresholds.nlpConfidence) tags.push('NLP confidence thấp');
  if (['partial', 'failed'].includes(article.crawl_status)) tags.push(`Crawl ${article.crawl_status}`);
  if (article.summary_status === 'failed') tags.push('Tóm tắt lỗi');
  if (!article.image_url) tags.push('Thiếu ảnh');
  if (detectSensitiveKeywords(article).length > 0) tags.push('Nội dung nhạy cảm');
  if (article.is_manual) tags.push('Bài thủ công');

  return [...new Set(tags)].slice(0, 5);
}

function moderationPriority(article, tags, thresholds) {
  const score = Number(article.quality_score || 0);
  const confidence = Number(article.classification_confidence ?? 1);
  if (
    article.moderation_status === 'pending' ||
    article.crawl_status === 'failed' ||
    score < thresholds.modThreshold ||
    confidence < thresholds.nlpConfidence ||
    tags.includes('Nội dung nhạy cảm')
  ) {
    return 'high';
  }
  if (score < thresholds.autoThreshold || article.crawl_status === 'partial' || tags.length > 0) {
    return 'medium';
  }
  return 'normal';
}

function moderationPayload(article, thresholds) {
  const sensitiveKeywords = detectSensitiveKeywords(article);
  const tags = buildModerationTags(article, thresholds);
  const authorName =
    article.author ||
    article.submitted_by?.name ||
    article.submitted_by?.email ||
    article.created_by?.name ||
    article.created_by?.email ||
    'Nguồn crawl';

  return {
    ...article,
    sourceDisplayName: sourceDisplayName(article.source),
    time: relativeTimeVi(parseArticleDate(article)),
    priority: moderationPriority(article, tags, thresholds),
    tags,
    quality_score: Math.round(Number(article.quality_score || 0)),
    sourceReliability: moderationSourceReliability(article.source),
    sensitiveKeywords,
    imageCheck: article.image_url ? 'Không phát hiện vấn đề' : 'Thiếu ảnh đại diện',
    authorName,
    requiresChiefApproval: requiresChiefApproval(article),
    // 'escalated' (BTV chủ động chuyển cấp) | 'sensitive' (tự động phát hiện từ khoá nhạy cảm) |
    // null — Flutter dùng để hiển thị đúng thông điệp/nút hành động cho từng lý do.
    chiefApprovalReason: chiefApprovalReason(article),
  };
}

// GET /api/admin/moderation
router.get('/moderation', staffAccess, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = parseInt(req.query.limit) || 20;
    const skip = (page - 1) * limit;

    const settings = await getSettings();
    const modThreshold = normalizeQualityThreshold(settings.thresholds?.moderationThreshold, 40);
    const autoThreshold = normalizeQualityThreshold(settings.thresholds?.minQualityScore, 70);
    // Khớp NLP_CONFIDENCE_THRESHOLD trong crawler/nlp_worker.py (0.8) — dưới ngưỡng này bài đã bị
    // giữ moderation_status='pending' ngay từ lúc NLP, nên tag "NLP confidence thấp" ở đây cũng
    // cần dùng chung ngưỡng để không lệch với lý do thật article đang nằm trong hàng đợi.
    const nlpConfidence = Math.max(0, Math.min(1, Number(settings.thresholds?.nlpConfidence ?? 0.8)));

    // Bài đang có 1 RevisionRequest CHƯA đóng (open/submitted — xem models/RevisionRequest.js) là
    // việc đang dở dang của BTV theo đúng yêu cầu của TBT qua "Chuyển công việc"/"Công việc của
    // tôi" — ẩn hẳn khỏi hàng đợi Kiểm duyệt (không chỉ khoá nút) trong lúc đó, kể cả với chính
    // TBT vừa giao việc, để tránh duyệt/từ chối/giao lại nhầm trong khi BTV còn đang sửa. Bài tự
    // quay lại hàng đợi ngay khi yêu cầu đóng (approved/cancelled) mà vẫn còn ở trạng thái pending.
    const activeRevisionArticleIds = await RevisionRequest.find({
      status: { $in: ['open', 'submitted'] },
    }).distinct('article_id');

    const baseFilter = {
      // 1. Explicitly marked for review (user-submitted, hoặc bài BTV tự soạn gửi duyệt)
      // 2. TẤT CẢ bài crawl chưa từng được ai quyết định — không còn lọc theo từ khoá nhạy cảm/
      // điểm chất lượng nữa (trước đây chỉ 2 nhóm này mới bắt buộc vào hàng chờ, phần còn lại bị
      // autoApproveEligibleArticles() tự duyệt sau NLP). Giờ mọi bài crawl đều phải qua đây.
      // 'draft' loại trừ tường minh: bài nháp BTV tự soạn chưa gửi duyệt không thuộc hàng chờ này.
      // Cùng điều kiện dùng để khoá compare-and-swap ở approve/reject, xem undecidedOrFilter().
      $or: undecidedOrFilter(),
      _id: { $nin: activeRevisionArticleIds },
    };

    // BTV (moderator) và TKTS/TBT/Admin xử lý 2 loại bài khác nhau — không dùng chung 1 hàng đợi
    // nữa. BTV chỉ thấy bài "đạt chuẩn" (không khớp từ khoá nhạy cảm, chưa từng bị chuyển cấp, độ
    // tin cậy phân loại AI đủ cao); bài cần duyệt cấp cao (chiefApprovalReason() khác null) CHỈ
    // hiện cho TKTS/TBT/Admin — trước đây BTV vẫn thấy các bài này trong hàng đợi (chỉ bị khoá nút
    // Duyệt/Từ chối), gây khó hiểu vì sao có bài không thao tác được. Escalate vẫn hoạt động bình
    // thường: bài BTV tự chuyển cấp sẽ biến mất khỏi hàng đợi của họ ngay lần tải lại kế tiếp, y
    // hệt cảm giác "đã chuyển lên cấp trên".
    const isChiefTier = CHIEF_TIER_ROLES.includes(req.user.role);
    let roleFilter = baseFilter;
    if (!isChiefTier) {
      const sensitiveRx = getSensitiveTitleRegex();
      const notSensitive = sensitiveRx
        ? {
            $nor: [
              { title: { $regex: sensitiveRx, $options: 'i' } },
              { summary: { $regex: sensitiveRx, $options: 'i' } },
              { ai_summary: { $regex: sensitiveRx, $options: 'i' } },
              { content: { $regex: sensitiveRx, $options: 'i' } },
            ],
          }
        : {};
      // Khớp đúng nhánh 'low_confidence' mới thêm ở chiefApprovalReason() (utils/moderationRules.js)
      // — bài thiếu classification_confidence (vd. bài thủ công) coi như đạt (không có gì để nghi ngờ).
      const notLowConfidence = {
        $or: [
          { classification_confidence: { $exists: false } },
          { classification_confidence: null },
          { classification_confidence: { $gte: nlpConfidence } },
        ],
      };
      roleFilter = {
        $and: [
          baseFilter,
          { moderation_reason: { $ne: ESCALATED_REASON } },
          notSensitive,
          notLowConfidence,
        ],
      };
    }

    const filter = roleFilter;

    const today = new Date(); today.setHours(0, 0, 0, 0);
    const [articles, total, approvedToday, rejectedToday] = await Promise.all([
      Article.find(filter).sort({ crawl_timestamp: -1 }).skip(skip).limit(limit)
        .select('_id title url source category quality_score crawl_timestamp publish_date published_at discovered_at image_url summary ai_summary content moderation_status moderation_reason moderation_note is_manual author created_by submitted_by submitted_at moderated_by moderated_at classification_confidence classification_method crawl_status nlp_status summary_status')
        .populate('created_by submitted_by moderated_by', 'name email role')
        .lean(),
      Article.countDocuments(filter),
      Article.countDocuments({ moderation_status: 'approved', moderated_at: { $gte: today } }),
      Article.countDocuments({ moderation_status: 'rejected', moderated_at: { $gte: today } }),
    ]);
    const thresholds = { modThreshold, autoThreshold, nlpConfidence };

    res.json({
      articles: articles.map((article) => moderationPayload(article, thresholds)),
      total, page, hasMore: page * limit < total,
      stats: { pending: total, approvedToday, rejectedToday },
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy hàng đợi kiểm duyệt', message: err.message });
  }
});

// POST /api/admin/moderation/:id/approve
router.post('/moderation/:id/approve', staffAccess, async (req, res) => {
  try {
    const article = await Article.findById(req.params.id)
      .select('title summary ai_summary content moderation_reason');
    if (!article) return res.status(404).json({ error: 'Không tìm thấy bài viết' });

    if (requiresChiefApproval(article) && !CHIEF_TIER_ROLES.includes(req.user.role)) {
      return res.status(403).json({
        error: 'Bài viết nhạy cảm hoặc đã chuyển cấp — cần Thư ký tòa soạn/Tổng biên tập duyệt',
        code: 'CHIEF_APPROVAL_REQUIRED',
      });
    }
    if (await hasActiveRevisionRequest(req.params.id)) {
      return res.status(409).json({
        error: 'Bài đang chờ Biên tập viên sửa theo yêu cầu đã giao — huỷ yêu cầu chỉnh sửa trước khi duyệt',
        code: 'REVISION_REQUEST_ACTIVE',
      });
    }

    const { note } = req.body;
    const updated = await Article.findOneAndUpdate(
      { _id: req.params.id, $or: undecidedOrFilter() },
      {
        moderation_status: 'approved',
        moderation_note: note,
        moderation_reason: '',
        moderated_at: new Date(),
        moderated_by: req.user?._id,
      },
      { new: true }
    );
    if (!updated) {
      return res.status(409).json({
        error: 'Bài viết đã có quyết định kiểm duyệt khác (đã duyệt/từ chối/gỡ/lên lịch) — tải lại hàng đợi',
        code: 'ALREADY_DECIDED',
      });
    }
    await log(req, 'article.approve', 'Article', req.params.id, { note });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi duyệt bài' });
  }
});

// POST /api/admin/moderation/:id/reject
router.post('/moderation/:id/reject', staffAccess, async (req, res) => {
  try {
    const article = await Article.findById(req.params.id)
      .select('title summary ai_summary content moderation_reason');
    if (!article) return res.status(404).json({ error: 'Không tìm thấy bài viết' });

    if (requiresChiefApproval(article) && !CHIEF_TIER_ROLES.includes(req.user.role)) {
      return res.status(403).json({
        error: 'Bài viết nhạy cảm hoặc đã chuyển cấp — cần Thư ký tòa soạn/Tổng biên tập quyết định',
        code: 'CHIEF_APPROVAL_REQUIRED',
      });
    }
    if (await hasActiveRevisionRequest(req.params.id)) {
      return res.status(409).json({
        error: 'Bài đang chờ Biên tập viên sửa theo yêu cầu đã giao — huỷ yêu cầu chỉnh sửa trước khi từ chối',
        code: 'REVISION_REQUEST_ACTIVE',
      });
    }

    const { reason } = req.body;
    if (!reason) return res.status(400).json({ error: 'Cần lý do từ chối' });
    const updated = await Article.findOneAndUpdate(
      { _id: req.params.id, $or: undecidedOrFilter() },
      {
        moderation_status: 'rejected',
        moderation_reason: reason,
        moderated_at: new Date(),
        moderated_by: req.user?._id,
      },
      { new: true }
    );
    if (!updated) {
      return res.status(409).json({
        error: 'Bài viết đã có quyết định kiểm duyệt khác (đã duyệt/từ chối/gỡ/lên lịch) — tải lại hàng đợi',
        code: 'ALREADY_DECIDED',
      });
    }
    await log(req, 'article.reject', 'Article', req.params.id, { reason });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi từ chối bài' });
  }
});

// POST /api/admin/moderation/:id/escalate — chỉ BTV (moderator) mới cần "chuyển cấp": chief_editor
// và admin đã đứng đầu chuỗi duyệt (chiefEditorAccess), tự duyệt/từ chối trực tiếp được luôn, không
// có ai "cấp cao hơn" để chuyển lên nữa — cho phép họ tự bấm sẽ vô nghĩa (chuyển cho chính mình).
router.post('/moderation/:id/escalate', staffAccess, async (req, res) => {
  try {
    if (CHIEF_TIER_ROLES.includes(req.user.role)) {
      return res.status(403).json({
        error: 'Bạn đã có toàn quyền duyệt/từ chối bài này trực tiếp, không cần chuyển cấp',
      });
    }

    const note = String(req.body?.note || '').trim();
    if (!note) {
      return res.status(400).json({ error: 'Cần nhập lý do chuyển cấp duyệt' });
    }

    const article = await Article.findByIdAndUpdate(
      req.params.id,
      {
        moderation_status: 'pending',
        moderation_reason: 'Cần quản lý cấp cao xem xét',
        moderation_note: note,
        moderated_at: new Date(),
        moderated_by: req.user?._id,
      },
      { new: true }
    ).select('_id title moderation_status moderation_reason moderation_note moderated_at');

    if (!article) return res.status(404).json({ error: 'Không tìm thấy bài viết' });

    // Trước đây escalate chỉ đổi 1 label — TKTS/TBT/Admin không hề được báo, vẫn phải tự thấy bài
    // đó trong hàng chờ chung như mọi bài khác. Giờ tạo hẳn 1 thông báo in-app nhắm đúng
    // CHIEF_TIER_ROLES qua targetUsers (không phải audience='all' — đây là kênh nội bộ cho
    // nhân sự toà soạn, không phải kênh gửi độc giả/FCM).
    const staff = await User.find({
      role: { $in: CHIEF_TIER_ROLES },
      isActive: { $ne: false },
    }).select('_id');
    const targetUsers = staff.map((u) => u._id);

    let notifiedCount = 0;
    if (targetUsers.length > 0) {
      const notif = await AdminNotification.create({
        title: `[Chuyển cấp duyệt] ${article.title}`,
        body: note,
        type: 'escalation',
        audience: 'role',
        status: 'sent',
        sentAt: new Date(),
        articleId: article._id,
        targetUsers,
        targetCount: targetUsers.length,
        meta: { escalatedBy: req.user?.name || req.user?.email || '', note },
        createdBy: req.user?._id,
      });
      notifiedCount = notif.targetCount;
    }

    await log(req, 'article.escalate', 'Article', req.params.id, { note, notifiedCount });
    res.json({ success: true, article, notifiedCount });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi chuyển cấp kiểm duyệt', message: err.message });
  }
});

// POST /api/admin/moderation/:id/unpublish — gỡ bài đã xuất bản (khác reject: bài từng công khai).
// editorInChiefAccess (không phải chiefEditorAccess) — chỉ Tổng biên tập/Admin mới quyết định
// cuối cùng việc gỡ bài, đúng nguyên tắc trách nhiệm pháp lý trong đặc tả nghiệp vụ (mục 5.5).
router.post('/moderation/:id/unpublish', editorInChiefAccess, async (req, res) => {
  try {
    const { reason } = req.body;
    if (!reason || !String(reason).trim()) {
      return res.status(400).json({ error: 'Cần lý do gỡ bài' });
    }
    const article = await Article.findOne({ _id: req.params.id, moderation_status: 'approved' });
    if (!article) {
      return res.status(404).json({ error: 'Không tìm thấy bài viết đã xuất bản để gỡ' });
    }
    article.moderation_status = 'unpublished';
    article.retraction_reason = String(reason).trim();
    article.retracted_at = new Date();
    article.retracted_by = req.user?._id;
    await article.save();

    await log(req, 'article.unpublish', 'Article', req.params.id, { reason });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi gỡ bài viết', message: err.message });
  }
});

// POST /api/admin/moderation/:id/republish — khôi phục bài đã bị gỡ (cùng cấp quyền với gỡ bài).
router.post('/moderation/:id/republish', editorInChiefAccess, async (req, res) => {
  try {
    const article = await Article.findOne({ _id: req.params.id, moderation_status: 'unpublished' });
    if (!article) {
      return res.status(404).json({ error: 'Không tìm thấy bài viết đã gỡ để khôi phục' });
    }
    article.moderation_status = 'approved';
    article.retraction_reason = undefined;
    article.retracted_at = null;
    article.retracted_by = undefined;
    article.moderated_at = new Date();
    article.moderated_by = req.user?._id;
    await article.save();

    await log(req, 'article.republish', 'Article', req.params.id, {});
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi khôi phục bài viết', message: err.message });
  }
});

// POST /api/admin/moderation/:id/schedule — lên lịch xuất bản tại một thời điểm trong tương lai
router.post('/moderation/:id/schedule', chiefEditorAccess, async (req, res) => {
  try {
    const { publishAt } = req.body;
    const publishDate = new Date(publishAt);
    if (!publishAt || Number.isNaN(publishDate.getTime())) {
      return res.status(400).json({ error: 'Thời điểm xuất bản không hợp lệ' });
    }
    if (publishDate.getTime() <= Date.now()) {
      return res.status(400).json({ error: 'Thời điểm xuất bản phải ở trong tương lai' });
    }

    const article = await Article.findOneAndUpdate(
      { _id: req.params.id, moderation_status: { $ne: 'unpublished' } },
      {
        moderation_status: 'scheduled',
        scheduled_publish_at: publishDate,
        moderated_at: new Date(),
        moderated_by: req.user?._id,
      },
      { new: true }
    );
    if (!article) return res.status(404).json({ error: 'Không tìm thấy bài viết' });

    await log(req, 'article.schedule', 'Article', req.params.id, { publishAt: publishDate });
    res.json({ success: true, article });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lên lịch xuất bản', message: err.message });
  }
});

// POST /api/admin/moderation/:id/cancel-schedule — hủy lịch, đưa về hàng đợi chờ duyệt
router.post('/moderation/:id/cancel-schedule', chiefEditorAccess, async (req, res) => {
  try {
    const article = await Article.findOneAndUpdate(
      { _id: req.params.id, moderation_status: 'scheduled' },
      {
        moderation_status: 'pending',
        scheduled_publish_at: null,
      },
      { new: true }
    );
    if (!article) return res.status(404).json({ error: 'Không tìm thấy bài viết đã lên lịch' });

    await log(req, 'article.cancel_schedule', 'Article', req.params.id, {});
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi hủy lịch xuất bản', message: err.message });
  }
});

// GET /api/admin/staff — danh sách nhân sự tòa soạn để giao việc qua "Công việc của tôi" (xem
// routes/admin/revisionRequests.js) — không phải superAdmin nên không dùng /users. Chỉ moderator/
// chief_editor — TKTS/TBT/Admin là người GIAO việc, không phải người NHẬN việc.
//
// Trước đây còn có POST /moderation/:id/assign|unassign — cơ chế "Giao việc" đơn giản gắn thẳng
// vào Article (assigned_to/assigned_by/assignment_note), sống trong hàng đợi Kiểm duyệt, không có
// tiến độ/lịch sử. Đã BỎ HẲN theo yêu cầu nghiệp vụ: mọi việc giao cho BTV giờ đi qua "Công việc
// của tôi" (RevisionRequest) — có hạn chót, có tiến độ thật (open/submitted/approved), TBT xem
// được cả những gì đã giao lẫn đã xử lý. Không còn 2 cơ chế giao việc rải rác 2 nơi nữa.
router.get('/staff', chiefEditorAccess, async (req, res) => {
  try {
    const staff = await User.find({ role: { $in: ['moderator', 'chief_editor'] }, isActive: { $ne: false } })
      .select('name email role')
      .sort({ name: 1 })
      .lean();
    res.json({ staff });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi lấy danh sách nhân sự', message: err.message });
  }
});

module.exports = router;
