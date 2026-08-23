// routes/auth.js - Authentication routes

const express = require('express');
const router = express.Router();
const multer = require('multer');
const { Readable } = require('stream');
const User = require('../models/User');
const {
  authMiddleware,
  generateToken,
  generateRefreshToken,
  verifyRefreshToken
} = require('../middleware/auth');
const { verifyFirebaseToken } = require('../config/firebase');
const { initCloudinary } = require('../config/cloudinary');
const { sendMail } = require('../config/mail');

// ── Upload avatar ─────────────────────────────────────────────────────────
// Dùng chung Cloudinary với ảnh bài viết (routes/images.js) thay vì lưu đĩa cục bộ — bền hơn khi
// deploy (không mất ảnh khi container/host bị rebuild), có sẵn CDN + tự tối ưu định dạng.
const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (req, file, cb) => {
    if (!/^image\/(jpeg|png|webp)$/.test(file.mimetype)) {
      return cb(new Error('Chỉ hỗ trợ ảnh JPEG, PNG hoặc WebP'));
    }
    cb(null, true);
  },
});

// URL tĩnh graph.facebook.com/{id}/picture (không kèm access token) bị Facebook trả về ảnh mặc
// định (silhouette) dù ảnh đại diện thật sự công khai — Graph API bản mới chỉ trả ảnh thật cho
// request có access token hợp lệ. Gọi trực tiếp bằng access token của chính user để lấy đúng ảnh.
// URL "graph.facebook.com/{id}/picture" trần (không query/access token) là dạng avatar CŨ hay bị
// Facebook trả về ảnh mặc định/rỗng (xem comment fetchFacebookRealPicture bên dưới) — tài khoản
// nào lỡ bị lưu avatar dạng này (từ trước khi có fetchFacebookRealPicture, hoặc từ 1 lần đăng
// nhập facebookAccessToken bị thiếu) coi như "đã có avatar" nên các lần đăng nhập lại sau đều bị
// bỏ qua bước đồng bộ, kẹt vĩnh viễn với ảnh không dùng được. Nhận diện đúng dạng URL này để vẫn
// cho phép thay bằng ảnh thật mới lấy được, KHÔNG đụng tới avatar user đã tự tải lên (Cloudinary).
const STALE_FACEBOOK_AVATAR_PATTERN = /^https:\/\/graph\.facebook\.com\/\d+\/picture$/;
function needsAvatarSync(currentAvatar, provider) {
  if (!currentAvatar) return true;
  return provider === 'facebook' && STALE_FACEBOOK_AVATAR_PATTERN.test(currentAvatar);
}

async function fetchFacebookRealPicture(accessToken) {
  try {
    const url = `https://graph.facebook.com/me?fields=picture.type(large)&access_token=${encodeURIComponent(accessToken)}`;
    const response = await fetch(url);
    if (!response.ok) return null;
    const data = await response.json();
    const pic = data?.picture?.data;
    if (!pic?.url || pic.is_silhouette) return null;
    return pic.url;
  } catch (err) {
    console.error('Fetch Facebook picture failed:', err.message);
    return null;
  }
}

