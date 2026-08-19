// routes/admin/_lib/categoryBackfill.js — logic gán Article.category_id cho các bài còn thiếu,
// dùng chung bởi cả route POST /admin/categories/backfill (đồng bộ 1-click) LẪN script CLI
// scripts/backfill-article-category-refs.js — tránh lặp lại cùng logic 2 nơi rồi lệch nhau dần
// (đúng lớp lỗi "2 đường ghi, 1 bên bị quên" mà đợt audit Giai đoạn 1 đã sửa cho AuditLog).
const Article = require('../../../models/Article');
const Category = require('../../../models/Category');

async function backfillArticleCategoryRefs() {
  const categories = await Category.find({}).select('_id name').lean();
  const categoryIdByName = new Map(categories.map((c) => [c.name, c._id]));

  // Đảo ngược CATEGORY_ALIASES (vd. 'Kinh doanh' → 'Kinh tế') để tra nhãn thô do crawler/NLP gắn
  // về đúng Category chuẩn hoá — xem giải thích gốc ở models/Article.js, CATEGORY_ALIASES.
  const aliasToCanonical = {};
  for (const [canonical, aliases] of Object.entries(Article.CATEGORY_ALIASES || {})) {
    for (const alias of aliases) aliasToCanonical[alias] = canonical;
  }

  const articles = await Article.find({ category_id: { $exists: false } })
    .select('_id category')
    .lean();

  let matched = 0;
  const unmatchedCategories = new Set();
  const ops = [];
  for (const article of articles) {
    const raw = article.category;
    const canonicalName = categoryIdByName.has(raw) ? raw : aliasToCanonical[raw];
    const categoryId = canonicalName ? categoryIdByName.get(canonicalName) : undefined;
    if (categoryId) {
      ops.push({
        updateOne: { filter: { _id: article._id }, update: { $set: { category_id: categoryId } } },
      });
      matched += 1;
    } else if (raw) {
      unmatchedCategories.add(raw);
    }
  }
  if (ops.length) await Article.bulkWrite(ops, { ordered: false });

  return {
    scanned: articles.length,
    matched,
    unmatched: articles.length - matched,
    unmatchedCategories: Array.from(unmatchedCategories),
  };
}

module.exports = { backfillArticleCategoryRefs };
