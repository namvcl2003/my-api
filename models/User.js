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
    minlength: [6, 'Mật khẩu phải có ít nhất 6 ký tự'],
    select: false // Không trả về password khi query
  },
  // Firebase / Social login
  firebaseUid: {
    type: String,
    unique: true,
    sparse: true, // Cho phép null (user đăng ký bằng email/password thông thường)
    index: true
  },
  provider: {
    type: String,
    enum: ['local', 'google', 'facebook'],
    default: 'local'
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
  // Cloudinary public_id của avatar hiện tại — chỉ dùng nội bộ để xoá ảnh cũ khi thay avatar mới
  // (routes/auth.js POST /avatar), không trả về cho client (xem toJSON bên dưới).
  avatarPublicId: {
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
      enum: ['dantri', 'vnexpress', 'vietnamnet', 'tuoitre', 'thanhnien']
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
      },
      categories: {
        type: Map,
        of: Boolean,
        default: {}
      },
      digestLastSentAt: {
        type: Date,
        default: null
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
  // News Premium — tắt quảng cáo, tải offline không giới hạn, mở khoá giọng đọc chất lượng cao.
  // Xác thực qua StoreKit cục bộ trên client (dự án chưa có tài khoản Apple Developer trả phí để
  // dùng App Store Server API xác thực receipt phía server) — client tự xác minh transaction qua
  // StoreKit 2 rồi đồng bộ trạng thái xuống đây. Khi có tài khoản thật, nên nâng cấp lên xác thực
  // receipt phía server để không thể giả mạo.
  isPremium: {
    type: Boolean,
    default: false
  },
  premiumExpiresAt: {
    type: Date,
    default: null
  },
  premiumProductId: {
    type: String,
    default: null
  },
  // Account status
  isActive: {
    type: Boolean,
    default: true
  },
  locked: {
    type: Boolean,
    default: false
  },
  isVerified: {
    type: Boolean,
    default: false
  },
  role: {
    // moderator: Biên tập viên (BTV) — duyệt/sửa bài thường
    // chief_editor: Tổng thư ký / Thư ký tòa soạn (TKTS) — vận hành hàng ngày: duyệt bài đã
    //   chuyển cấp, điều phối, giao việc (KHÔNG còn kiêm luôn nghĩa TBT — xem editor_in_chief)
    // editor_in_chief: Tổng biên tập (TBT) — quyền cao nhất, độc quyền quyết định gỡ bài/đính
    //   chính cuối cùng (đúng nguyên tắc trách nhiệm pháp lý trong đặc tả nghiệp vụ)
    // admin: Quản trị hệ thống — toàn quyền, bao gồm cả quyền editor_in_chief/chief_editor
    type: String,
    enum: ['user', 'admin', 'editor_in_chief', 'chief_editor', 'moderator'],
    default: 'user'
  },
  // FCM tokens for push notifications (multiple devices)
  fcmTokens: [{
    token: { type: String, required: true },
    platform: { type: String, enum: ['android', 'ios', 'web', 'unknown'], default: 'unknown' },
    updatedAt: { type: Date, default: Date.now }
  }],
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
  delete user.avatarPublicId;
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

  if (user.locked) {
    throw new Error('Tài khoản đã bị khóa');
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
