// middleware/auth.js - Authentication middleware

const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');

function withTimeout(promise, ms, message) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms)),
  ]);
}

// Verify JWT token
const authMiddleware = async (req, res, next) => {
  try {
    // Lấy token từ header
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Không tìm thấy token xác thực',
        code: 'NO_TOKEN'
      });
    }

    const token = authHeader.substring(7); // Bỏ "Bearer "

    // Verify token
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'your-secret-key-change-in-production');

    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({
        error: 'Database chưa sẵn sàng',
        code: 'DB_UNAVAILABLE'
      });
    }

    // Tìm user
    const user = await withTimeout(
      User.findById(decoded.userId).maxTimeMS(5000),
      6000,
      'AUTH_DB_TIMEOUT'
    );

    if (!user) {
      return res.status(401).json({
        error: 'Người dùng không tồn tại',
        code: 'USER_NOT_FOUND'
      });
    }

    if (!user.isActive) {
      return res.status(401).json({
        error: 'Tài khoản đã bị vô hiệu hóa',
        code: 'ACCOUNT_DISABLED'
      });
    }

    if (user.locked) {
      return res.status(401).json({
        error: 'Tài khoản đã bị khóa',
        code: 'ACCOUNT_LOCKED'
      });
    }

    // Gắn user vào request
    req.user = user;
    req.userId = user._id;

    // Update last active (không chờ kết quả)
    user.updateLastActive().catch(err =>
      console.warn('Failed to update last active:', err)
    );

    next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({
        error: 'Token không hợp lệ',
        code: 'INVALID_TOKEN'
      });
    }

    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        error: 'Token đã hết hạn',
        code: 'TOKEN_EXPIRED'
      });
    }

    console.error('Auth middleware error:', error);
    return res.status(error.message === 'AUTH_DB_TIMEOUT' ? 503 : 500).json({
      error: error.message === 'AUTH_DB_TIMEOUT' ? 'Database phản hồi quá chậm' : 'Lỗi xác thực',
      code: error.message === 'AUTH_DB_TIMEOUT' ? 'DB_TIMEOUT' : 'AUTH_ERROR'
    });
  }
};

// Optional authentication (không bắt buộc)
const optionalAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.substring(7);
      const decoded = jwt.verify(token, process.env.JWT_SECRET || 'your-secret-key-change-in-production');
      if (mongoose.connection.readyState !== 1) return next();
      const user = await withTimeout(
        User.findById(decoded.userId).maxTimeMS(5000),
        6000,
        'OPTIONAL_AUTH_DB_TIMEOUT'
      );

      if (user && user.isActive && !user.locked) {
        req.user = user;
        req.userId = user._id;
      }
    }

    next();
  } catch (error) {
    // Không báo lỗi, chỉ bỏ qua
    next();
  }
};

// Check role middleware
const checkRole = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        error: 'Yêu cầu xác thực',
        code: 'AUTHENTICATION_REQUIRED'
      });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        error: 'Không có quyền truy cập',
        code: 'FORBIDDEN'
      });
    }

    next();
  };
};

// Generate JWT token
const generateToken = (userId) => {
  return jwt.sign(
    { userId },
    process.env.JWT_SECRET || 'your-secret-key-change-in-production',
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
};

// Generate refresh token
const generateRefreshToken = (userId) => {
  return jwt.sign(
    { userId, type: 'refresh' },
    process.env.JWT_REFRESH_SECRET || 'your-refresh-secret-key-change-in-production',
    { expiresIn: '30d' }
  );
};

// Verify refresh token
const verifyRefreshToken = (token) => {
  try {
    const decoded = jwt.verify(
      token,
      process.env.JWT_REFRESH_SECRET || 'your-refresh-secret-key-change-in-production'
    );

    if (decoded.type !== 'refresh') {
      throw new Error('Invalid token type');
    }

    return decoded;
  } catch (error) {
    throw error;
  }
};

module.exports = {
  authMiddleware,
  optionalAuth,
  checkRole,
  generateToken,
  generateRefreshToken,
  verifyRefreshToken
};
