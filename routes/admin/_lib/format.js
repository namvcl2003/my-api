// routes/admin/_lib/format.js — helper định dạng ngày giờ/số liệu dùng chung giữa nhiều domain
// admin (trước đây định nghĩa nội bộ trong routes/admin.js, dời ra đây khi tách domain).
//
// Lưu ý: relativeTime() và relativeTimeVi() là 2 bản gần giống nhau (khác chút về ngưỡng hiển thị
// và ký hiệu khi thiếu ngày) — giữ nguyên cả 2 khi dời (không gộp) để không đổi hành vi ngoài ý
// muốn của các domain đang dùng riêng từng bản; có thể hợp nhất sau nếu cần.

function localDateTimeString(date) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

function localDateString(date) {
  if (!date) return '--';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleDateString('vi-VN');
}

function localDateTimeVi(date) {
  if (!date) return '--';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function relativeTimeVi(date) {
  if (!date) return '';
  const diffMs = Date.now() - date.getTime();
  const minutes = Math.max(0, Math.floor(diffMs / (1000 * 60)));
  if (minutes < 1) return 'vừa xong';
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} giờ trước`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} ngày trước`;
  return date.toLocaleDateString('vi-VN');
}

function relativeTime(date) {
  if (!date) return '—';
  const diff = Date.now() - new Date(date).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'Vừa xong';
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} giờ trước`;
  return `${Math.floor(hours / 24)} ngày trước`;
}

function sourceDisplayName(source) {
  return {
    dantri: 'Dân Trí',
    vnexpress: 'VnExpress',
    vietnamnet: 'Vietnamnet',
    tuoitre: 'Tuổi Trẻ',
    thanhnien: 'Thanh Niên',
  }[source] || source || 'unknown';
}

// Map hiển thị nguồn khác (rộng hơn) dùng riêng cho domain Reports — không hợp nhất với
// sourceDisplayName() ở trên để giữ đúng hành vi hiện tại của từng domain khi dời.
const SOURCE_DISPLAY = {
  vnexpress: 'VnExpress', tuoitre: 'Tuổi Trẻ', thanhnien: 'Thanh Niên',
  dantri: 'Dân Trí', vietnamnet: 'VietnamNet', zingnews: 'Zing News',
  baomoi: 'Báo Mới', laodong: 'Lao Động', nhandan: 'Nhân Dân',
};

function periodDays(period) {
  return { week: 7, month: 30, quarter: 90, year: 365 }[period] || 7;
}

function pct(part, total) {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : 0;
}

function normalizeDays(value, fallback = 7) {
  const days = parseInt(value, 10);
  if (!Number.isFinite(days)) return fallback;
  return Math.max(1, Math.min(90, days));
}

function articleDateFilter(since) {
  return {
    $or: [
      { discovered_at: { $gte: since } },
      { published_at: { $gte: since } },
      { createdAt: { $gte: since } },
      { crawl_timestamp: { $gte: localDateTimeString(since) } },
    ],
  };
}

function distributionMap(rows, fallbackKey = 'unknown') {
  return Object.fromEntries(rows.map(row => [row._id || fallbackKey, row.count]));
}

function clampNumber(value, fallback, min, max) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, numeric));
}

module.exports = {
  localDateTimeString,
  localDateString,
  localDateTimeVi,
  relativeTime,
  relativeTimeVi,
  sourceDisplayName,
  SOURCE_DISPLAY,
  periodDays,
  pct,
  normalizeDays,
  articleDateFilter,
  distributionMap,
  clampNumber,
};
