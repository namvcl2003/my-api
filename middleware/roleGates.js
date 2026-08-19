// middleware/roleGates.js — 3 tier phân quyền dùng chung cho mọi route admin (trước đây định
// nghĩa lặp lại 4 lần với 2 tên gọi khác nhau cho cùng 1 mảng role: `adminOnly` trong admin.js,
// `editorOnly` trong articles.js và images.js). Đổi tên khớp với các hàm phía Flutter
// (lib/utils/admin_permissions.dart: canAccessAdmin/hasChiefEditorAccess/hasSystemAdminAccess) —
// tên cũ `adminOnly` từng gây hiểu lầm vì đây lại là gate LỎNG nhất (3 role), còn `superAdmin`
// mới là gate chặt nhất (chỉ admin).

const { authMiddleware, checkRole } = require('./auth');

// Mọi nhân sự toà soạn — khớp canAccessAdmin() phía Flutter.
const staffAccess = [
  authMiddleware,
  checkRole('admin', 'editor_in_chief', 'chief_editor', 'moderator'),
];

// Thư ký toà soạn (TKTS) trở lên — khớp hasChiefEditorAccess() phía Flutter. Duyệt cấp cao: bài
// nhạy cảm hoặc đã bị chuyển cấp chỉ nhóm này mới được quyết định. editor_in_chief (TBT) luôn có
// mọi quyền của chief_editor trở xuống.
const chiefEditorAccess = [authMiddleware, checkRole('admin', 'editor_in_chief', 'chief_editor')];

// Chỉ Tổng biên tập (TBT) — quyết định cuối cùng việc gỡ bài/đính chính, đúng nguyên tắc trách
// nhiệm pháp lý trong đặc tả nghiệp vụ (mục 5.5: "Quyết định phương án — Tổng biên tập").
const editorInChiefAccess = [authMiddleware, checkRole('admin', 'editor_in_chief')];

// Chỉ quản trị hệ thống — khớp hasSystemAdminAccess() phía Flutter.
const systemAdminAccess = [authMiddleware, checkRole('admin')];

module.exports = {
  staffAccess,
  chiefEditorAccess,
  editorInChiefAccess,
  systemAdminAccess,
};
