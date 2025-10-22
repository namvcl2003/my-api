// scripts/seed-database.js - Script tạo dữ liệu mẫu
require('dotenv').config();
const mongoose = require('mongoose');
const Article = require('../models/Article');

const sampleArticles = [
  {
    _id: 'sample1',
    url: 'https://dantri.com.vn/xa-hoi/tin-tuc-moi-nhat.htm',
    source: 'dantri',
    title: 'Tin tức thời sự trong nước và quốc tế',
    summary: 'Cập nhật những tin tức mới nhất về tình hình chính trị, xã hội...',
    content: 'Nội dung chi tiết về các sự kiện thời sự quan trọng diễn ra trong ngày. Bao gồm các phân tích chuyên sâu và góc nhìn đa chiều về các vấn đề xã hội đang được quan tâm...',
    author: 'Phóng viên Dân Trí',
    publish_date: new Date().toISOString().substring(0, 19).replace('T', ' '),
    category: 'Xã hội',
    tags: ['thời sự', 'tin tức', 'xã hội'],
    image_url: 'https://example.com/image1.jpg',
    view_count: '1523',
    crawl_timestamp: new Date().toISOString().substring(0, 19).replace('T', ' ')
  },
  {
    _id: 'sample2',
    url: 'https://vnexpress.net/kinh-te/chung-khoan.html',
    source: 'vnexpress',
    title: 'Thị trường chứng khoán biến động mạnh trong phiên giao dịch',
    summary: 'VN-Index giảm điểm do áp lực bán mạnh từ khối ngoại',
    content: 'Thị trường chứng khoán Việt Nam ghi nhận phiên giao dịch với nhiều biến động. Các cổ phiếu ngân hàng và bất động sản chịu áp lực bán lớn...',
    author: 'Phóng viên Kinh tế',
    publish_date: new Date(Date.now() - 2*60*60*1000).toISOString().substring(0, 19).replace('T', ' '),
    category: 'Kinh doanh',
    tags: ['chứng khoán', 'kinh tế', 'tài chính', 'VN-Index'],
    image_url: 'https://example.com/image2.jpg',
    view_count: '2341',
    crawl_timestamp: new Date().toISOString().substring(0, 19).replace('T', ' ')
  },
  {
    _id: 'sample3',
    url: 'https://dantri.com.vn/cong-nghe/ai-phat-trien.htm',
    source: 'dantri',
    title: 'Công nghệ AI và Machine Learning phát triển mạnh tại Việt Nam',
    summary: 'Các startup công nghệ Việt Nam đầu tư mạnh vào nghiên cứu AI',
    content: 'Ngành công nghệ thông tin Việt Nam đang chứng kiến sự bùng nổ của trí tuệ nhân tạo. Nhiều công ty khởi nghiệp đã phát triển các sản phẩm AI ứng dụng trong y tế, giáo dục và thương mại điện tử...',
    author: 'Chuyên gia Công nghệ',
    publish_date: new Date(Date.now() - 5*60*60*1000).toISOString().substring(0, 19).replace('T', ' '),
    category: 'Công nghệ',
    tags: ['AI', 'machine learning', 'công nghệ', 'startup'],
    image_url: 'https://example.com/image3.jpg',
    view_count: '1876',
    crawl_timestamp: new Date().toISOString().substring(0, 19).replace('T', ' ')
  },
  {
    _id: 'sample4',
    url: 'https://vnexpress.net/the-thao/bong-da-viet-nam.html',
    source: 'vnexpress',
    title: 'Đội tuyển bóng đá Việt Nam chuẩn bị cho giải đấu quan trọng',
    summary: 'HLV công bố danh sách tập trung 30 cầu thủ',
    content: 'Đội tuyển bóng đá quốc gia Việt Nam đang trong quá trình chuẩn bị cho trận đấu quan trọng sắp tới. Huấn luyện viên đã triệu tập 30 cầu thủ xuất sắc nhất để tập trung...',
    author: 'Phóng viên Thể thao',
    publish_date: new Date(Date.now() - 10*60*60*1000).toISOString().substring(0, 19).replace('T', ' '),
    category: 'Thể thao',
    tags: ['bóng đá', 'đội tuyển', 'thể thao'],
    image_url: 'https://example.com/image4.jpg',
    view_count: '3421',
    crawl_timestamp: new Date().toISOString().substring(0, 19).replace('T', ' ')
  },
  {
    _id: 'sample5',
    url: 'https://dantri.com.vn/suc-khoe/nghien-cuu-y-hoc.htm',
    source: 'dantri',
    title: 'Phát hiện phương pháp điều trị mới cho các bệnh lý phức tạp',
    summary: 'Nghiên cứu của các nhà khoa học Việt Nam đạt đột phá quan trọng',
    content: 'Một nhóm nghiên cứu tại Đại học Y Hà Nội đã phát hiện phương pháp điều trị mới có hiệu quả cao. Nghiên cứu đã được công bố trên tạp chí y học quốc tế uy tín...',
    author: 'Bác sĩ Nguyễn Văn A',
    publish_date: new Date(Date.now() - 24*60*60*1000).toISOString().substring(0, 19).replace('T', ' '),
    category: 'Sức khỏe',
    tags: ['y tế', 'nghiên cứu', 'sức khỏe', 'khoa học'],
    image_url: 'https://example.com/image5.jpg',
    view_count: '2156',
    crawl_timestamp: new Date().toISOString().substring(0, 19).replace('T', ' ')
  }
];

async function seedDatabase() {
  try {
    console.log('🔗 Đang kết nối MongoDB...');
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✅ Kết nối thành công!\n');

    console.log('🗑️ Xóa dữ liệu cũ...');
    await Article.deleteMany({});
    
    console.log('📝 Tạo dữ liệu mẫu...');
    const result = await Article.insertMany(sampleArticles);
    console.log(`✅ Đã tạo ${result.length} bài viết mẫu\n`);

    const stats = await Article.getStats();
    console.log('📊 Thống kê:');
    console.log(`   Tổng bài viết: ${stats.totalArticles}`);
    console.log(`   Categories: ${Object.keys(stats.categoryBreakdown).length}`);
    console.log(`   Sources: ${Object.keys(stats.sourceBreakdown).length}`);
    
    console.log('\n✅ Hoàn thành! API đã sẵn sàng với dữ liệu mẫu.');
    
  } catch (error) {
    console.error('❌ Lỗi:', error.message);
  } finally {
    await mongoose.connection.close();
  }
}

if (require.main === module) {
  seedDatabase();
}

module.exports = seedDatabase;