// scripts/seed-demo-comments.js
//
// Sinh bình luận DEMO cho 1 lượng bài viết ngẫu nhiên — phục vụ xem thử màn quản lý bình luận
// (admin_comments_screen.dart / routes/admin/comments.js) hoạt động ra sao khi có dữ liệu thật
// đủ đa dạng (nhiều trạng thái, có báo cáo, có trả lời). Dùng userId của các tài khoản THẬT đã
// có sẵn trong hệ thống (không tạo user giả) để tên/avatar hiện đúng trong màn quản lý.
//
// Chạy: node scripts/seed-demo-comments.js [--articles 20] [--dry-run]

require('dotenv').config();

const mongoose = require('mongoose');
const Article = require('../models/Article');
const ArticleComment = require('../models/ArticleComment');
const User = require('../models/User');

const parseArgs = () => {
  const args = process.argv.slice(2);
  const options = { articles: 20, dryRun: false };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--articles') options.articles = parseInt(args[++i], 10);
    else if (args[i] === '--dry-run') options.dryRun = true;
  }
  return options;
};

const rand = (min, max) => Math.random() * (max - min) + min;
const randInt = (min, max) => Math.floor(rand(min, max + 1));
const chance = (p) => Math.random() < p;
const pick = (arr) => arr[randInt(0, arr.length - 1)];
const pickN = (arr, n) => [...arr].sort(() => Math.random() - 0.5).slice(0, Math.min(n, arr.length));

// Bình luận trung tính chung chung (không gắn cứng vào 1 category) — đủ đa dạng giọng điệu
// (khen/chê/hỏi/tranh luận) để màn kiểm duyệt có cái để thao tác thử, không chứa nội dung xúc
// phạm/thù ghét thật (chỉ mô phỏng mức "khó chịu/nghi ngờ" bình thường của bình luận thật).
const COMMENT_POOL = [
  'Bài viết hay, cảm ơn tác giả đã cập nhật kịp thời.',
  'Thông tin này có nguồn chính thức không ạ, hay chỉ là tin đồn?',
  'Đọc xong vẫn chưa rõ vấn đề chính, mong báo làm rõ hơn ở bài sau.',
  'Cái này ảnh hưởng trực tiếp đến khu vực tôi ở, rất đáng quan tâm.',
  'Tiêu đề giật gân quá, nội dung thì bình thường.',
  'Cảm ơn đã đưa tin, tôi đã chia sẻ cho người thân đọc.',
  'Không đồng ý với quan điểm trong bài, cần góc nhìn khách quan hơn.',
  'Ảnh minh họa không liên quan lắm đến nội dung bài viết.',
  'Mong tòa soạn cập nhật thêm diễn biến mới nhất của vụ việc.',
  'Bài phân tích khá sâu, đọc rất bổ ích.',
  'Số liệu trong bài lấy từ đâu vậy admin?',
  'Tin này tôi thấy y hệt 1 báo khác đăng hôm qua.',
  'Chờ mãi mới có báo đưa tin vụ này, cảm ơn ban biên tập.',
  'Câu chữ hơi lủng củng, nên biên tập lại cho mượt hơn.',
  'Quá đúng, tình trạng này diễn ra lâu rồi mà giờ mới được nói tới.',
  'Không biết thông tin có chính xác 100% không, nên kiểm chứng thêm.',
  'Ủng hộ cách đưa tin khách quan của bài viết này.',
  'Bài này nên có thêm ý kiến chuyên gia sẽ thuyết phục hơn.',
  'Cảm giác bài viết hơi thiên vị 1 phía.',
  'Đọc tin mà thấy buồn quá, mong mọi chuyện sớm ổn hơn.',
];

const REPLY_POOL = [
  'Đồng ý với bạn.',
  'Không hẳn vậy đâu, tôi thấy khác.',
  'Bạn có nguồn nào chứng minh không?',
  'Chuẩn luôn, tôi cũng nghĩ vậy.',
  'Cái này còn tùy góc nhìn mỗi người thôi.',
  'Cảm ơn bạn đã bổ sung thông tin.',
  'Hơi phiến diện à nha.',
  'Đúng rồi, tôi cũng gặp trường hợp tương tự.',
];

async function main() {
  const options = parseArgs();
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');
  await mongoose.connect(process.env.MONGODB_URI);

  const users = await User.find({}).select('_id name').lean();
  if (users.length === 0) throw new Error('Không có user thật nào trong DB để gán bình luận');

  const articles = await Article.aggregate([
    { $match: { moderation_status: 'approved' } },
    { $sample: { size: options.articles } },
    { $project: { _id: 1, title: 1 } },
  ]);

  const now = Date.now();
  const toInsert = [];
  const parentReplyBumps = new Map(); // parentId -> số reply cộng thêm

  for (const article of articles) {
    const commentCount = randInt(2, 8);
    const topLevelIds = [];

    for (let i = 0; i < commentCount; i += 1) {
      const isReply = topLevelIds.length > 0 && chance(0.3);
      const author = pick(users);
      const createdAt = new Date(now - rand(0, 21) * 24 * 60 * 60 * 1000);

      const statusRoll = Math.random();
      const status = statusRoll < 0.85 ? 'visible' : statusRoll < 0.95 ? 'hidden' : 'deleted';

      const hasReports = status === 'visible' && chance(0.15);
      const reportedBy = hasReports
        ? pickN(users.filter((u) => u._id.toString() !== author._id.toString()), randInt(1, 4))
            .map((u) => u._id)
        : [];

      const doc = {
        _id: new mongoose.Types.ObjectId(),
        articleId: article._id,
        userId: author._id,
        parentId: isReply ? pick(topLevelIds) : null,
        content: isReply ? pick(REPLY_POOL) : pick(COMMENT_POOL),
        status,
        likeCount: randInt(0, 25),
        replyCount: 0,
        reportCount: reportedBy.length,
        reportedBy,
        moderatedAt: status !== 'visible' ? new Date(createdAt.getTime() + randInt(1, 48) * 3600000) : null,
        moderatedBy: status !== 'visible' ? pick(users)._id : null,
        createdAt,
        updatedAt: createdAt,
      };

      if (!isReply) topLevelIds.push(doc._id);
      else parentReplyBumps.set(String(doc.parentId), (parentReplyBumps.get(String(doc.parentId)) || 0) + 1);

      toInsert.push(doc);
    }
  }

  console.log(`Sinh ${toInsert.length} bình luận demo cho ${articles.length} bài viết${options.dryRun ? ' (dry-run)' : ''}`);
  const byStatus = toInsert.reduce((acc, c) => { acc[c.status] = (acc[c.status] || 0) + 1; return acc; }, {});
  console.log('- theo trạng thái:', byStatus);
  console.log('- có báo cáo:', toInsert.filter((c) => c.reportCount > 0).length);
  console.log('- là trả lời:', toInsert.filter((c) => c.parentId).length);

  if (!options.dryRun) {
    await ArticleComment.insertMany(toInsert, { ordered: false });
    // Cập nhật replyCount cho các comment cha có trả lời
    const bulkOps = [...parentReplyBumps.entries()].map(([parentId, count]) => ({
      updateOne: { filter: { _id: parentId }, update: { $inc: { replyCount: count } } },
    }));
    if (bulkOps.length) await ArticleComment.bulkWrite(bulkOps);
    console.log(`- đã ghi vào article_comments (collection: ${ArticleComment.collection.name})`);
  }

  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exit(1);
});
