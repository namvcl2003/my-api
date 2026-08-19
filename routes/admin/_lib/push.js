// routes/admin/_lib/push.js — gửi FCM cho 1 audience, dùng chung bởi domain homepage (breaking
// news) và notifications (broadcast/gửi thông báo đã lên lịch). Xây trên
// services/pushNotificationService.js (nơi đã chuẩn hoá audience resolution + tôn trọng
// preferences.notifications.pushEnabled cho mọi nơi gửi push trong hệ thống).
const {
  resolveAudienceUsers,
  uniqueTokensFromUsers,
  sendPushBatches,
} = require('../../../services/pushNotificationService');

async function sendPushToAudience({ audience, audienceValue, title, body, type, articleId, imageUrl, category, notifId }) {
  const users = await resolveAudienceUsers(audience, audienceValue);
  const tokens = uniqueTokensFromUsers(users);
  const targetCount = users.length;

  const fcmData = { type: type || 'update', notifId: notifId ? notifId.toString() : '' };
  if (articleId) fcmData.articleId = articleId;
  if (imageUrl) fcmData.imageUrl = imageUrl;
  if (category) fcmData.category = category;
  await sendPushBatches({
    tokens,
    notification: { title, body, ...(imageUrl ? { imageUrl } : {}) },
    data: fcmData,
  });

  // Trả kèm userIds đã lọc theo audience — người gọi cần lưu vào targetUsers của
  // AdminNotification, nếu không thông báo audience='role'/'category'/... vẫn hiện trong
  // Inbox cho MỌI người dùng (query /inbox coi targetUsers rỗng = broadcast cho tất cả).
  return { targetCount, userIds: users.map((u) => u._id) };
}

module.exports = { sendPushToAudience };
