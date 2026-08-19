// services/pushNotificationService.js — audience resolution + FCM sending dùng chung cho MỌI nơi
// gửi push (admin broadcast, breaking news, thông báo lên lịch, digest tin mới). Trước đây mỗi
// nơi (routes/admin.js, server.js, notificationDigestService.js) tự viết lại y hệt logic này nên
// dễ lệch nhau — ví dụ preferences.notifications.pushEnabled chỉ được tôn trọng ở digest, còn admin
// broadcast/thông báo lên lịch thì bỏ qua, khiến user đã tắt push trong Cài đặt vẫn nhận thông báo.

const { initFirebase } = require('../config/firebase');
const User = require('../models/User');

let firebaseAdmin = null;

function getMessaging() {
  if (!firebaseAdmin) firebaseAdmin = initFirebase();
  try {
    return firebaseAdmin ? require('firebase-admin').messaging() : null;
  } catch (_) {
    return null;
  }
}

// Nguồn chân lý duy nhất cho danh sách role hợp lệ — tránh lặp lại mảng role rời rạc dễ lệch
// dần (trước đây buildAudienceQuery() tự liệt kê ['admin','moderator','chief_editor','user'],
// thiếu hẳn 'editor_in_chief' — TBT bị bỏ sót nếu chọn gửi thông báo riêng cho nhóm này).
function validRoles() {
  return require('../models/User').schema.path('role').enumValues;
}

// Query không bao giờ khớp document nào — dùng khi audience='category'/'role' nhưng thiếu giá
// trị cụ thể hoặc giá trị không hợp lệ. Cố ý KHÔNG fallback về "mọi user" (hành vi cũ) vì im
// lặng gửi rộng hơn dự định còn nguy hiểm hơn nhiều so với gửi thiếu — gửi thiếu thì retry được,
// gửi nhầm cho người không liên quan thì không thu hồi lại được.
const NEVER_MATCH_QUERY = { _id: { $in: [] } };

function buildAudienceQuery(audience, audienceValue) {
  const query = { isActive: { $ne: false }, locked: { $ne: true } };
  if (audience === 'role') {
    if (audienceValue && validRoles().includes(audienceValue)) {
      query.role = audienceValue;
    } else {
      return NEVER_MATCH_QUERY;
    }
  } else if (audience === 'category') {
    // Đúng danh mục user đã chọn quan tâm (preferences.favoriteCategories, đặt qua PUT
    // /api/auth/preferences) — tôn trọng thêm cờ tắt thông báo riêng cho từng danh mục nếu user
    // đã tắt (preferences.notifications.categories[category] === false).
    if (audienceValue) {
      query['preferences.favoriteCategories'] = audienceValue;
      query[`preferences.notifications.categories.${audienceValue}`] = { $ne: false };
    } else {
      return NEVER_MATCH_QUERY;
    }
  } else if (audience === 'active') {
    query['stats.lastActiveAt'] = {
      $gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
    };
  } else if (audience === 'inactive') {
    query.$or = [
      { 'stats.lastActiveAt': { $lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
      { 'stats.lastActiveAt': { $exists: false } },
    ];
  } else if (audience === 'premium') {
    // Cùng công thức "còn hiệu lực Premium" đang dùng ở routes/auth.js — isPremium=true VÀ
    // (không có hạn hoặc hạn còn ở tương lai).
    query.isPremium = true;
    query.$or = [
      { premiumExpiresAt: null },
      { premiumExpiresAt: { $gt: new Date() } },
    ];
  }
  return query;
}

async function resolveAudienceUsers(audience, audienceValue) {
  return User.find(buildAudienceQuery(audience, audienceValue))
    .select('_id fcmTokens preferences.notifications')
    .lean();
}

// Có nên gửi push cho user này không — tôn trọng cờ tắt push trong Cài đặt (mặc định bật nếu
// chưa từng set), và tất nhiên phải có ít nhất 1 token còn đăng ký.
function canReceivePush(user) {
  const settings = user.preferences?.notifications || {};
  if (settings.pushEnabled === false) return false;
  return Array.isArray(user.fcmTokens) && user.fcmTokens.length > 0;
}

function uniqueTokensFromUsers(users) {
  return [...new Set(
    users
      .filter(canReceivePush)
      .flatMap((u) => (u.fcmTokens || []).map((t) => t.token))
      .filter(Boolean)
  )];
}

// FCM tự báo token nào chắc chắn chết (app đã gỡ, hoặc chuỗi token không hợp lệ) qua mã lỗi này —
// khác các lỗi khác (quota, payload sai...) vốn không liên quan gì tới bản thân cái token.
const STALE_TOKEN_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

// Gỡ token chết khỏi MỌI User đang giữ nó — không cần biết trước token thuộc user nào vì $pull
// tự khớp theo giá trị token trong mảng fcmTokens.
async function pruneStaleTokens(tokens) {
  if (!tokens || tokens.length === 0) return;
  try {
    await User.updateMany(
      { 'fcmTokens.token': { $in: tokens } },
      { $pull: { fcmTokens: { token: { $in: tokens } } } }
    );
  } catch (err) {
    console.error('Prune stale FCM tokens error:', err.message);
  }
}

async function sendPushBatches({ tokens, notification, data }) {
  if (!tokens || tokens.length === 0) {
    return { attempted: 0, success: 0, failure: 0, skipped: false, pruned: 0 };
  }
  const messaging = getMessaging();
  if (!messaging) {
    return { attempted: tokens.length, success: 0, failure: 0, skipped: true, pruned: 0 };
  }

  let success = 0;
  let failure = 0;
  const staleTokens = [];
  for (let i = 0; i < tokens.length; i += 500) {
    const batch = tokens.slice(i, i + 500);
    try {
      const result = await messaging.sendEachForMulticast({ tokens: batch, notification, data });
      success += result.successCount || 0;
      failure += result.failureCount || 0;
      result.responses.forEach((response, idx) => {
        if (!response.success && STALE_TOKEN_ERROR_CODES.has(response.error?.code)) {
          staleTokens.push(batch[idx]);
        }
      });
    } catch (err) {
      failure += batch.length;
      console.error('FCM batch error:', err.message);
    }
  }
  await pruneStaleTokens(staleTokens);
  return { attempted: tokens.length, success, failure, skipped: false, pruned: staleTokens.length };
}

module.exports = {
  getMessaging,
  buildAudienceQuery,
  resolveAudienceUsers,
  canReceivePush,
  uniqueTokensFromUsers,
  sendPushBatches,
};
