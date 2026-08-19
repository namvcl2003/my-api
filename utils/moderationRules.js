// utils/moderationRules.js
//
// Logic duyệt phân tầng dùng chung giữa routes/admin.js (luồng biên tập nội bộ) và
// routes/articles.js (route công khai cũ) — tách ra 1 nguồn chân lý duy nhất để tránh
// đúng lớp bug đã gặp nhiều lần trong dự án: nhiều route cùng sửa moderation_status
// nhưng chỉ 1 vài route được gắn đúng guard nghiệp vụ.

const ESCALATED_REASON = 'Cần quản lý cấp cao xem xét';

// Danh sách mặc định — dùng khi cache chưa nạp được từ DB (khởi động lần đầu/lỗi kết nối), PHẢI
// khớp SystemSettings.contentFilters.sensitiveKeywords default để hành vi nhất quán.
// Đã bỏ 'an ninh'/'ngân sách'/'tai nạn'/'cháy'/'nhập viện'/'lừa đảo' — đo trên 2000 bài đang chờ
// duyệt thì 6 từ này chiếm phần lớn số lần match (an ninh: 430, ngân sách: 162, tai nạn: 155,
// cháy: 145, nhập viện: 103, lừa đảo: 87 lượt) vì đều là từ rất phổ biến trong tin thời sự bình
// thường, không thực sự "nhạy cảm" — khiến 64.8% bài bị đẩy lên cần duyệt cấp cao dù không đáng.
// Admin có thể tự tinh chỉnh thêm qua Cài đặt hệ thống (contentFilters.sensitiveKeywords).
const DEFAULT_SENSITIVE_KEYWORDS = [
  'tử vong', 'dịch bệnh', 'giết', 'án mạng', 'bắt giữ', 'khởi tố',
  'tham nhũng', 'chiến tranh', 'bạo lực', 'tự tử',
];

// Cache trong bộ nhớ thay vì hardcode — nạp lúc server khởi động (server.js) và nạp lại mỗi khi
// admin lưu Cài đặt hệ thống (routes/admin.js PUT /settings). Dùng cache thay vì query DB mỗi
// lần gọi vì detectSensitiveKeywords()/requiresChiefApproval() được gọi đồng bộ ở hàng chục nơi
// (filter/map trên danh sách bài viết) — không muốn đổi toàn bộ thành async chỉ để đọc 1 setting.
let sensitiveKeywordsCache = DEFAULT_SENSITIVE_KEYWORDS;

// Ngưỡng NLP confidence dùng để tự động ép bài "độ tin cậy phân loại thấp" vào diện cần duyệt cấp
// cao (xem chiefApprovalReason bên dưới) — cùng cache module-level, cùng nhịp refresh với
// sensitiveKeywordsCache (khởi động server + mỗi lần lưu Cài đặt hệ thống), khớp đúng
// SystemSettings.thresholds.nlpConfidence thay vì tạo thêm 1 cơ chế cache song song.
let nlpConfidenceThresholdCache = 0.8;

async function refreshSensitiveKeywordsCache() {
  try {
    const SystemSettings = require('../models/SystemSettings');
    const settings = await SystemSettings.findOne({ key: 'main' }).lean();
    const configured = settings?.contentFilters?.sensitiveKeywords;
    sensitiveKeywordsCache = Array.isArray(configured) && configured.length > 0
      ? configured
      : DEFAULT_SENSITIVE_KEYWORDS;
    const configuredThreshold = Number(settings?.thresholds?.nlpConfidence);
    nlpConfidenceThresholdCache = Number.isFinite(configuredThreshold) ? configuredThreshold : 0.8;
  } catch (err) {
    console.error('Refresh sensitive keywords cache failed:', err.message);
  }
}

function getSensitiveTitleRegex() {
  return sensitiveKeywordsCache
    .map((kw) => String(kw).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
}

function detectSensitiveKeywords(article) {
  const text = `${article.title || ''} ${article.summary || ''} ${article.ai_summary || ''} ${article.content || ''}`.toLowerCase();
  return sensitiveKeywordsCache
    .filter((keyword) => text.includes(keyword.toLowerCase()))
    .slice(0, 6);
}

// Trước đây (2024) cứ khớp từ khoá nhạy cảm là tự động khoá cấp cao — đo trên dữ liệu thật lúc đó
// thì danh sách từ khoá quá rộng khiến 64.8% hàng chờ bị khoá, nên đã đổi thành chỉ khoá khi BTV
// CHỦ ĐỘNG chuyển cấp. Từ đó danh sách từ khoá đã được rút gọn nhiều (bỏ 6 từ quá phổ biến như
// 'an ninh'/'tai nạn'/'cháy'...) — đo lại trên 7 ngày gần nhất chỉ còn ~19% bài khớp, nên theo yêu
// cầu nghiệp vụ mới (BTV duyệt bài đạt chuẩn, bài nhạy cảm bắt buộc qua TKTS/TBT) bật lại việc tự
// khoá cấp cao khi khớp từ khoá nhạy cảm, song song với case BTV chủ động chuyển cấp như trước.
//
// 'low_confidence' (bài NLP phân loại độ tin cậy thấp) khoá cấp cao theo đúng cùng cơ chế —
// KHÔNG chỉ ẩn khỏi hàng đợi của BTV (xem roleFilter ở routes/admin/moderation.js's GET
// /moderation) mà còn chặn cứng ở đây, vì mọi nơi gọi requiresChiefApproval()/
// chiefApprovalReason() (approve, reject, PUT /articles/:id) đều tự động thừa hưởng nhánh này —
// không phải sửa từng call site, tránh BTV lách qua bằng đường khác (vd. tự mở bài trong trình
// soạn rồi tự đặt moderation_status='approved').
function chiefApprovalReason(article) {
  if (!article) return null;
  if (article.moderation_reason === ESCALATED_REASON) return 'escalated';
  if (detectSensitiveKeywords(article).length > 0) return 'sensitive';
  const confidence = Number(article.classification_confidence ?? 1);
  if (confidence < nlpConfidenceThresholdCache) return 'low_confidence';
  return null;
}

function requiresChiefApproval(article) {
  return chiefApprovalReason(article) !== null;
}

// Khác detectSensitiveKeywords (chỉ ép leo cấp duyệt, bài vẫn có thể được duyệt) — bài khớp
// blacklist bị từ chối thẳng, không bao giờ vào hàng chờ. Danh sách lấy từ
// SystemSettings.contentFilters.blacklistKeywords (quản trị viên tự cấu hình), không hardcode.
function detectBlacklistedKeywords(article, blacklist) {
  if (!Array.isArray(blacklist) || blacklist.length === 0) return [];
  const text = `${article.title || ''} ${article.summary || ''} ${article.ai_summary || ''} ${article.content || ''}`.toLowerCase();
  return blacklist
    .map((kw) => String(kw || '').trim().toLowerCase())
    .filter((kw) => kw.length > 0 && text.includes(kw));
}

module.exports = {
  ESCALATED_REASON,
  getSensitiveTitleRegex,
  refreshSensitiveKeywordsCache,
  detectSensitiveKeywords,
  chiefApprovalReason,
  requiresChiefApproval,
  detectBlacklistedKeywords,
};
