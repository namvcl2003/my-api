// utils/searchSettings.js
//
// Cache trong bộ nhớ cho SystemSettings.search — cùng khuôn mẫu utils/moderationRules.js
// (sensitiveKeywordsCache/nlpConfidenceThresholdCache): nạp lúc server khởi động (server.js) và
// nạp lại mỗi khi admin lưu Cài đặt hệ thống (routes/admin/settings.js PUT /settings). Dùng cache
// thay vì query DB mỗi lần vì GET /api/articles/search/semantic là route công khai, tần suất gọi
// cao — không muốn thêm 1 round-trip MongoDB vào mỗi lượt tìm kiếm chỉ để đọc 1 setting ít đổi.

const VALID_MODELS = ['bkai', 'aiteamvn'];
const DEFAULT_SEMANTIC_EMBEDDING_MODEL = 'bkai';

let semanticEmbeddingModelCache = DEFAULT_SEMANTIC_EMBEDDING_MODEL;

async function refreshSearchSettingsCache() {
  try {
    const SystemSettings = require('../models/SystemSettings');
    const settings = await SystemSettings.findOne({ key: 'main' }).lean();
    const configured = settings?.search?.semanticEmbeddingModel;
    semanticEmbeddingModelCache = VALID_MODELS.includes(configured)
      ? configured
      : DEFAULT_SEMANTIC_EMBEDDING_MODEL;
  } catch (err) {
    console.error('Refresh search settings cache failed:', err.message);
  }
}

function getSemanticEmbeddingModel() {
  return semanticEmbeddingModelCache;
}

module.exports = {
  VALID_MODELS,
  DEFAULT_SEMANTIC_EMBEDDING_MODEL,
  refreshSearchSettingsCache,
  getSemanticEmbeddingModel,
};