// POST /api/auth/firebase-login - Đăng nhập / đăng ký bằng Google hoặc Facebook
// Client gửi lên Firebase ID Token, server verify và upsert user
router.post('/firebase-login', async (req, res) => {
  try {
    const { idToken, facebookAccessToken } = req.body;

    if (!idToken) {
      return res.status(400).json({
        error: 'Firebase ID token là bắt buộc',
        code: 'MISSING_ID_TOKEN'
      });
    }

    // Verify token với Firebase Admin
    let decodedToken;
    try {
      decodedToken = await verifyFirebaseToken(idToken);
    } catch (err) {
      return res.status(401).json({
        error: 'Token Firebase không hợp lệ',
        code: 'INVALID_FIREBASE_TOKEN'
      });
    }

    const { uid, email, name, firebase } = decodedToken;
    // firebase.sign_in_provider: 'google.com' | 'facebook.com'
    const provider = firebase?.sign_in_provider === 'facebook.com' ? 'facebook' : 'google';

    // Với Facebook, ưu tiên ảnh lấy trực tiếp qua Graph API (kèm access token) — claim "picture"
    // của Firebase token cho Facebook thường trỏ tới URL tĩnh hay bị trả về ảnh mặc định.
    const picture = provider === 'facebook' && facebookAccessToken
      ? (await fetchFacebookRealPicture(facebookAccessToken)) || decodedToken.picture
      : decodedToken.picture;

    // Facebook đôi khi không trả về email nếu user chưa grant quyền
    // Dùng uid làm fallback để tạo email duy nhất
    const userEmail = email ? email.toLowerCase() : `${uid}@${provider}-user.com`;

    // Upsert user: tìm theo firebaseUid hoặc email
    let user = await User.findOne({ firebaseUid: uid });

    if (!user) {
      // Kiểm tra email đã tồn tại chưa (user đăng ký local trước đó)
      user = await User.findOne({ email: userEmail });

      if (user) {
        // Liên kết tài khoản local với Firebase
        user.firebaseUid = uid;
        user.provider = provider;
        if (picture && needsAvatarSync(user.avatar, provider)) user.avatar = picture;
        await user.save();
      } else {
        // Tạo user mới từ social login
        user = new User({
          email: userEmail,
          name: name || userEmail.split('@')[0],
          avatar: picture || null,
          firebaseUid: uid,
          provider,
          isVerified: !!email, // chỉ verified nếu có email thật
        });
        await user.save();
      }
    } else {
      // User đã tồn tại (đăng nhập lại) — đồng bộ avatar/email nếu lần tạo tài khoản trước đó
      // bị thiếu (vd. user chưa cấp quyền email/ảnh lúc đó, giờ cấp lại/Facebook trả đủ hơn).
      // Trước đây không có bước này nên tài khoản bị kẹt vĩnh viễn với avatar rỗng/email giả.
      let changed = false;
      if (picture && needsAvatarSync(user.avatar, provider)) {
        user.avatar = picture;
        changed = true;
      }
      const isPlaceholderEmail = /@(facebook|google)-user\.com$/i.test(user.email || '');
      if (email && isPlaceholderEmail) {
        const emailTaken = await User.exists({ email: email.toLowerCase(), _id: { $ne: user._id } });
        if (!emailTaken) {
          user.email = email.toLowerCase();
          user.isVerified = true;
          changed = true;
        }
      }
      if (changed) await user.save().catch((err) => console.error('Sync social profile failed:', err.message));
    }

    if (!user.isActive) {
      return res.status(403).json({
        error: 'Tài khoản đã bị vô hiệu hóa',
        code: 'ACCOUNT_DISABLED'
      });
    }

    if (user.locked) {
      return res.status(403).json({
        error: 'Tài khoản đã bị khóa',
        code: 'ACCOUNT_LOCKED'
      });
    }

    // Update last active
    user.updateLastActive().catch(() => {});

    // Tạo JWT để dùng cho các API khác
    const token = generateToken(user._id);
    const refreshToken = generateRefreshToken(user._id);

    res.json({
      success: true,
      message: 'Đăng nhập thành công',
      user: {
        id: user._id,
        email: user.email,
        name: user.name,
        avatar: user.avatar,
        provider: user.provider,
        preferences: user.preferences,
        stats: user.stats,
        isPremium: user.isPremium === true && (!user.premiumExpiresAt || user.premiumExpiresAt > new Date()),
        premiumExpiresAt: user.premiumExpiresAt,
        role: user.role,
        createdAt: user.createdAt
      },
      token,
      refreshToken
    });

  } catch (error) {
    console.error('Firebase login error:', error);
    res.status(500).json({
      error: 'Lỗi khi đăng nhập bằng social',
      code: 'FIREBASE_LOGIN_ERROR'
    });
  }
});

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
        isPremium: user.isPremium === true && (!user.premiumExpiresAt || user.premiumExpiresAt > new Date()),
        premiumExpiresAt: user.premiumExpiresAt,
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
        isPremium: user.isPremium === true && (!user.premiumExpiresAt || user.premiumExpiresAt > new Date()),
        premiumExpiresAt: user.premiumExpiresAt,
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

    if (error.message.includes('Tài khoản đã bị khóa')) {
      return res.status(403).json({
        error: error.message,
        code: 'ACCOUNT_LOCKED'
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
    if (!user || !user.isActive || user.locked) {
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
        isPremium: user.isPremium === true && (!user.premiumExpiresAt || user.premiumExpiresAt > new Date()),
        premiumExpiresAt: user.premiumExpiresAt,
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
        isPremium: user.isPremium === true && (!user.premiumExpiresAt || user.premiumExpiresAt > new Date()),
        premiumExpiresAt: user.premiumExpiresAt,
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

// POST /api/auth/avatar - Upload ảnh đại diện thật lên server (thay vì chỉ lưu local trên máy)
router.post('/avatar', authMiddleware, (req, res) => {
  avatarUpload.single('avatar')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({
        error: err.message || 'Không thể tải ảnh lên',
        code: 'AVATAR_UPLOAD_ERROR'
      });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Thiếu file ảnh', code: 'MISSING_FILE' });
    }

    try {
      const user = await User.findById(req.userId);
      if (!user) {
        return res.status(404).json({ error: 'Không tìm thấy người dùng', code: 'USER_NOT_FOUND' });
      }

      const cloudinary = initCloudinary();
      const uploadResult = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            folder: 'avatars',
            public_id: `user_${req.userId}`,
            overwrite: true,
            transformation: [{ width: 400, height: 400, crop: 'fill', gravity: 'face', quality: 'auto', fetch_format: 'auto' }],
          },
          (error, result) => (error ? reject(error) : resolve(result))
        );
        Readable.from(req.file.buffer).pipe(stream);
      });

      const oldPublicId = user.avatarPublicId;
      user.avatar = uploadResult.secure_url;
      user.avatarPublicId = uploadResult.public_id;
      await user.save();

      // public_id cố định theo userId (overwrite: true ở trên) nên trường hợp thường không cần
      // xoá riêng — chỉ dọn nếu public_id cũ khác (vd đổi từ ảnh cũ dùng scheme khác trước đây).
      if (oldPublicId && oldPublicId !== user.avatarPublicId) {
        cloudinary.uploader.destroy(oldPublicId).catch(() => {});
      }

      res.json({
        success: true,
        message: 'Cập nhật ảnh đại diện thành công',
        user: {
          id: user._id,
          email: user.email,
          name: user.name,
          phone: user.phone,
          avatar: user.avatar,
          preferences: user.preferences,
          stats: user.stats,
          isPremium: user.isPremium === true && (!user.premiumExpiresAt || user.premiumExpiresAt > new Date()),
          premiumExpiresAt: user.premiumExpiresAt,
          updatedAt: user.updatedAt
        }
      });
    } catch (error) {
      console.error('Upload avatar error:', error);
      res.status(500).json({ error: 'Lỗi khi lưu ảnh đại diện', code: 'AVATAR_SAVE_ERROR' });
    }
  });
});

