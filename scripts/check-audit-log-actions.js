// scripts/check-audit-log-actions.js
// Guard chống tái diễn lỗi đã tìm thấy trong audit: log(req, action, ...) truyền action string
// không có trong enum của models/AuditLog.js — Mongoose validation fail, nhưng utils/auditLog.js
// (trước đây là routes/admin.js) nuốt lỗi bằng catch(_){}, nên bản ghi biến mất hoàn toàn, không
// ai biết. ~1/3 audit action từng bị rớt kiểu này trước khi phát hiện.
//
// Quét mọi lời gọi log(req, ...) trong route files, đối chiếu chuỗi action với enum thật, fail
// (exit 1) nếu có chuỗi không khớp. Không cần kết nối MongoDB — chỉ đọc schema định nghĩa tĩnh.
//
// Chạy: node scripts/check-audit-log-actions.js

const fs = require('fs');
const path = require('path');
const AuditLog = require('../models/AuditLog');

const ROOT = path.join(__dirname, '..');
const enumValues = new Set(AuditLog.schema.path('action').enumValues);

function collectJsFiles(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
}

function resolveTargets() {
  const targets = [];
  // routes/admin.js (monolith, trước khi tách domain) hoặc routes/admin/ (sau khi tách) — hỗ trợ
  // cả 2 trạng thái vì guard này chạy xuyên suốt quá trình tách dần từng domain.
  const adminMonolith = path.join(ROOT, 'routes/admin.js');
  const adminDir = path.join(ROOT, 'routes/admin');
  if (fs.existsSync(adminMonolith) && fs.statSync(adminMonolith).isFile()) {
    targets.push(adminMonolith);
  }
  if (fs.existsSync(adminDir) && fs.statSync(adminDir).isDirectory()) {
    collectJsFiles(adminDir, targets);
  }
  for (const rel of ['routes/articles.js', 'routes/images.js']) {
    const full = path.join(ROOT, rel);
    if (fs.existsSync(full)) targets.push(full);
  }
  return targets;
}

let hasError = false;

function verify(action, file, line) {
  if (!enumValues.has(action)) {
    hasError = true;
    console.error(`  ✗ ${file}:${line} — action "${action}" KHÔNG có trong AuditLog enum`);
  }
}

// expr là phần đối số thứ 2 của log(req, <expr>, ...) — có thể là literal đơn, ternary 2 nhánh,
// hoặc template literal có interpolation (chỉ kiểm tra được tiền tố tĩnh trong trường hợp này).
function checkExpr(expr, file, line) {
  const literal = expr.match(/^['"]([\w.]+)['"]$/);
  if (literal) {
    verify(literal[1], file, line);
    return;
  }

  const ternary = expr.match(/\?\s*['"]([\w.]+)['"]\s*:\s*['"]([\w.]+)['"]$/);
  if (ternary) {
    verify(ternary[1], file, line);
    verify(ternary[2], file, line);
    return;
  }

  const templatePrefix = expr.match(/^`([\w.]*)\$\{/);
  if (templatePrefix) {
    const prefix = templatePrefix[1];
    const matchesSomething = [...enumValues].some((v) => v.startsWith(prefix));
    if (!matchesSomething) {
      hasError = true;
      console.error(
        `  ✗ ${file}:${line} — không có action nào trong enum bắt đầu bằng "${prefix}" (dynamic: ${expr})`
      );
    }
    return;
  }

  console.warn(`  ? ${file}:${line} — không parse được biểu thức action, bỏ qua thủ công: ${expr}`);
}

function scanFile(fullPath) {
  const content = fs.readFileSync(fullPath, 'utf8');
  const relPath = path.relative(ROOT, fullPath);
  // Non-greedy tới cặp dấu-phẩy-rồi-dấu-nháy tiếp theo — đủ cho các dạng gọi log() thực tế trong
  // codebase (literal / ternary / template literal), không phải parser JS đầy đủ.
  const callRegex = /log\(\s*req\s*,\s*([\s\S]*?),\s*['"`]/g;
  let match;
  while ((match = callRegex.exec(content))) {
    const lineNum = content.slice(0, match.index).split('\n').length;
    checkExpr(match[1].trim(), relPath, lineNum);
  }
}

const targets = resolveTargets();
if (targets.length === 0) {
  console.error('[check-audit-log-actions] Không tìm thấy file route nào để quét.');
  process.exit(1);
}

for (const file of targets) scanFile(file);

if (hasError) {
  console.error(
    '\n[check-audit-log-actions] THẤT BẠI — có action string không khớp AuditLog enum, sẽ bị nuốt lỗi im lặng khi ghi audit log.'
  );
  process.exit(1);
} else {
  console.log(`[check-audit-log-actions] OK — đã quét ${targets.length} file, mọi action string đều khớp AuditLog enum.`);
  process.exit(0);
}
