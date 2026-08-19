// scripts/export-category-corrections.js
//
// Xuất hàng chờ category_corrections (xem models/CategoryCorrection.js — ghi tự động mỗi khi
// BTV sửa lại category mà AI đã gán sai, ở routes/admin/articles.js PUT /articles/:id) ra file
// JSONL cùng schema {text, label, ...} với scripts/export-category-dataset.js — dùng trực tiếp
// làm dữ liệu fine-tune bổ sung cho ml/train_phobert_category.py, hoặc gộp chung với dataset
// crawl gốc để train lại từ đầu.
//
// Mặc định chỉ lấy bản ghi CHƯA từng export (usedForRetraining: false), rồi đánh dấu đã dùng —
// chạy lại nhiều lần không bị lấy trùng dữ liệu cũ. Dùng --include-used để xuất lại toàn bộ
// (vd. muốn build lại dataset từ đầu).
//
// Chạy: node scripts/export-category-corrections.js [--output data/category_corrections.jsonl] [--include-used] [--dry-run]

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const CategoryCorrection = require('../models/CategoryCorrection');

const parseArgs = () => {
  const args = process.argv.slice(2);
  const options = {
    output: 'data/category_corrections.jsonl',
    includeUsed: false,
    dryRun: false,
  };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--output') options.output = args[++i];
    else if (args[i] === '--include-used') options.includeUsed = true;
    else if (args[i] === '--dry-run') options.dryRun = true;
  }
  return options;
};

const main = async () => {
  const options = parseArgs();
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');
  await mongoose.connect(process.env.MONGODB_URI);

  const filter = options.includeUsed ? {} : { usedForRetraining: false };
  const corrections = await CategoryCorrection.find(filter).sort({ createdAt: 1 }).lean();

  const byLabel = {};
  const rows = corrections.map((c) => {
    byLabel[c.correctedCategory] = (byLabel[c.correctedCategory] || 0) + 1;
    return {
      text: c.text,
      label: c.correctedCategory,
      article_id: c.articleId,
      predicted_category: c.predictedCategory,
      classification_method: c.classificationMethod,
      correction_id: c._id.toString(),
      corrected_at: c.createdAt,
    };
  });

  console.log(`Xuất ${rows.length} bản ghi sửa lỗi phân loại${options.dryRun ? ' (dry-run)' : ''}`);
  console.log('- theo nhãn đúng (label):', JSON.stringify(byLabel));

  if (!options.dryRun) {
    fs.mkdirSync(path.dirname(options.output), { recursive: true });
    fs.writeFileSync(
      options.output,
      rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''),
      'utf8'
    );
    console.log(`- đã ghi ra ${options.output}`);

    if (!options.includeUsed && corrections.length) {
      await CategoryCorrection.updateMany(
        { _id: { $in: corrections.map((c) => c._id) } },
        { $set: { usedForRetraining: true } }
      );
      console.log(`- đã đánh dấu ${corrections.length} bản ghi là đã export (usedForRetraining: true)`);
    }
  }

  await mongoose.disconnect();
};

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exit(1);
});