// POST /api/auth/premium/sync — Client tự xác minh giao dịch qua StoreKit 2 (transaction đã ký
// bởi Apple, kiểm tra JWS ngay trên máy) rồi đồng bộ trạng thái xuống đây. KHÔNG phải xác thực
// receipt phía server thật (cần App Store Server API + tài khoản Apple Developer trả phí — dự án
// hiện chưa có) — chỉ phù hợp cho môi trường StoreKit Testing cục bộ/Sandbox. Khi có tài khoản
// thật, nên thay bằng xác thực server-to-server để tránh giả mạo.
router.post('/premium/sync', authMiddleware, async (req, res) => {
  try {
    const { productId, transactionId, expiresAt } = req.body;
    if (!productId || !transactionId) {
      return res.status(400).json({ error: 'Thiếu thông tin giao dịch', code: 'MISSING_TRANSACTION_INFO' });
    }

    const user = await User.findById(req.userId);
    if (!user) {
      return res.status(404).json({ error: 'Không tìm thấy người dùng', code: 'USER_NOT_FOUND' });
    }

    user.isPremium = true;
    user.premiumProductId = productId;
    user.premiumExpiresAt = expiresAt ? new Date(expiresAt) : null;
    await user.save();

    res.json({
      success: true,
      message: 'Đã kích hoạt News Premium',
      isPremium: true,
      premiumExpiresAt: user.premiumExpiresAt,
    });
  } catch (error) {
    console.error('Premium sync error:', error);
    res.status(500).json({ error: 'Lỗi khi đồng bộ trạng thái Premium', code: 'PREMIUM_SYNC_ERROR' });
  }
});

