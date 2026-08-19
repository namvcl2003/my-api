// routes/admin/_lib/settings.js — đọc/ghi SystemSettings.main dùng chung bởi nhiều domain (không
// chỉ domain settings/systemAlerts — homepage/breaking-news, moderation, sources, crawler control,
// notifications đều cần đọc ngưỡng/cấu hình từ đây).
const SystemSettings = require('../../../models/SystemSettings');
const { log } = require('../../../utils/auditLog');

async function getSettings() {
  return SystemSettings.findOneAndUpdate(
    { key: 'main' },
    { $setOnInsert: { key: 'main' } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

// Ghi 1 patch dot-path vào SystemSettings.main + audit log — dùng chung cho các route tự viết
// $set/findOneAndUpdate trực tiếp (PUT /settings, PUT /system-alerts/config) để tên audit action
// không bị lệch nhau tuỳ đi đường nào. Không gộp PUT /crawler/schedule vào đây: route đó ghi qua
// crawlerScheduler.updateConfig() (service layer, tự kèm side-effect reload lịch chạy) — kéo write
// đó ra khỏi service để dùng chung helper này sẽ đảo ngược hướng phụ thuộc route→service, rủi ro
// hơn giá trị mang lại cho phần fix này.
async function applySettingsPatch(req, dotPathUpdate, action, details) {
  await SystemSettings.findOneAndUpdate({ key: 'main' }, { $set: dotPathUpdate }, { upsert: true });
  await log(req, action, 'SystemSettings', 'main', details);
}

module.exports = { getSettings, applySettingsPatch };
