
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const compression = require('compression');
const morgan = require('morgan');
require('dotenv').config();
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./config/swagger');

const app = express();
const PORT = process.env.PORT || 3000;

// Import routes
const articlesRoutes = require('./routes/articles');
const categoriesRoutes = require('./routes/categories');
const sourcesRoutes = require('./routes/sources');
const statsRoutes = require('./routes/stats');
const healthRoutes = require('./routes/health');
const authRoutes = require('./routes/auth');
const bookmarksRoutes = require('./routes/bookmarks');
const readingHistoryRoutes = require('./routes/reading-history');
const reactionsRoutes = require('./routes/reactions');
const personalizationRoutes = require('./routes/personalization');

// ========== MIDDLEWARE ==========

// Security
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));

// CORS
app.use(cors({
  origin: process.env.NODE_ENV === 'production' 
    ? process.env.ALLOWED_ORIGINS?.split(',') 
    : '*',
  credentials: true
}));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 phút
  max: process.env.NODE_ENV === 'production' ? 100 : 1000,
  message: {
    error: 'Quá nhiều yêu cầu, vui lòng thử lại sau',
    code: 'RATE_LIMIT_EXCEEDED'
  },
  standardHeaders: true,
  legacyHeaders: false
});
app.use('/api', limiter);

// Body parsing
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Compression
app.use(compression());

// Logging
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('combined'));
}

// Request logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.url}`);
  next();
});

// ========== DATABASE CONNECTION ==========

const connectDB = async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });
    console.log('✅ Kết nối MongoDB thành công');
    
    // Tạo indexes
    const Article = require('./models/Article');
    await Article.createIndexes();
    console.log('✅ Database indexes đã được tạo');
    
  } catch (error) {
    console.error('❌ Lỗi kết nối MongoDB:', error.message);
    console.log('⚠️ Server sẽ tiếp tục chạy mà không có database');
  }
};

// MongoDB event handlers
mongoose.connection.on('error', (error) => {
  console.error('MongoDB error:', error);
});

mongoose.connection.on('disconnected', () => {
  console.warn('⚠️ MongoDB đã ngắt kết nối');
});

mongoose.connection.on('reconnected', () => {
  console.log('✅ MongoDB đã kết nối lại');
});

// ========== ROUTES ==========

// Root endpoint
app.get('/', (req, res) => {
  res.json({
    message: 'Vietnamese News Editorial API',
    version: '1.0.0',
    status: 'running',
    timestamp: new Date().toISOString(),
    documentation: `${req.protocol}://${req.get('host')}/api`,
    endpoints: {
      auth: '/api/auth',
      bookmarks: '/api/bookmarks',
      readingHistory: '/api/reading-history',
      reactions: '/api/reactions',
      personalization: '/api/personalization',
      articles: '/api/articles',
      categories: '/api/categories',
      sources: '/api/sources',
      stats: '/api/stats',
      health: '/api/health'
    }
  });
});