// POST /api/auth/premium/clear — Gỡ Premium (hết hạn/huỷ) — gọi khi client phát hiện subscription
// không còn hiệu lực (vd purchaseStream báo hết hạn, hoặc restorePurchases không tìm thấy).
router.post('/premium/clear', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.userId);
    if (!user) {
      return res.status(404).json({ error: 'Không tìm thấy người dùng', code: 'USER_NOT_FOUND' });
    }
    user.isPremium = false;
    user.premiumExpiresAt = null;
    await user.save();
    res.json({ success: true, isPremium: false });
  } catch (error) {
    console.error('Premium clear error:', error);
    res.status(500).json({ error: 'Lỗi khi gỡ Premium', code: 'PREMIUM_CLEAR_ERROR' });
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

// POST /api/auth/link-email - Tài khoản đăng nhập bằng mạng xã hội (Facebook không cấp quyền
// email, hoặc không có Gmail) tự thêm email thật + đặt mật khẩu lần đầu. Trước đây các tài khoản
// này bị gán email giả dạng uid@facebook-user.com (xem POST /firebase-login) và không có mật khẩu
// — nếu mất quyền truy cập mạng xã hội (gỡ app, đổi số điện thoại liên kết Facebook...) thì mất
// luôn tài khoản, không có đường khôi phục. Route này KHÔNG dùng để đổi email tài khoản local đã
// có mật khẩu (dùng /change-password cho trường hợp đó) — chỉ áp dụng 1 lần cho tài khoản chưa có
// mật khẩu thật.
router.post('/link-email', authMiddleware, async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        error: 'Vui lòng nhập email và mật khẩu',
        code: 'MISSING_FIELDS'
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        error: 'Mật khẩu phải có ít nhất 6 ký tự',
        code: 'PASSWORD_TOO_SHORT'
      });
    }

    const user = await User.findById(req.userId).select('+password');
    if (!user) {
      return res.status(404).json({
        error: 'Không tìm thấy người dùng',
        code: 'USER_NOT_FOUND'
      });
    }

    if (user.password) {
      return res.status(400).json({
        error: 'Tài khoản đã có mật khẩu — dùng chức năng đổi mật khẩu thay vì liên kết email',
        code: 'ALREADY_HAS_PASSWORD'
      });
    }

    const normalizedEmail = email.toLowerCase();
    const taken = await User.exists({ email: normalizedEmail, _id: { $ne: user._id } });
    if (taken) {
      return res.status(409).json({
        error: 'Email đã được sử dụng',
        code: 'EMAIL_EXISTS'
      });
    }

    user.email = normalizedEmail;
    user.password = password;
    user.isVerified = false;
    await user.save();

    res.json({
      success: true,
      message: 'Đã liên kết email — hãy xác thực email để hoàn tất',
      user: {
        id: user._id,
        email: user.email,
        isVerified: user.isVerified,
      },
    });

  } catch (error) {
    console.error('Link email error:', error);

    if (error.name === 'ValidationError') {
      return res.status(400).json({
        error: 'Email không hợp lệ',
        code: 'VALIDATION_ERROR',
        details: Object.values(error.errors).map(err => err.message)
      });
    }

    res.status(500).json({
      error: 'Lỗi khi liên kết email',
      code: 'LINK_EMAIL_ERROR'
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

// POST /api/auth/forgot-password - Yêu cầu reset mật khẩu
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        error: 'Email là bắt buộc',
        code: 'MISSING_EMAIL'
      });
    }

    const user = await User.findOne({ email: email.toLowerCase() });

    // Không tiết lộ email có tồn tại hay không (bảo mật)
    if (!user || !user.isActive || user.locked) {
      return res.json({
        success: true,
        message: 'Nếu email tồn tại, bạn sẽ nhận được hướng dẫn reset mật khẩu'
      });
    }

    const resetToken = user.createPasswordResetToken();
    await user.save({ validateBeforeSave: false });

    const responseData = {
      success: true,
      message: 'Yêu cầu reset mật khẩu đã được tạo'
    };

    try {
      await sendMail({
        to: user.email,
        subject: 'Mã đặt lại mật khẩu VN News',
        html: `
          <p>Xin chào ${user.name || ''},</p>
          <p>Mã để đặt lại mật khẩu của bạn là:</p>
          <p style="font-size:24px;font-weight:bold;letter-spacing:2px">${resetToken}</p>
          <p>Mã có hiệu lực trong 10 phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.</p>
        `,
      });
    } catch (mailError) {
      console.error('Send reset-password email failed:', mailError.message);
      // Vẫn coi request là hợp lệ (token đã lưu DB) — chỉ log lỗi gửi mail, không lộ ra client
      // để giữ đúng hành vi "không tiết lộ email có tồn tại hay không" ở trên.
    }

    if (process.env.NODE_ENV !== 'production') {
      responseData.resetToken = resetToken; // Chỉ trả về khi dev, để test không cần hộp mail thật
      responseData.note = 'Token này chỉ hiển thị ở môi trường development';
    }

    res.json(responseData);

  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({
      error: 'Lỗi khi xử lý yêu cầu',
      code: 'FORGOT_PASSWORD_ERROR'
    });
  }
});

