// models/User.js - User model với authentication

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  email: {
    type: String,
    required: [true, 'Email là bắt buộc'],
    unique: true,
    lowercase: true,
    trim: true,
    match: [/^\S+@\S+\.\S+$/, 'Email không hợp lệ']
  },
  password: {
    type: String,
    required: [true, 'Mật khẩu là bắt buộc'],
    minlength: [6, 'Mật khẩu phải có ít nhất 6 ký tự'],
    select: false // Không trả về password khi query
  },
  name: {
    type: String,
    required: [true, 'Tên là bắt buộc'],
    trim: true,
    maxlength: [100, 'Tên không được quá 100 ký tự']
  },
  avatar: {
    type: String,
    default: null
  },
  phone: {
    type: String,
    trim: true,
    match: [/^[0-9]{10,11}$/, 'Số điện thoại không hợp lệ']
  },
  // Preferences
  preferences: {
    favoriteCategories: [{
      type: String,
      enum: [
        'Xã hội', 'Thế giới', 'Kinh tế', 'Kinh doanh', 'Công nghệ',
        'Giải trí', 'Thể thao', 'Pháp luật', 'Giáo dục', 'Sức khỏe',
        'Đời sống', 'Du lịch', 'Xe', 'Ý kiến', 'Thời sự', 'Góc nhìn',
        'Bất động sản', 'Khoa học', 'Số hóa', 'Startup', 'Tâm sự'
      ]
    }],
    favoriteSources: [{
      type: String,
      enum: ['dantri', 'vnexpress']
    }],
    notifications: {
      pushEnabled: {
        type: Boolean,
        default: true
      },
      emailEnabled: {
        type: Boolean,
        default: false
      },
      breakingNews: {
        type: Boolean,
        default: true
      }
    },
    display: {
      darkMode: {
        type: Boolean,
        default: false
      },
      textSize: {
        type: String,
        enum: ['small', 'medium', 'large'],
        default: 'medium'
      },
      autoRefresh: {
        type: Boolean,
        default: true
      }
    }
  },
  // Activity tracking
  stats: {
    articlesRead: {
      type: Number,
      default: 0
    },
    bookmarksCount: {
      type: Number,
      default: 0
    },
    lastActiveAt: {
      type: Date,
      default: Date.now
    }
  },
  // Account status
  isActive: {
    type: Boolean,
    default: true
  },
  isVerified: {
    type: Boolean,
    default: false
  },
  role: {
    type: String,
    enum: ['user', 'admin', 'moderator'],
    default: 'user'
  },
  // Password reset
  passwordResetToken: String,
  passwordResetExpires: Date,
  // Verification
  verificationToken: String,
  verificationExpires: Date
}, {
  timestamps: true,
  collection: 'users'
});

// Indexes
userSchema.index({ email: 1 });
userSchema.index({ createdAt: -1 });
userSchema.index({ 'stats.lastActiveAt': -1 });

// Virtual fields
userSchema.virtual('id').get(function() {
  return this._id.toHexString();
});

// Hash password trước khi save
userSchema.pre('save', async function(next) {
  // Chỉ hash nếu password được modify
  if (!this.isModified('password')) return next();

  try {
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (error) {
    next(error);
  }
});

// Method: So sánh password
userSchema.methods.comparePassword = async function(candidatePassword) {
  try {
    return await bcrypt.compare(candidatePassword, this.password);
  } catch (error) {
    throw new Error('Lỗi khi so sánh mật khẩu');
  }
};

// Method: Tạo password reset token
userSchema.methods.createPasswordResetToken = function() {
  const crypto = require('crypto');
  const resetToken = crypto.randomBytes(32).toString('hex');

  this.passwordResetToken = crypto
    .createHash('sha256')
    .update(resetToken)
    .digest('hex');

  this.passwordResetExpires = Date.now() + 10 * 60 * 1000; // 10 phút

  return resetToken;
};

// Method: Tạo verification token
userSchema.methods.createVerificationToken = function() {
  const crypto = require('crypto');
  const verifyToken = crypto.randomBytes(32).toString('hex');

  this.verificationToken = crypto
    .createHash('sha256')
    .update(verifyToken)
    .digest('hex');

  this.verificationExpires = Date.now() + 24 * 60 * 60 * 1000; // 24 giờ

  return verifyToken;
};

// Method: Update last active
userSchema.methods.updateLastActive = async function() {
  this.stats.lastActiveAt = Date.now();
  return this.save({ validateBeforeSave: false });
};

// Method: Sanitize output (loại bỏ sensitive data)
userSchema.methods.toJSON = function() {
  const user = this.toObject({ virtuals: true });
  delete user.password;
  delete user.passwordResetToken;
  delete user.passwordResetExpires;
  delete user.verificationToken;
  delete user.verificationExpires;
  delete user.__v;
  return user;
};

// Static method: Find by credentials
userSchema.statics.findByCredentials = async function(email, password) {
  const user = await this.findOne({ email }).select('+password');

  if (!user) {
    throw new Error('Email hoặc mật khẩu không chính xác');
  }

  const isMatch = await user.comparePassword(password);

  if (!isMatch) {
    throw new Error('Email hoặc mật khẩu không chính xác');
  }

  if (!user.isActive) {
    throw new Error('Tài khoản đã bị vô hiệu hóa');
  }

  return user;
};

// Static method: Get user stats
userSchema.statics.getUserStats = async function(userId) {
  const user = await this.findById(userId);
  if (!user) throw new Error('Không tìm thấy người dùng');

  return {
    articlesRead: user.stats.articlesRead,
    bookmarksCount: user.stats.bookmarksCount,
    memberSince: user.createdAt,
    lastActive: user.stats.lastActiveAt
  };
};

const User = mongoose.model('User', userSchema);

module.exports = User;
