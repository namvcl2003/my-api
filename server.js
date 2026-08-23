
const express = require('express');
const mongoose = require('mongoose');
mongoose.set('bufferCommands', false);
mongoose.set('bufferTimeoutMS', 5000);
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
let dbReconnectTimer = null;
let dbConnecting = false;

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
const notificationsRoutes = require('./routes/notifications');
const eventsRoutes = require('./routes/events');
const feedbackRoutes = require('./routes/feedback');
const adminRoutes = require('./routes/admin');
const imagesRoutes = require('./routes/images');
const crawlerManager = require('./services/crawlerManager');
const crawlerScheduler = require('./services/crawlerSchedulerService');
const notificationDigestScheduler = require('./services/notificationDigestSchedulerService');
const { refreshSensitiveKeywordsCache } = require('./utils/moderationRules');
const { refreshSearchSettingsCache } = require('./utils/searchSettings');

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
  if (dbConnecting) return;
  dbConnecting = true;
  try {
    await mongoose.connect(process.env.MONGODB_URI, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000,
      socketTimeoutMS: 45000,
      heartbeatFrequencyMS: 10000,
    });
    console.log('✅ Kết nối MongoDB thành công');
    
    // Tạo indexes
    const Article = require('./models/Article');
    await Article.createIndexes();
    console.log('✅ Database indexes đã được tạo');
    
  } catch (error) {
    console.error('❌ Lỗi kết nối MongoDB:', error.message);
    console.log('⚠️ Server sẽ tiếp tục chạy mà không có database');
    scheduleDbReconnect();
  } finally {
    dbConnecting = false;
  }
};

const scheduleDbReconnect = () => {
  if (dbReconnectTimer || mongoose.connection.readyState === 1) return;
  const retryMs = Number(process.env.MONGODB_RETRY_MS || 15000);
  dbReconnectTimer = setTimeout(async () => {
    dbReconnectTimer = null;
    if (mongoose.connection.readyState === 1) return;
    console.log('🔁 Đang thử kết nối lại MongoDB...');
    await connectDB();
    if (mongoose.connection.readyState === 1) {
      await refreshSensitiveKeywordsCache().catch(() => {});
      await refreshSearchSettingsCache().catch(() => {});
      await crawlerScheduler.loadFromSettings({ startIfEnabled: true }).catch((err) => {
        console.warn('⚠️ Không thể nạp scheduler sau khi DB reconnect:', err.message);
      });
      await notificationDigestScheduler.loadFromSettings({ startIfEnabled: true }).catch((err) => {
        console.warn('⚠️ Không thể nạp notification digest scheduler sau khi DB reconnect:', err.message);
      });
    }
  }, retryMs);
};

const requireDatabase = (req, res, next) => {
  if (mongoose.connection.readyState === 1) return next();
  scheduleDbReconnect();
  return res.status(503).json({
    error: 'Database chưa kết nối',
    code: 'DB_UNAVAILABLE',
    database: {
      state: ['disconnected', 'connected', 'connecting', 'disconnecting'][mongoose.connection.readyState] || 'unknown',
      retryMs: Number(process.env.MONGODB_RETRY_MS || 15000),
    },
    message: 'Kiểm tra MongoDB Atlas Network Access/IP whitelist/VPN/firewall rồi thử lại.',
  });
};

// MongoDB event handlers
mongoose.connection.on('error', (error) => {
  console.error('MongoDB error:', error);
});

mongoose.connection.on('disconnected', () => {
  console.warn('⚠️ MongoDB đã ngắt kết nối');
  scheduleDbReconnect();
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
      notifications: '/api/notifications',
      events: '/api/events',
      articles: '/api/articles',
      categories: '/api/categories',
      sources: '/api/sources',
      images: '/api/images',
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
          source: 'Lọc theo nguồn (dantri, vnexpress, vietnamnet, tuoitre, thanhnien)',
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
      'GET /images/proxy': 'Proxy ảnh báo chí để tránh lỗi CORS/hotlink',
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
      'DELETE /personalization/reset': 'Xóa dữ liệu cá nhân hóa (yêu cầu auth)',
      'GET /events': 'Lấy danh sách cụm sự kiện',
      'GET /events/:id/articles': 'Lấy bài viết cùng sự kiện'
    }
  });
});

