// routes/auth.js - Authentication routes

const express = require('express');
const router = express.Router();
const User = require('../models/User');
const {
  authMiddleware,
  generateToken,
  generateRefreshToken,
  verifyRefreshToken
} = require('../middleware/auth');

// POST /api/auth/register - Đăng ký tài khoản mới
router.post('/register', async (req, res) => {
  try {
    const { email, password, name, phone } = req.body;

    // Validate input
    if (!email || !password || !name) {
      return res.status(400).json({
        error: 'Vui lòng điền đầy đủ thông tin',
        code: 'MISSING_FIELDS',
        details: {
          email: !email ? 'Email là bắt buộc' : null,
          password: !password ? 'Mật khẩu là bắt buộc' : null,
          name: !name ? 'Tên là bắt buộc' : null
        }
      });
    }

    // Kiểm tra email đã tồn tại
    const existingUser = await User.findOne({ email: email.toLowerCase() });
    if (existingUser) {
      return res.status(409).json({
        error: 'Email đã được sử dụng',
        code: 'EMAIL_EXISTS'
      });
    }

    // Tạo user mới
    const user = new User({
      email: email.toLowerCase(),
      password,
      name,
      phone
    });

    await user.save();

    // Generate tokens
    const token = generateToken(user._id);
    const refreshToken = generateRefreshToken(user._id);

    // Trả về user info và token
    res.status(201).json({
      success: true,
      message: 'Đăng ký thành công',
      user: {
        id: user._id,
        email: user.email,
        name: user.name,
        phone: user.phone,
        avatar: user.avatar,
        preferences: user.preferences,
        stats: user.stats,
        createdAt: user.createdAt
      },
      token,
      refreshToken
    });

  } catch (error) {
    console.error('Register error:', error);

    if (error.name === 'ValidationError') {
      return res.status(400).json({
        error: 'Dữ liệu không hợp lệ',
        code: 'VALIDATION_ERROR',
        details: Object.values(error.errors).map(err => err.message)
      });
    }

    res.status(500).json({
      error: 'Lỗi khi đăng ký tài khoản',
      code: 'REGISTER_ERROR'
    });
  }
});

// POST /api/auth/login - Đăng nhập
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    // Validate input
    if (!email || !password) {
      return res.status(400).json({
        error: 'Vui lòng nhập email và mật khẩu',
        code: 'MISSING_CREDENTIALS'
      });
    }

    // Tìm và verify user
    const user = await User.findByCredentials(email, password);

    // Generate tokens
    const token = generateToken(user._id);
    const refreshToken = generateRefreshToken(user._id);

    // Update last active
    user.updateLastActive().catch(err =>
      console.warn('Failed to update last active:', err)
    );

    res.json({
      success: true,
      message: 'Đăng nhập thành công',
      user: {
        id: user._id,
        email: user.email,
        name: user.name,
        phone: user.phone,
        avatar: user.avatar,
        preferences: user.preferences,
        stats: user.stats,
        role: user.role,
        createdAt: user.createdAt
      },
      token,
      refreshToken
    });

  } catch (error) {
    console.error('Login error:', error);

    if (error.message.includes('Email hoặc mật khẩu')) {
      return res.status(401).json({
        error: error.message,
        code: 'INVALID_CREDENTIALS'
      });
    }

    if (error.message.includes('Tài khoản đã bị vô hiệu hóa')) {
      return res.status(403).json({
        error: error.message,
        code: 'ACCOUNT_DISABLED'
      });
    }

    res.status(500).json({
      error: 'Lỗi khi đăng nhập',
      code: 'LOGIN_ERROR'
    });
  }
});

// POST /api/auth/refresh - Refresh access token
router.post('/refresh', async (req, res) => {
  try {
    const { refreshToken } = req.body;

    if (!refreshToken) {
      return res.status(400).json({
        error: 'Refresh token là bắt buộc',
        code: 'MISSING_REFRESH_TOKEN'
      });
    }

    // Verify refresh token
    const decoded = verifyRefreshToken(refreshToken);

    // Kiểm tra user
    const user = await User.findById(decoded.userId);
    if (!user || !user.isActive) {
      return res.status(401).json({
        error: 'Người dùng không hợp lệ',
        code: 'INVALID_USER'
      });
    }

    // Generate new tokens
    const newToken = generateToken(user._id);
    const newRefreshToken = generateRefreshToken(user._id);

    res.json({
      success: true,
      token: newToken,
      refreshToken: newRefreshToken
    });

  } catch (error) {
    console.error('Refresh token error:', error);

    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      return res.status(401).json({
        error: 'Refresh token không hợp lệ hoặc đã hết hạn',
        code: 'INVALID_REFRESH_TOKEN'
      });
    }

    res.status(500).json({
      error: 'Lỗi khi làm mới token',
      code: 'REFRESH_ERROR'
    });
  }
});

// GET /api/auth/profile - Lấy thông tin user hiện tại
router.get('/profile', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.userId);

    if (!user) {
      return res.status(404).json({
        error: 'Không tìm thấy người dùng',
        code: 'USER_NOT_FOUND'
      });
    }

    res.json({
      success: true,
      user: {
        id: user._id,
        email: user.email,
        name: user.name,
        phone: user.phone,
        avatar: user.avatar,
        preferences: user.preferences,
        stats: user.stats,
        role: user.role,
        isVerified: user.isVerified,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt
      }
    });

  } catch (error) {
    console.error('Get profile error:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy thông tin người dùng',
      code: 'GET_PROFILE_ERROR'
    });
  }
});

