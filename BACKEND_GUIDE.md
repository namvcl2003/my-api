# Backend Guide — VnNews API

Tài liệu mô tả cấu trúc và tổ chức của Node.js backend phục vụ ứng dụng VnNews.

---

## Mục lục

- [Tổng quan](#tổng-quan)
- [Cấu trúc thư mục](#cấu-trúc-thư-mục)
- [Cấu hình & Khởi động](#cấu-hình--khởi-động)
- [Routes — Endpoints](#routes--endpoints)
- [Models — Database Schemas](#models--database-schemas)
- [Middleware](#middleware)
- [Services](#services)
- [Biến môi trường](#biến-môi-trường)

---

## Tổng quan

| Thông tin | Giá trị |
|-----------|---------|
| Runtime | Node.js + Express 4.18 |
| Database | MongoDB Atlas (Mongoose 8.0) |
| Auth | JWT (7 ngày) + Refresh token (30 ngày) |
| Social auth | Firebase Admin SDK 13.7 |
| Port mặc định | 3000 |
| Rate limit | 100 req/15 phút (prod) · 1000 req/15 phút (dev) |

---

## Cấu trúc thư mục

```
my-api/
├── server.js                    # Entry point — khởi động server
├── package.json
├── .env                         # Biến môi trường (không commit)
│
├── config/
│   ├── firebase.js              # Firebase Admin SDK (lazy init)
│   └── swagger.js               # Swagger/OpenAPI docs
│
├── middleware/
│   └── auth.js                  # JWT auth middleware
│
├── models/                      # Mongoose schemas
│   ├── Article.js
│   ├── User.js
│   ├── Bookmark.js
│   ├── Reaction.js
│   ├── ReadingHistory.js
│   └── UserPreference.js
│
├── routes/                      # Express route handlers
│   ├── articles.js              # /api/articles
│   ├── auth.js                  # /api/auth
│   ├── bookmarks.js             # /api/bookmarks
│   ├── reading-history.js       # /api/reading-history
│   ├── reactions.js             # /api/reactions
│   ├── personalization.js       # /api/personalization
│   ├── categories.js            # /api/categories
│   ├── sources.js               # /api/sources
│   ├── stats.js                 # /api/stats
│   └── health.js                # /api/health
│
├── services/
│   └── recommendationService.js # Engine gợi ý bài viết
│
├── scripts/                     # Seed data, cleanup scripts
└── crawler/                     # Python scrapers (VnExpress, Dân Trí)
```

---

## Cấu hình & Khởi động

### Middleware stack (server.js)

```
Request → Helmet → CORS → Rate Limit → Body Parser → Compression → Morgan → Routes
```

| Middleware | Mục đích |
|-----------|---------|
| `helmet` | Bảo mật HTTP headers (CSP tắt) |
| `cors` | Origin `*` (dev) / `ALLOWED_ORIGINS` (prod) |
| `express-rate-limit` | 100 req/15 phút/IP (prod) |
| `body-parser` | JSON + URL-encoded, giới hạn 10MB |
| `compression` | Gzip response |
| `morgan` | HTTP request logging |

### MongoDB Connection

- Pool size tối đa: 10 connections
- Auto tạo index khi khởi động
- Tự reconnect khi mất kết nối

### Scripts

```bash
npm start          # Production
npm run dev        # Development (nodemon)
npm test           # Jest với coverage
npm run seed       # Seed dữ liệu mẫu
npm run crawl      # Chạy Python crawler
```

---

## Routes — Endpoints

### Auth — `/api/auth`

| Method | Endpoint | Auth | Mô tả | Body |
|--------|----------|------|-------|------|
| POST | `/firebase-login` | — | Đăng nhập Google/Facebook | `{idToken}` |
| POST | `/register` | — | Đăng ký tài khoản | `{email, password, name, phone?}` |
| POST | `/login` | — | Đăng nhập email/password | `{email, password}` |
| POST | `/refresh` | — | Làm mới access token | `{refreshToken}` |
| GET | `/profile` | ✓ | Lấy hồ sơ người dùng | — |
| PUT | `/profile` | ✓ | Cập nhật hồ sơ | `{name?, phone?, avatar?}` |
| PUT | `/preferences` | ✓ | Cập nhật preferences | `{favoriteCategories[], notifications{}, display{}}` |
| POST | `/change-password` | ✓ | Đổi mật khẩu | `{currentPassword, newPassword}` |
| POST | `/logout` | ✓ | Đăng xuất | — |
| DELETE | `/account` | ✓ | Xoá tài khoản | `{password}` |

**Response login/register:**
```json
{ "user": {...}, "token": "jwt...", "refreshToken": "jwt..." }
```

**Luồng Firebase login:**
1. Flutter xác thực với Google/Facebook → nhận `idToken`
2. Gửi `idToken` đến `/api/auth/firebase-login`
3. Backend verify token qua Firebase Admin SDK
4. Tìm/tạo user trong MongoDB
5. Trả về JWT token của hệ thống

---

### Articles — `/api/articles`

| Method | Endpoint | Auth | Mô tả | Query/Body |
|--------|----------|------|-------|------------|
| GET | `/` | — | Danh sách bài viết | `page, limit, category, source, search, date, randomize` |
| GET | `/:id` | — | Chi tiết bài (tăng view_count) | — |
| GET | `/search/:query` | — | Tìm kiếm full-text | `page, limit, category, source` |
| POST | `/` | — | Tạo bài viết | `{url, title, source, summary?, content?, category?, tags[]}` |
| POST | `/batch` | — | Lấy nhiều bài theo ID | `{ids[]}` (tối đa 100) |
| PUT | `/:id` | — | Cập nhật bài viết | `{fields cần cập nhật}` |
| DELETE | `/:id` | — | Xoá bài viết | — |

**Chế độ Random (trang chủ):**
- `?randomize=true` → dùng `$sample` aggregation
- Lấy 50 bài ngẫu nhiên trong vòng 90 ngày gần nhất
- Fallback: nếu < 10 bài → bỏ bộ lọc ngày

**Tìm kiếm full-text — trọng số:**
- Tiêu đề (`title`): **×10**
- Tóm tắt (`summary`): **×5**
- Nội dung (`content`): **×1**

---

### Bookmarks — `/api/bookmarks` *(yêu cầu auth)*

| Method | Endpoint | Mô tả | Params/Body |
|--------|----------|-------|-------------|
| GET | `/` | Danh sách bookmark | `page, limit, folder, sortBy, sortOrder` |
| GET | `/folders` | Danh sách folder | — |
| GET | `/check/:articleId` | Kiểm tra đã lưu chưa | — |
| POST | `/` | Tạo bookmark | `{articleId, note?, folder?, tags[]}` |
| PUT | `/:id` | Cập nhật bookmark | `{note?, folder?, tags[]}` |
| DELETE | `/:articleId` | Xoá bookmark | — |
| POST | `/batch/check` | Kiểm tra nhiều bài | `{articleIds[]}` |
| DELETE | `/` | Xoá tất cả | `{confirm: "DELETE_ALL"}` |

---

### Reading History — `/api/reading-history` *(yêu cầu auth)*

| Method | Endpoint | Mô tả | Params/Body |
|--------|----------|-------|-------------|
| POST | `/` | Tạo/cập nhật lịch sử | `{articleId, readingProgress?, scrollPosition?, timeSpent?, device?}` |
| GET | `/` | Danh sách lịch sử | `page, limit, completedOnly, startDate, endDate` |
| GET | `/stats` | Thống kê đọc báo | — |
| GET | `/recent` | Bài đọc gần đây | `limit` (mặc định 10) |
| GET | `/:articleId` | Lịch sử bài cụ thể | — |
| PUT | `/:articleId/progress` | Cập nhật tiến độ | `{progress, scrollPosition?, timeSpent?}` |
| DELETE | `/:articleId` | Xoá lịch sử 1 bài | — |
| DELETE | `/` | Xoá toàn bộ | — |
| POST | `/batch-check` | Kiểm tra nhiều bài đã đọc chưa | `{articleIds[]}` |

**Response `/stats`:**
```json
{
  "totalArticles": 42,
  "completedArticles": 28,
  "totalTimeSpent": 3600,
  "currentStreak": 5
}
```

---

### Reactions — `/api/reactions` *(yêu cầu auth)*

**Loại reaction:** `like` · `love` · `dislike` · `share`

| Method | Endpoint | Mô tả | Params/Body |
|--------|----------|-------|-------------|
| POST | `/` | Toggle reaction | `{articleId, reactionType, metadata?}` |
| GET | `/article/:articleId` | Đếm reaction theo bài | — |
| GET | `/article/:articleId/user` | Reaction của user theo bài | — |
| GET | `/user` | Tất cả reaction của user | `page, limit, reactionType?` |
| GET | `/stats` | Thống kê reaction của user | — |
| GET | `/trending` | Bài viết trending | `limit, days, reactionType?` |
| DELETE | `/:articleId/:reactionType` | Xoá reaction theo loại | — |
| DELETE | `/:articleId` | Xoá tất cả reaction theo bài | — |
| POST | `/batch-check` | Kiểm tra nhiều bài | `{articleIds[]}` |

---

### Personalization — `/api/personalization`

| Method | Endpoint | Auth | Mô tả | Params/Body |
|--------|----------|------|-------|-------------|
| GET | `/recommendations` | ✓ | Bài viết gợi ý | `limit, excludeRead, minScore` |
| GET | `/interests` | ✓ | Hồ sơ sở thích | — |
| PUT | `/preferences` | ✓ | Cập nhật preferences rõ ràng | `{favoriteCategories?, blockedCategories?, ...}` |
| PUT | `/settings` | ✓ | Cài đặt thuật toán | `{enablePersonalization?, diversityFactor?, recencyWeight?, popularityWeight?}` |
| GET | `/trending` | — | Bài trending | `limit, category?` |
| GET | `/similar/:articleId` | — | Bài tương tự | `limit?` |
| POST | `/refresh` | ✓ | Cập nhật interests từ lịch sử | — |
| GET | `/feed` | ✓ | Feed cá nhân hóa (phân trang) | `page, limit, excludeRead?` |
| DELETE | `/reset` | ✓ | Reset toàn bộ personalization | — |

---

### Các routes khác

| Route | Endpoint | Mô tả | Response |
|-------|----------|-------|---------|
| Categories | `GET /api/categories` | Danh sách danh mục | Array string |
| Sources | `GET /api/sources` | Danh sách nguồn tin | Array string |
| Stats | `GET /api/stats` | Thống kê hệ thống | `{totalArticles, totalViews, topCategory, ...}` |
| Health | `GET /api/health` | Kiểm tra sức khoẻ server | `{status, database, memory, uptime}` |

---

## Models — Database Schemas

### Article (`news_articles`)

| Field | Type | Ghi chú |
|-------|------|---------|
| `_id` | String | MD5 hash của URL |
| `url` | String | unique, indexed |
| `source` | String | `dantri` hoặc `vnexpress` |
| `title` | String | maxlength: 500 |
| `summary` | String | maxlength: 2000 |
| `content` | String | Toàn văn |
| `author` | String | maxlength: 200 |
| `publish_date` | String | indexed |
| `category` | String | 20 danh mục Tiếng Việt |
| `tags` | String[] | — |
| `image_url` | String | — |
| `view_count` | Number | default: 0, tăng atomic |
| `crawl_timestamp` | String | Thời điểm crawl |

**Text search index** (có trọng số): `title×10` · `summary×5` · `content×1`

**Virtuals:** `sourceDisplayName` · `isBreakingNews` (< 2 giờ)

---

### User (`users`)

| Field | Type | Ghi chú |
|-------|------|---------|
| `email` | String | unique, lowercase |
| `password` | String | bcrypt hash, `select: false` |
| `firebaseUid` | String | sparse unique, cho social login |
| `provider` | String | `local` / `google` / `facebook` |
| `name` | String | maxlength: 100 |
| `avatar` | String | URL |
| `phone` | String | regex 10–11 số |
| `isActive` | Boolean | Soft delete |
| `role` | String | `user` / `admin` / `moderator` |
| `preferences` | Object | Xem bên dưới |
| `stats` | Object | `{articlesRead, bookmarksCount, lastActiveAt}` |

**preferences:**
```
notifications: { pushEnabled, emailEnabled, breakingNews }
display:        { darkMode, textSize, autoRefresh }
favoriteCategories, favoriteSources
```

---

### Bookmark (`bookmarks`)

| Field | Type | Ghi chú |
|-------|------|---------|
| `userId` | ObjectId | ref: User |
| `articleId` | String | — |
| `articleData` | Object | Cache: title, summary, imageUrl, category, source |
| `note` | String | maxlength: 500 |
| `folder` | String | default: "default" |
| `tags` | String[] | — |

**Index unique:** `{userId, articleId}`

---

### ReadingHistory (`reading_histories`)

| Field | Type | Ghi chú |
|-------|------|---------|
| `userId` | ObjectId | ref: User |
| `articleId` | String | — |
| `articleData` | Object | Cache bài viết |
| `readingProgress` | Number | 0–100% |
| `scrollPosition` | Number | Vị trí scroll |
| `timeSpent` | Number | Giây |
| `completedReading` | Boolean | ≥ 90% → true |
| `firstReadAt` | Date | — |
| `lastReadAt` | Date | — |
| `readCount` | Number | Số lần đọc |
| `device` | String | `mobile/tablet/desktop/unknown` |

**Index unique:** `{userId, articleId}`

---

### Reaction (`reactions`)

| Field | Type | Ghi chú |
|-------|------|---------|
| `userId` | ObjectId | ref: User |
| `articleId` | String | — |
| `reactionType` | String | `like/love/dislike/share` |
| `metadata` | Object | `{platform, note}` cho share |

**Index unique:** `{userId, articleId, reactionType}`

---

### UserPreference (`user_preferences`)

| Field | Type | Ghi chú |
|-------|------|---------|
| `userId` | ObjectId | unique, ref: User |
| `categoryInterests` | Map\<String, Number\> | Score 0–100 |
| `sourceInterests` | Map\<String, Number\> | Score 0–100 |
| `tagInterests` | Map\<String, Number\> | Score 0–100 |
| `explicitPreferences` | Object | favoriteCategories, blockedSources, ... |
| `behavior` | Object | totalArticlesRead, totalTimeSpent, completionRate |
| `settings` | Object | Xem bên dưới |

**settings:**
```
enablePersonalization: Boolean (default: true)
diversityFactor:       Number  (0–1, default: 0.3)
recencyWeight:         Number  (0–1, default: 0.4)
popularityWeight:      Number  (0–1, default: 0.2)
```

---

## Middleware

### `middleware/auth.js`

| Hàm | Mục đích |
|-----|---------|
| `authMiddleware` | Bắt buộc có JWT — đặt `req.user`, `req.userId` |
| `optionalAuth` | Tuỳ chọn JWT — không fail nếu thiếu token |
| `checkRole(...roles)` | Kiểm tra role sau khi auth |
| `generateToken(userId)` | Tạo access token (7 ngày) |
| `generateRefreshToken(userId)` | Tạo refresh token (30 ngày) |
| `verifyRefreshToken(token)` | Xác minh refresh token |

**Token đặt trong header:**
```
Authorization: Bearer <token>
```

---

## Services

### `services/recommendationService.js`

Engine tính điểm và gợi ý bài viết dựa trên:
- Interest scores (category, source, tag)
- Recency weight — ưu tiên bài mới
- Popularity weight — ưu tiên bài nhiều lượt xem
- Diversity factor — tránh lặp lại quá nhiều cùng chủ đề
- Explicit blocks — bỏ qua danh mục/nguồn bị chặn

---

## Biến môi trường

**File:** `.env` (không commit lên git)

```env
NODE_ENV=development
PORT=3000

# MongoDB
MONGODB_URI=mongodb+srv://<user>:<pass>@cluster.mongodb.net/vnews

# JWT
JWT_SECRET=<secret>
JWT_REFRESH_SECRET=<refresh-secret>
JWT_EXPIRES_IN=7d

# Firebase Admin SDK
FIREBASE_PROJECT_ID=news-bynam
FIREBASE_CLIENT_EMAIL=firebase-adminsdk-...@....iam.gserviceaccount.com
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
```

---

## Indexes quan trọng

```
Article:        url (unique) · {source, category} · crawl_timestamp DESC · text search
User:           email (unique) · stats.lastActiveAt DESC
Bookmark:       {userId, articleId} (unique) · {userId, createdAt}
ReadingHistory: {userId, articleId} (unique) · {userId, lastReadAt}
Reaction:       {userId, articleId, reactionType} (unique) · {articleId, reactionType}
UserPreference: userId (unique)
```