// API routes
app.use('/api/health', healthRoutes);
app.use('/api/images', imagesRoutes);
app.use('/api', requireDatabase);
app.use('/api/auth', authRoutes);
app.use('/api/bookmarks', bookmarksRoutes);
app.use('/api/reading-history', readingHistoryRoutes);
app.use('/api/reactions', reactionsRoutes);
app.use('/api/personalization', personalizationRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/events', eventsRoutes);
app.use('/api/articles', articlesRoutes);
app.use('/api/categories', categoriesRoutes);
app.use('/api/sources', sourcesRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/feedback', feedbackRoutes);
app.use('/api/admin', adminRoutes);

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

const gracefulShutdown = async (signal) => {
  console.log(`\n🔄 Nhận tín hiệu ${signal}, đang tắt server...`);
  crawlerScheduler.stop();
  notificationDigestScheduler.stop();
  await Promise.all([
    crawlerManager.stopCrawler(),
    crawlerManager.stopNlpWorker(),
  ]).catch((err) => {
    console.error('⚠️ Lỗi khi dừng crawler/NLP:', err.message);
  });
  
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

// Xử lý thông báo lên lịch đã đến giờ gửi
async function processScheduledNotifications() {
  try {
    const AdminNotification = require('./models/AdminNotification');
    // Audience resolution + gửi FCM dùng chung với routes/admin.js và notificationDigestService.js
    // — đảm bảo thông báo lên lịch cũng tôn trọng preferences.notifications.pushEnabled, trước đây
    // chỗ này tự viết lại logic và bỏ sót check đó.
    const { resolveAudienceUsers, uniqueTokensFromUsers, sendPushBatches } = require('./services/pushNotificationService');
    const due = await AdminNotification.find({
      status: 'scheduled',
      scheduledAt: { $lte: new Date() },
    }).limit(20);
    for (const notif of due) {
      try {
        // Lọc theo đúng audience đã chọn lúc lên lịch — trước đây bỏ qua notif.audience nên
        // thông báo lên lịch cho role/premium cụ thể vẫn bắn cho TẤT CẢ user có FCM token.
        // Với audience='category'/'role' còn cần audienceValue (danh mục/vai trò cụ thể) — thiếu
        // audienceValue thì resolveAudienceUsers() cố ý trả về rỗng, không fallback về "mọi user".
        const audience = notif.audience;
        const users = await resolveAudienceUsers(audience, notif.audienceValue);
        const tokens = uniqueTokensFromUsers(users);
        await sendPushBatches({
          tokens,
          notification: { title: notif.title, body: notif.body },
          data: { type: notif.type, notifId: notif._id.toString() },
        });
        const update = { status: 'sent', sentAt: new Date(), targetCount: users.length };
        if (audience !== 'all') update.targetUsers = users.map((u) => u._id);
        await AdminNotification.findByIdAndUpdate(notif._id, update);
      } catch (e) {
        console.error('processScheduled error for', notif._id, e.message);
        await AdminNotification.findByIdAndUpdate(notif._id, { status: 'failed' });
      }
    }
  } catch (_) {}
}

// Tự động xuất bản các bài viết đã lên lịch khi đến giờ
async function processScheduledArticles() {
  try {
    const Article = require('./models/Article');
    const due = await Article.find({
      moderation_status: 'scheduled',
      scheduled_publish_at: { $lte: new Date() },
    }).limit(50);
    for (const article of due) {
      try {
        // findOneAndUpdate kèm điều kiện moderation_status:'scheduled' (atomic-guard, giống pattern
        // /moderation/:id/schedule|cancel-schedule) — tránh đua với thao tác hủy lịch thủ công
        // xảy ra đúng lúc giữa find() ở trên và update() ở đây (cửa sổ chạy cron mỗi phút).
        await Article.findOneAndUpdate(
          { _id: article._id, moderation_status: 'scheduled' },
          { moderation_status: 'approved', moderated_at: new Date() }
        );
      } catch (e) {
        console.error('processScheduledArticles error for', article._id, e.message);
      }
    }
  } catch (_) {}
}

const startServer = async () => {
  try {
    // Kết nối database trước
    await connectDB();
    if (mongoose.connection.readyState === 1) {
      await refreshSensitiveKeywordsCache();
      await refreshSearchSettingsCache();
      await crawlerScheduler.loadFromSettings({ startIfEnabled: true });
      if (crawlerScheduler.getStatus().enabled && crawlerScheduler.getStatus().runOnStart) {
        setTimeout(() => crawlerScheduler.runOnce('schedule'), 3000);
      }
      await notificationDigestScheduler.loadFromSettings({ startIfEnabled: true });
      if (
        notificationDigestScheduler.getStatus().enabled &&
        notificationDigestScheduler.getStatus().runOnStart
      ) {
        setTimeout(() => notificationDigestScheduler.runOnce('startup'), 6000);
      }
      // Xử lý scheduled notifications mỗi phút
      setInterval(processScheduledNotifications, 60 * 1000);
      setTimeout(processScheduledNotifications, 5000); // chạy lần đầu sau 5s
      // Tự động xuất bản bài viết đã lên lịch mỗi phút
      setInterval(processScheduledArticles, 60 * 1000);
      setTimeout(processScheduledArticles, 5000);
    }
    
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