// POST /api/auth/reset-password - Reset mật khẩu bằng token
router.post('/reset-password', async (req, res) => {
  try {
    const { resetToken, newPassword } = req.body;

    if (!resetToken || !newPassword) {
      return res.status(400).json({
        error: 'Token và mật khẩu mới là bắt buộc',
        code: 'MISSING_FIELDS'
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        error: 'Mật khẩu phải có ít nhất 6 ký tự',
        code: 'PASSWORD_TOO_SHORT'
      });
    }

    // Hash token để so sánh với DB
    const crypto = require('crypto');
    const hashedToken = crypto
      .createHash('sha256')
      .update(resetToken)
      .digest('hex');

    const user = await User.findOne({
      passwordResetToken: hashedToken,
      passwordResetExpires: { $gt: Date.now() }
    });

    if (!user) {
      return res.status(400).json({
        error: 'Token không hợp lệ hoặc đã hết hạn',
        code: 'INVALID_OR_EXPIRED_TOKEN'
      });
    }

    user.password = newPassword;
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    await user.save();

    res.json({
      success: true,
      message: 'Đặt lại mật khẩu thành công'
    });

  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({
      error: 'Lỗi khi đặt lại mật khẩu',
      code: 'RESET_PASSWORD_ERROR'
    });
  }
});

// POST /api/auth/send-verification - Gửi email xác thực
router.post('/send-verification', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.userId);

    if (!user) {
      return res.status(404).json({
        error: 'Không tìm thấy người dùng',
        code: 'USER_NOT_FOUND'
      });
    }

    if (user.isVerified) {
      return res.status(400).json({
        error: 'Tài khoản đã được xác thực',
        code: 'ALREADY_VERIFIED'
      });
    }

    const verifyToken = user.createVerificationToken();
    await user.save({ validateBeforeSave: false });

    const responseData = {
      success: true,
      message: 'Email xác thực đã được gửi'
    };

    try {
      await sendMail({
        to: user.email,
        subject: 'Xác thực tài khoản VN News',
        html: `
          <p>Xin chào ${user.name || ''},</p>
          <p>Mã xác thực tài khoản của bạn là:</p>
          <p style="font-size:24px;font-weight:bold;letter-spacing:2px">${verifyToken}</p>
          <p>Mã có hiệu lực trong 24 giờ.</p>
        `,
      });
    } catch (mailError) {
      // Khác forgot-password (cố tình giấu để tránh dò email tồn tại), route này gọi từ user đã
      // đăng nhập chủ động bấm gửi mã — nếu gửi thất bại thật cần báo lỗi rõ, không phải im lặng
      // báo "đã gửi" trong khi họ sẽ không bao giờ nhận được gì.
      console.error('Send verification email failed:', mailError.message);
      if (process.env.NODE_ENV === 'production') {
        return res.status(502).json({
          error: 'Không thể gửi email xác thực, vui lòng thử lại sau',
          code: 'SEND_VERIFICATION_MAIL_FAILED'
        });
      }
    }

    if (process.env.NODE_ENV !== 'production') {
      responseData.verifyToken = verifyToken;
      responseData.note = 'Token này chỉ hiển thị ở môi trường development';
    }

    res.json(responseData);

  } catch (error) {
    console.error('Send verification error:', error);
    res.status(500).json({
      error: 'Lỗi khi gửi email xác thực',
      code: 'SEND_VERIFICATION_ERROR'
    });
  }
});

// POST /api/auth/verify-email - Xác thực email bằng token
router.post('/verify-email', async (req, res) => {
  try {
    const { verifyToken } = req.body;

    if (!verifyToken) {
      return res.status(400).json({
        error: 'Token xác thực là bắt buộc',
        code: 'MISSING_TOKEN'
      });
    }

    const crypto = require('crypto');
    const hashedToken = crypto
      .createHash('sha256')
      .update(verifyToken)
      .digest('hex');

    const user = await User.findOne({
      verificationToken: hashedToken,
      verificationExpires: { $gt: Date.now() }
    });

    if (!user) {
      return res.status(400).json({
        error: 'Token không hợp lệ hoặc đã hết hạn',
        code: 'INVALID_OR_EXPIRED_TOKEN'
      });
    }

    user.isVerified = true;
    user.verificationToken = undefined;
    user.verificationExpires = undefined;
    await user.save({ validateBeforeSave: false });

    res.json({
      success: true,
      message: 'Xác thực email thành công'
    });

  } catch (error) {
    console.error('Verify email error:', error);
    res.status(500).json({
      error: 'Lỗi khi xác thực email',
      code: 'VERIFY_EMAIL_ERROR'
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