// PUT /api/auth/profile - Cập nhật thông tin user
router.put('/profile', authMiddleware, async (req, res) => {
  try {
    const { name, phone, avatar } = req.body;

    const user = await User.findById(req.userId);

    if (!user) {
      return res.status(404).json({
        error: 'Không tìm thấy người dùng',
        code: 'USER_NOT_FOUND'
      });
    }

    // Update fields
    if (name !== undefined) user.name = name;
    if (phone !== undefined) user.phone = phone;
    if (avatar !== undefined) user.avatar = avatar;

    await user.save();

    res.json({
      success: true,
      message: 'Cập nhật thông tin thành công',
      user: {
        id: user._id,
        email: user.email,
        name: user.name,
        phone: user.phone,
        avatar: user.avatar,
        preferences: user.preferences,
        stats: user.stats,
        updatedAt: user.updatedAt
      }
    });

  } catch (error) {
    console.error('Update profile error:', error);

    if (error.name === 'ValidationError') {
      return res.status(400).json({
        error: 'Dữ liệu không hợp lệ',
        code: 'VALIDATION_ERROR',
        details: Object.values(error.errors).map(err => err.message)
      });
    }

    res.status(500).json({
      error: 'Lỗi khi cập nhật thông tin',
      code: 'UPDATE_PROFILE_ERROR'
    });
  }
});

// PUT /api/auth/preferences - Cập nhật preferences
router.put('/preferences', authMiddleware, async (req, res) => {
  try {
    const { favoriteCategories, favoriteSources, notifications, display } = req.body;

    const user = await User.findById(req.userId);

    if (!user) {
      return res.status(404).json({
        error: 'Không tìm thấy người dùng',
        code: 'USER_NOT_FOUND'
      });
    }

    // Update preferences
    if (favoriteCategories !== undefined) {
      user.preferences.favoriteCategories = favoriteCategories;
    }
    if (favoriteSources !== undefined) {
      user.preferences.favoriteSources = favoriteSources;
    }
    if (notifications !== undefined) {
      user.preferences.notifications = {
        ...user.preferences.notifications,
        ...notifications
      };
    }
    if (display !== undefined) {
      user.preferences.display = {
        ...user.preferences.display,
        ...display
      };
    }

    await user.save();

    res.json({
      success: true,
      message: 'Cập nhật tùy chọn thành công',
      preferences: user.preferences
    });

  } catch (error) {
    console.error('Update preferences error:', error);
    res.status(500).json({
      error: 'Lỗi khi cập nhật tùy chọn',
      code: 'UPDATE_PREFERENCES_ERROR'
    });
  }
});

// POST /api/auth/change-password - Đổi mật khẩu
router.post('/change-password', authMiddleware, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        error: 'Vui lòng nhập đầy đủ thông tin',
        code: 'MISSING_FIELDS'
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        error: 'Mật khẩu mới phải có ít nhất 6 ký tự',
        code: 'PASSWORD_TOO_SHORT'
      });
    }

    // Lấy user với password
    const user = await User.findById(req.userId).select('+password');

    if (!user) {
      return res.status(404).json({
        error: 'Không tìm thấy người dùng',
        code: 'USER_NOT_FOUND'
      });
    }

    // Verify current password
    const isMatch = await user.comparePassword(currentPassword);

    if (!isMatch) {
      return res.status(401).json({
        error: 'Mật khẩu hiện tại không đúng',
        code: 'WRONG_PASSWORD'
      });
    }

    // Update password
    user.password = newPassword;
    await user.save();

    res.json({
      success: true,
      message: 'Đổi mật khẩu thành công'
    });

  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({
      error: 'Lỗi khi đổi mật khẩu',
      code: 'CHANGE_PASSWORD_ERROR'
    });
  }
});

// POST /api/auth/logout - Đăng xuất (client-side token removal)
router.post('/logout', authMiddleware, async (req, res) => {
  try {
    // Trong trường hợp này, logout chỉ cần client xóa token
    // Nếu muốn blacklist token, cần implement thêm Redis hoặc DB
    res.json({
      success: true,
      message: 'Đăng xuất thành công'
    });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({
      error: 'Lỗi khi đăng xuất',
      code: 'LOGOUT_ERROR'
    });
  }
});

// DELETE /api/auth/account - Xóa tài khoản
router.delete('/account', authMiddleware, async (req, res) => {
  try {
    const { password } = req.body;

    if (!password) {
      return res.status(400).json({
        error: 'Vui lòng nhập mật khẩu để xác nhận',
        code: 'MISSING_PASSWORD'
      });
    }

    // Lấy user với password
    const user = await User.findById(req.userId).select('+password');

    if (!user) {
      return res.status(404).json({
        error: 'Không tìm thấy người dùng',
        code: 'USER_NOT_FOUND'
      });
    }

    // Verify password
    const isMatch = await user.comparePassword(password);

    if (!isMatch) {
      return res.status(401).json({
        error: 'Mật khẩu không đúng',
        code: 'WRONG_PASSWORD'
      });
    }

    // Xóa tài khoản (hoặc vô hiệu hóa)
    // Option 1: Hard delete
    // await user.deleteOne();

    // Option 2: Soft delete (recommended)
    user.isActive = false;
    user.email = `deleted_${Date.now()}_${user.email}`; // Để có thể tái sử dụng email
    await user.save();

    res.json({
      success: true,
      message: 'Xóa tài khoản thành công'
    });

  } catch (error) {
    console.error('Delete account error:', error);
    res.status(500).json({
      error: 'Lỗi khi xóa tài khoản',
      code: 'DELETE_ACCOUNT_ERROR'
    });
  }
});

module.exports = router;