// API documentation
app.get('/api', (req, res) => {
  res.json({
    title: 'Vietnamese News Editorial API',
    version: '1.0.0',
    description: 'API cho ứng dụng tin tức Flutter',
    baseUrl: `${req.protocol}://${req.get('host')}/api`,
    endpoints: {
      'GET /articles': {
        description: 'Lấy danh sách bài viết',
        params: {
          page: 'Số trang (default: 1)',
          limit: 'Số bài viết mỗi trang (default: 20, max: 100)',
          category: 'Lọc theo chuyên mục',
          source: 'Lọc theo nguồn (dantri, vnexpress)',
          search: 'Tìm kiếm trong tiêu đề/nội dung',
          date: 'Lọc theo thời gian (today, week, month)'
        }
      },
      'GET /articles/:id': 'Lấy chi tiết bài viết',
      'GET /articles/search/:query': 'Tìm kiếm bài viết',
      'POST /articles': 'Tạo bài viết mới',
      'POST /articles/batch': 'Lấy nhiều bài viết theo IDs',
      'POST /articles/bulk': 'Tạo nhiều bài viết',
      'PUT /articles/:id': 'Cập nhật bài viết',
      'DELETE /articles/:id': 'Xóa bài viết',
      'GET /categories': 'Lấy danh sách chuyên mục',
      'GET /sources': 'Lấy danh sách nguồn tin',
      'GET /stats': 'Lấy thống kê',
      'GET /health': 'Kiểm tra trạng thái server',
      'POST /auth/register': 'Đăng ký tài khoản',
      'POST /auth/login': 'Đăng nhập',
      'POST /auth/refresh': 'Refresh token',
      'GET /auth/profile': 'Lấy thông tin user (yêu cầu auth)',
      'PUT /auth/profile': 'Cập nhật thông tin (yêu cầu auth)',
      'PUT /auth/preferences': 'Cập nhật preferences (yêu cầu auth)',
      'POST /auth/change-password': 'Đổi mật khẩu (yêu cầu auth)',
      'POST /auth/logout': 'Đăng xuất (yêu cầu auth)',
      'DELETE /auth/account': 'Xóa tài khoản (yêu cầu auth)',
      'GET /bookmarks': 'Lấy danh sách bookmarks (yêu cầu auth)',
      'POST /bookmarks': 'Thêm bookmark (yêu cầu auth)',
      'DELETE /bookmarks/:articleId': 'Xóa bookmark (yêu cầu auth)',
      'GET /reading-history': 'Lấy lịch sử đọc (yêu cầu auth)',
      'POST /reading-history': 'Tạo/cập nhật lịch sử đọc (yêu cầu auth)',
      'GET /reading-history/stats': 'Thống kê đọc (yêu cầu auth)',
      'GET /reading-history/recent': 'Bài đọc gần đây (yêu cầu auth)',
      'DELETE /reading-history/:articleId': 'Xóa lịch sử (yêu cầu auth)',
      'POST /reactions': 'Thêm/toggle reaction (yêu cầu auth)',
      'GET /reactions/article/:articleId': 'Lấy reactions của bài viết (yêu cầu auth)',
      'GET /reactions/user': 'Lấy reactions của user (yêu cầu auth)',
      'GET /reactions/stats': 'Thống kê reactions (yêu cầu auth)',
      'DELETE /reactions/:articleId': 'Xóa reactions (yêu cầu auth)',
      'GET /personalization/recommendations': 'Lấy đề xuất cá nhân hóa (yêu cầu auth)',
      'GET /personalization/interests': 'Lấy sở thích người dùng (yêu cầu auth)',
      'PUT /personalization/preferences': 'Cập nhật sở thích (yêu cầu auth)',
      'PUT /personalization/settings': 'Cập nhật cài đặt (yêu cầu auth)',
      'GET /personalization/trending': 'Lấy bài viết thịnh hành',
      'GET /personalization/similar/:articleId': 'Lấy bài viết tương tự',
      'POST /personalization/refresh': 'Làm mới sở thích (yêu cầu auth)',
      'GET /personalization/feed': 'Lấy bảng tin cá nhân hóa (yêu cầu auth)',
      'DELETE /personalization/reset': 'Xóa dữ liệu cá nhân hóa (yêu cầu auth)'
    }
  });
});

// API routes
app.use('/api/health', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/bookmarks', bookmarksRoutes);
app.use('/api/reading-history', readingHistoryRoutes);
app.use('/api/reactions', reactionsRoutes);
app.use('/api/personalization', personalizationRoutes);
app.use('/api/articles', articlesRoutes);
app.use('/api/categories', categoriesRoutes);
app.use('/api/sources', sourcesRoutes);
app.use('/api/stats', statsRoutes);

// ========== ERROR HANDLING ==========

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: 'Endpoint không tồn tại',
    message: `Route ${req.method} ${req.originalUrl} not found`,
    code: 'NOT_FOUND',
    availableEndpoints: [
      'GET /',
      'GET /api',
      'GET /api/health',
      'GET /api/articles',
      'GET /api/articles/:id',
      'GET /api/articles/search/:query',
      'GET /api/categories',
      'GET /api/sources',
      'GET /api/stats'
    ]
  });
});

