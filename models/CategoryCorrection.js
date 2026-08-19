// models/CategoryCorrection.js — Hàng chờ dữ liệu sửa lỗi phân loại: mỗi khi biên tập viên đổi
// category của 1 bài mà trước đó do AI (PhoBERT/bi-encoder/keyword) tự gán, lưu lại cặp
// (văn bản, nhãn AI đoán, nhãn đúng theo BTV) — đây chính là vòng lặp phản hồi (feedback loop)
// để định kỳ export ra tập dữ liệu fine-tune lại model, thay vì để lỗi phân loại lặp lại vô hạn
// mà không ai học được gì từ đó. Xem routes/admin/articles.js (nơi ghi) và
// scripts/export-category-corrections.js (nơi xuất ra JSONL cho train_phobert_category.py).
const mongoose = require('mongoose');

const categoryCorrectionSchema = new mongoose.Schema(
  {
    articleId: {
      type: String,
      required: true,
      index: true,
    },
    // Đúng văn bản mà classify() thật sự dùng (title + summary + content[:1200]) — xem
    // nlp_worker.py BiEncoderCategoryClassifier.classify()/NlpWorker.classify() — để dữ liệu
    // export ra khớp chính xác định dạng input lúc train/suy luận, không lệch nhau.
    text: {
      type: String,
      required: true,
    },
    predictedCategory: {
      type: String,
      required: true,
    },
    correctedCategory: {
      type: String,
      required: true,
    },
    // Vd "phobert:...", "bi_encoder:...", "fallback_keyword" — biết được lỗi đến từ model nào.
    classificationMethod: {
      type: String,
      default: '',
    },
    correctedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    // Đánh dấu đã được gộp vào 1 lần export dataset retrain — cho phép export nhiều lần mà
    // không lấy trùng lại dữ liệu cũ đã dùng.
    usedForRetraining: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  {
    timestamps: true,
    collection: 'category_corrections',
  }
);

categoryCorrectionSchema.index({ usedForRetraining: 1, createdAt: -1 });

module.exports = mongoose.model('CategoryCorrection', categoryCorrectionSchema);