// Global error handler
app.use((error, req, res, next) => {
  console.error('Global error:', error);
  
  // Mongoose validation error
  if (error.name === 'ValidationError') {
    return res.status(400).json({
      error: 'Dữ liệu không hợp lệ',
      details: Object.values(error.errors).map(err => err.message),
      code: 'VALIDATION_ERROR'
    });
  }
  
  // Mongoose cast error
  if (error.name === 'CastError') {
    return res.status(400).json({
      error: 'ID không hợp lệ',
      code: 'INVALID_ID'
    });
  }
  
  // MongoDB duplicate key error
  if (error.code === 11000) {
    return res.status(409).json({
      error: 'Dữ liệu đã tồn tại',
      code: 'DUPLICATE_KEY'
    });
  }
  
  // Default error
  res.status(error.status || 500).json({
    error: error.message || 'Lỗi máy chủ nội bộ',
    code: error.code || 'INTERNAL_SERVER_ERROR',
    ...(process.env.NODE_ENV === 'development' && { stack: error.stack })
  });
});

// ========== GRACEFUL SHUTDOWN ==========

const gracefulShutdown = (signal) => {
  console.log(`\n🔄 Nhận tín hiệu ${signal}, đang tắt server...`);
  
  server.close(() => {
    console.log('🔒 HTTP server đã đóng');
    
    mongoose.connection.close(false, () => {
      console.log('🔒 MongoDB connection đã đóng');
      process.exit(0);
    });
  });
  
  // Force shutdown sau 10 giây
  setTimeout(() => {
    console.error('⚠️ Không thể đóng kết nối, buộc phải tắt');
    process.exit(1);
  }, 10000);
};

process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);

// ========== START SERVER ==========

let server;

const startServer = async () => {
  try {
    // Kết nối database trước
    await connectDB();
    
    // Khởi động server
    server = app.listen(PORT, '0.0.0.0', () => {
      console.log('\n🚀 Vietnamese News API Server - PRODUCTION READY');
      console.log('=' .repeat(60));
      console.log(`📡 Server đang chạy tại: http://localhost:${PORT}`);
      console.log(`🌍 Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(`🗄️ Database: ${mongoose.connection.readyState === 1 ? 'Connected' : 'Disconnected'}`);
      console.log('=' .repeat(60));
      console.log('📚 Endpoints:');
      console.log(`   GET  /                      - API info`);
      console.log(`   GET  /api                   - API documentation`);
      console.log(`   GET  /api/health            - Health check`);
      console.log(`   GET  /api/articles          - List articles`);
      console.log(`   GET  /api/articles/:id      - Get article`);
      console.log(`   GET  /api/articles/search/:query - Search`);
      console.log(`   POST /api/articles          - Create article`);
      console.log(`   POST /api/articles/batch    - Batch get`);
      console.log(`   POST /api/articles/bulk     - Bulk create`);
      console.log(`   PUT  /api/articles/:id      - Update article`);
      console.log(`   DELETE /api/articles/:id    - Delete article`);
      console.log(`   GET  /api/categories        - Get categories`);
      console.log(`   GET  /api/sources          - Get sources`);
      console.log(`   GET  /api/stats            - Get statistics`);
      console.log('=' .repeat(60));
      console.log('🔧 Flutter Configuration:');
      console.log(`   Android Emulator: http://10.0.2.2:${PORT}/api`);
      console.log(`   iOS Simulator: http://localhost:${PORT}/api`);
      console.log('=' .repeat(60));
      console.log('Press Ctrl+C to stop\n');
    });
    
    server.on('error', (error) => {
      if (error.syscall !== 'listen') throw error;
      
      switch (error.code) {
        case 'EACCES':
          console.error(`❌ Port ${PORT} yêu cầu quyền cao hơn`);
          process.exit(1);
          break;
        case 'EADDRINUSE':
          console.error(`❌ Port ${PORT} đã được sử dụng`);
          process.exit(1);
          break;
        default:
          throw error;
      }
    });
    
  } catch (error) {
    console.error('❌ Không thể khởi động server:', error);
    process.exit(1);
  }
};

// Khởi động nếu file này được chạy trực tiếp
if (require.main === module) {
  startServer();
}

module.exports = app;