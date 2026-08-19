# Phân tích Backend — VNNews API

> Tài liệu phân tích kiến trúc kỹ thuật của backend Node.js/Express/MongoDB phục vụ hệ thống
> tòa soạn điện tử VNNews (crawler + kiểm duyệt + app đọc báo Flutter). Viết dựa trên đối chiếu
> trực tiếp với mã nguồn tại thời điểm biên soạn — không suy đoán.
>
> File này bổ sung cho `BACKEND_GUIDE.md` (đã lỗi thời — chỉ mô tả phần lõi ban đầu: 3 role,
> chưa có admin/kiểm duyệt/crawler/NLP/chat...). Coi file này là nguồn tham khảo chính.

---

## Mục lục

1. [Tổng quan hệ thống](#1-tổng-quan-hệ-thống)
2. [Cấu trúc thư mục](#2-cấu-trúc-thư-mục)
3. [Middleware & vòng đời request](#3-middleware--vòng-đời-request)
4. [Mô hình phân quyền](#4-mô-hình-phân-quyền)
5. [Models — lược đồ dữ liệu](#5-models--lược-đồ-dữ-liệu)
6. [Routes công khai (app đọc báo)](#6-routes-công-khai-app-đọc-báo)
7. [Routes quản trị (tòa soạn)](#7-routes-quản-trị-tòa-soạn)
8. [Luồng nghiệp vụ chính](#8-luồng-nghiệp-vụ-chính)
9. [Pipeline crawler & NLP (Python)](#9-pipeline-crawler--nlp-python)
10. [Search, gợi ý & xếp hạng](#10-search-gợi-ý--xếp-hạng)
11. [Services nền (schedulers, push, worker con)](#11-services-nền-schedulers-push-worker-con)
12. [Vận hành & độ bền](#12-vận-hành--độ-bền)
13. [Nhận xét kiến trúc](#13-nhận-xét-kiến-trúc)

---

## 1. Tổng quan hệ thống

| | |
|---|---|
| Runtime | Node.js + Express 4.18, `server.js` là entry point duy nhất |
| Database | MongoDB (Mongoose 8.0), 1 connection pool (`maxPoolSize: 10`), tự reconnect |
| Auth | JWT tự ký (access 7 ngày qua `JWT_EXPIRES_IN`, refresh 30 ngày) + Firebase Admin SDK cho social login |
| Cổng | `PORT` (mặc định 3000), bind `0.0.0.0` |
| Rate limit | 100 req/15 phút/IP (prod) · 1000 req/15 phút (dev), áp cho toàn bộ `/api/*` |
| Thành phần khác | Python crawler (`crawler/Crawformongo.py`, 4240 dòng) + NLP worker (`crawler/nlp_worker.py`) + các script ML (`ml/*.py`) chạy như **subprocess con** do Node spawn, không phải service độc lập |
| Vai trò backend | Vừa là REST API cho app Flutter (độc giả), vừa là REST API cho trang quản trị Flutter Web (tòa soạn) — **cùng 1 server, tách bằng prefix `/api/admin` + middleware phân quyền**, không phải 2 backend riêng |

Đây không phải một CRUD API đơn thuần cho tin tức — phần lớn khối lượng code (routes/admin, services, crawler, ml) phục vụ một **quy trình tòa soạn có kiểm duyệt** (draft → kiểm duyệt → xuất bản → có thể gỡ/đính chính) cộng một **pipeline ML nội bộ** (phân loại chủ đề, tóm tắt, embedding ngữ nghĩa, gộp sự kiện, gợi ý cá nhân hóa) — không gọi ra API AI bên ngoài nào.

---

## 2. Cấu trúc thư mục

```
my-api/
├── server.js                  # Entry point: middleware stack, DB connect, mount routes, cron nội bộ
├── config/
│   ├── category-aliases.json  # Bảng alias category — DÙNG CHUNG giữa Node và Python (nlp_worker.py)
│   ├── cloudinary.js / firebase.js / mail.js / swagger.js
├── middleware/
│   ├── auth.js                # authMiddleware, optionalAuth, checkRole, generate/verify token
│   └── roleGates.js           # 4 tổ hợp gate dựng sẵn trên auth.js — mọi route admin dùng lại
├── models/                    # 25 Mongoose model (chi tiết mục 5)
├── routes/                    # Routes công khai (app đọc báo) — 15 file
│   └── admin/                 # Routes quản trị — 18 file theo domain + index.js mount gộp
├── services/                  # 13 service: crawler manager, scheduler, recommender, push, NLP suggest...
├── crawler/                   # Python: crawl RSS+scrape, NLP worker, event clustering
├── ml/                        # Python: train/infer PhoBERT, two-tower recommender, embeddings
├── scripts/                   # Seed, backfill, export dataset, audit — chạy tay qua npm script
└── utils/                     # Helper dùng chung (vd. moderationRules.js — sensitive keyword cache)
```

**Điểm đáng chú ý:** `routes/admin.js` (file đơn 4393 dòng/87 route) đã được **tách thành `routes/admin/*.js` theo domain** từ trước — comment đầu `routes/admin/index.js` ghi rõ lý do. Node tự resolve `require('./routes/admin')` vào `routes/admin/index.js` nên `server.js` không cần sửa gì khi tách. Đây là refactor đã hoàn tất, không phải đang dang dở.

---

## 3. Middleware & vòng đời request

```
Helmet (CSP tắt) → CORS → Rate limit (/api) → body-parser (JSON 10MB) → compression → morgan
   → [requireDatabase cho mọi /api/* trừ /health, /images]
   → route handler → 404 handler → global error handler
```

Chi tiết đáng chú ý trong `server.js`:

- **`requireDatabase`**: mount ngay sau `/api/health` và `/api/images` (2 route này KHÔNG cần DB) nhưng trước mọi route khác — nếu Mongo mất kết nối, toàn bộ API còn lại trả `503 DB_UNAVAILABLE` thay vì để mỗi route tự crash hoặc treo.
- **Tự reconnect có backoff cố định**: `scheduleDbReconnect()` dùng `MONGODB_RETRY_MS` (mặc định 15s), khi reconnect thành công sẽ tự nạp lại `refreshSensitiveKeywordsCache()`, `crawlerScheduler`, `notificationDigestScheduler` — tránh tình trạng "DB sống lại nhưng scheduler nội bộ vẫn coi như đã tắt".
- **2 cron nội bộ chạy bằng `setInterval` thô (không qua `node-cron`)**, mỗi phút:
  - `processScheduledArticles()` — tự chuyển `moderation_status: 'scheduled' → 'approved'` khi `scheduled_publish_at` đến giờ. Dùng `findOneAndUpdate` kèm điều kiện `moderation_status: 'scheduled'` làm atomic-guard, chống đua với thao tác hủy lịch thủ công xảy ra đúng lúc.
  - `processScheduledNotifications()` — gửi các `AdminNotification` ở trạng thái `scheduled` đã đến giờ, dùng chung `pushNotificationService` (audience resolution) để không lặp logic đã có ở nơi gửi thủ công.
- **Graceful shutdown** (`SIGTERM`/`SIGINT`): dừng 2 scheduler, dừng crawler/NLP worker con (`crawlerManager.stopCrawler()/stopNlpWorker()`), đóng HTTP server rồi mới đóng Mongo connection, có timeout ép thoát sau 10s nếu treo.
- **Auth middleware có timeout cứng** (`middleware/auth.js`): mọi lần tra `User.findById` trong `authMiddleware`/`optionalAuth` được bọc `withTimeout(..., 6000, 'AUTH_DB_TIMEOUT')` — nếu Mongo phản hồi chậm, trả `503 DB_TIMEOUT` thay vì để request treo vô thời hạn.

---

## 4. Mô hình phân quyền

`models/User.js` định nghĩa **5 role**: `user`, `moderator`, `chief_editor`, `editor_in_chief`, `admin`. `middleware/roleGates.js` dựng sẵn 4 tổ hợp gate lồng nhau (không phải 4 role độc lập — là 4 *ngưỡng* trên cùng 1 thang quyền), khớp 1-1 với hàm phía Flutter (`admin_permissions.dart`):

| Gate | Roles | Ý nghĩa nghiệp vụ |
|---|---|---|
| `staffAccess` | admin, editor_in_chief, chief_editor, moderator | Mọi nhân sự tòa soạn — vào được trang quản trị |
| `chiefEditorAccess` | admin, editor_in_chief, chief_editor | TKTS trở lên — duyệt bài nhạy cảm/đã leo cấp |
| `editorInChiefAccess` | admin, editor_in_chief | Chỉ TBT — quyết định cuối cùng |
| `systemAdminAccess` | admin | Chỉ quản trị hệ thống |

**Quy tắc nghiệp vụ cứng đáng chú ý nhất trong toàn hệ thống**: gỡ bài (`POST /moderation/:id/unpublish`), khôi phục (`/republish`), và toàn bộ vòng đời **Revision Request** (tạo/duyệt/yêu cầu sửa thêm/hủy) đều gate ở `editorInChiefAccess` — **`chief_editor` (TKTS) không có quyền này dù đứng ngay dưới TBT trong sơ đồ tổ chức**. Đây là chủ đích, không phải thiếu sót: comment trong `roleGates.js` dẫn thẳng tới đặc tả nghiệp vụ (nguyên tắc trách nhiệm pháp lý — quyết định gỡ/đính chính phải do người đứng đầu tòa soạn ra). Lịch (`schedule`/`cancel-schedule`) thì mở tới `chiefEditorAccess`.

`checkRole()` trong `middleware/auth.js` là hàm kiểm tra role gốc — mọi gate trong `roleGates.js` chỉ là tổ hợp `[authMiddleware, checkRole(...)]` dựng sẵn, không có logic phân quyền riêng nào nằm rải rác ở từng route (đã từng bị vậy — xem mục 13).

---

## 5. Models — lược đồ dữ liệu

25 model, có thể nhóm theo domain:

### 5.1 Người dùng & quyền

**`User`** (`users`) — email/password (bcrypt, `select:false`) hoặc `firebaseUid` (Google/Facebook, `sparse unique`); `role` (5 giá trị, mục 4); `preferences` (favoriteCategories/Sources, notifications, display); `stats.lastActiveAt`; `isPremium`/`premiumExpiresAt` (xác thực qua StoreKit **phía client**, chưa có App Store Server API do dự án chưa có tài khoản Apple Developer trả phí — ghi chú rõ trong code là điểm cần nâng cấp khi có điều kiện); `fcmTokens[]` (đa thiết bị); `locked` tách biệt với `isActive` (2 cơ chế khóa khác nhau).

**`UserPreference`** (`user_preferences`) — hồ sơ sở thích ngầm định cho recommender: `categoryInterests`/`sourceInterests`/`tagInterests` là `Map<String, Number>` điểm 0–100. Điểm đáng chú ý: key Map được `sanitizeMapKey()` thay `.` → `·` vì Mongoose Map không cho phép key chứa dấu chấm, mà dữ liệu thật có category/tag dạng `"công an tp.hcm"`. `updateFromHistory()` gộp tín hiệu từ `ReadingHistory` + `Reaction` + `Bookmark` **trong bộ nhớ** rồi `save()` đúng 1 lần (không ghi DB tuần tự từng tín hiệu).

### 5.2 Nội dung

**`Article`** (`news_articles`, **34.5K — model lớn nhất hệ thống**) — `_id` là MD5 hash của URL (không dùng ObjectId). Điểm thiết kế quan trọng nhất: **`INTERNAL_ONLY_FIELDS`** — danh sách ~30 field nghiệp vụ nội bộ (lịch sử sửa, lý do gỡ, người duyệt, embedding, model phân loại...) không bao giờ lộ ra API công khai, thực thi qua `stripInternalFields()`/`PUBLIC_FIELD_EXCLUSION`/`PUBLIC_FIELD_PROJECTION_EXCLUDE` áp dụng nhất quán ở mọi điểm trả dữ liệu công khai (kể cả pipeline aggregate).

`moderation_status` có **6 giá trị**: `pending` (mặc định) → `approved`/`rejected`, hoặc `unpublished` (đã xuất bản rồi gỡ — khác bản chất `rejected`), `scheduled` (chờ tự động chuyển `approved`), `draft` (BTV tự soạn, chưa gửi duyệt, không vào hàng chờ). Có `publishableQuery()` — static method định nghĩa **duy nhất một nơi** điều kiện "bài coi là công khai được": `crawl_status ∈ {success,partial}` ∧ `nlp_status='done'` ∧ `summary_status='done'` ∧ `moderation_status='approved'` ∧ không bị ẩn trang chủ ∧ không phải bản trùng — mọi route đọc công khai đều gọi lại đúng hàm này, không viết lại điều kiện.

`category` là enum 22 giá trị thô (khớp nhãn crawler/NLP gán trực tiếp), nhưng **danh mục chuẩn hiển thị chỉ còn 4 nhóm gộp** qua `CATEGORY_ALIASES` (đọc từ `config/category-aliases.json`, dùng chung với Python): `Kinh tế←Kinh doanh`, `Quốc tế←Thế giới`, `Khoa học←{Công nghệ, Khoa học công nghệ, Số hóa}`, `Khác←{Ý kiến, Tâm sự, Góc nhìn}`. `category_id` (ref `Category`) chỉ được set cho bài đi qua admin UI hoặc backfill — **không phải nguồn lọc chính**, mọi filter vẫn dùng chuỗi `category` gốc.

`buildHomepageFeed()` là static method dựng feed trang chủ bằng aggregation pipeline riêng (không dùng `findByFilters` thường): thử 3 cửa sổ thời gian tăng dần (30/90/365 ngày) tới khi đủ ứng viên, tính `ranking_score = recency×0.60 + popularity×0.25 + quality×0.12 + editorial_boost×0.20 + jitter`, rồi `balanceArticlesBySource()` chọn ngẫu nhiên có trọng số (không phải top-N cố định) và giới hạn tối đa liên tiếp cùng 1 nguồn — mục đích để trang chủ *thực sự* đổi khác giữa các lần refresh.

Có 2 nhật ký chỉnh sửa tách biệt dễ nhầm: `edit_history` ghi **mọi** lần sửa kể cả khi bài chưa xuất bản; `correction_history` chỉ ghi khi bài **đã** công khai (phục vụ hiển thị nhãn "Đã cập nhật" cho độc giả).

**`Category`** / **`Tag`** (chuẩn hóa, có `slug`, `articleCount`) — độc lập với chuỗi `category` thô trên `Article`.

**`EventCluster`** (`event_clusters`) — gộp nhiều bài cùng 1 sự kiện thời sự (từ `event_clustering.py`), có `cluster_score`, `is_featured`, `status` (active/ended/archived).

### 5.3 Tương tác độc giả

**`Bookmark`**, **`Reaction`** (`like/love/dislike/share`, unique theo `{userId, articleId, reactionType}` — 1 user có thể vừa like vừa share cùng 1 bài), **`ReadingHistory`** (collection Mongo thật là **`readinghistories`** — tên số nhiều tự động của Mongoose, **không phải** `reading_histories` như một số tài liệu cũ từng ghi nhầm) — đều cache sẵn `articleData` (title/summary/category...) để tránh join lại `Article` mỗi lần hiển thị danh sách.

**`RecommendationEvent`** (`recommendation_events`) — nhật ký hành vi chi tiết cho recommender (impression/click/read/bookmark/reaction/comment/skip), tự gán `labelWeight` qua `pre('validate')` hook nếu không truyền sẵn. Có cờ `synthetic: true` đánh dấu sự kiện **sinh tổng hợp** để bootstrap dữ liệu train two-tower khi chưa đủ tương tác thật — tách biệt hoàn toàn khỏi hành vi người dùng thật, xóa được độc lập.

### 5.4 Kiểm duyệt & quy trình tòa soạn

**`RevisionRequest`** (mới, tách hẳn khỏi `Article`) — TBT giao 1 bài cần sửa kèm `instructions` + `deadline` cho 1 BTV cụ thể (`assigned_to`); vòng đời `open → submitted → approved/cancelled`; `thread[]` ghi lại từng lượt qua lại (create/submit/request_changes/approve/cancel). Khác biệt có chủ đích với `Article.assigned_to` (chỉ là giao bài đang chờ duyệt, không có hạn chót/hướng dẫn) và với `edit_history`/`correction_history` (chỉ ghi *sau khi* sửa xong, không phải yêu cầu *trước khi* sửa).

**`AuditLog`** — enum `action` đã được đối chiếu thủ công với từng lời gọi `log(req, '...')` thực tế trong code (không suy đoán) — vì trước đó enum lệch với chuỗi truyền vào khiến ~1/3 lệnh gọi tưởng đã log nhưng bị Mongoose validation nuốt âm thầm (không throw, không log lỗi). Đây là một bug thực đã được sửa, không phải thiết kế ban đầu.

**`CategoryCorrection`** (`category_corrections`) — vòng lặp phản hồi (feedback loop): mỗi lần BTV sửa category do AI gán sai, lưu lại `(text, predictedCategory, correctedCategory, classificationMethod)`; định kỳ export qua `scripts/export-category-corrections.js` để fine-tune lại model phân loại, thay vì lỗi lặp lại vô hạn không ai học được gì.

**`Feedback`** (góp ý/báo lỗi từ độc giả) — `ticketId` tự sinh, có thể gắn `articleId` (khi gửi từ nút "Báo lỗi" trên trang bài viết) hoặc để trống (góp ý chung).

### 5.5 Chat nội bộ (tính năng mới nhất)

**`Conversation`** (`type: 'team'|'direct'`) — 1 schema thống nhất cho cả phòng chat chung (singleton, tự tạo lười biếng, không lưu participants — mọi `staffAccess` đều vào được, kiểm tra ở tầng route) lẫn nhắn riêng 1-1 (`participants` luôn đúng 2 phần tử). **`Message`** (`chat_messages`) — không kiểm duyệt nội dung như bình luận công khai, chỉ validate độ dài (đây là công cụ nội bộ). **`ChatReadState`** — theo dõi "đã đọc tới đâu" mỗi user/mỗi conversation mà không cần mảng `readBy` phình to trên từng tin nhắn.

### 5.6 Crawler & hạ tầng ML

**`CrawlerSource`** (nguồn tin, `trustScore`, `crawlFreq`), **`CrawlQueue`** (`crawl_queue`, URL chờ crawl với `status: pending/processing/success/partial/failed/duplicate`), **`CrawlerRun`** (`crawler_runs`, nhật ký mỗi lần chạy — `type` có **3 giá trị**: `crawler`/`nlp`/`event_clustering`, kèm `stats` chi tiết và `logsTail[]` giữ vài dòng log cuối), **`CrawlerSourceTestRun`** (kết quả "test nguồn" thủ công từ admin UI — RSS còn sống không, tỉ lệ scrape thành công).

**`SemanticSearchEvaluation`** — lưu kết quả chạy đánh giá tìm kiếm ngữ nghĩa (mỗi query kèm top-K kết quả, cho phép gắn `manualLabel: relevant/partial/irrelevant` để đánh giá thủ công chất lượng search).

**`SystemSettings`** (singleton `key:'main'`) — toàn bộ tham số vận hành cấu hình được qua admin UI thay vì hardcode: ngưỡng chất lượng/kiểm duyệt, cấu hình cron crawler (`nlpLimit: 0` nghĩa là xử lý hết — trước đây mặc định 100 khiến backlog NLP tích tụ hàng nghìn bài vì tốc độ crawl nhanh hơn nhiều so với tốc độ NLP dọn 100 bài/lần, đã sửa), chiến lược recommender (enum 5 giá trị: `latest/trending/rule_based/two_tower/hybrid`), **blacklist** (tự động từ chối, không vào hàng chờ) tách biệt rõ với **sensitiveKeywords** (chỉ ép leo cấp duyệt, bài vẫn có thể được duyệt bình thường), và cấu hình "nhuận bút" (chỉ tính toán/báo cáo nội bộ, **không** chuyển tiền qua cổng thanh toán nào).

**`AdminNotification`** — push notification quản trị gửi, `type` enum gồm `revision_request`/`escalation` (nhắm đúng 1 người, không bao giờ `audience:'all'`) và `breaking/update/promotion/system`; `SystemAlertAck` — xác nhận cảnh báo hệ thống tổng hợp, khớp theo `alertKey + message` (nếu điều kiện đổi khiến message đổi, ack cũ không khớp nữa và cảnh báo tự hiện lại như sự cố mới).

---

## 6. Routes công khai (app đọc báo)

Không yêu cầu role đặc biệt (một số cần `authMiddleware`, ghi trong bảng), phục vụ app Flutter độc giả:

| Nhóm | File | Route chính |
|---|---|---|
| Auth | `auth.js` (18 route) | register/login/firebase-login/refresh/profile/preferences/avatar/change-password/logout/delete-account |
| Articles | `articles.js` (23 route — nhiều nhất) | list/detail/search/batch/create/update/delete + các endpoint search ngữ nghĩa/gợi ý liên quan (mục 10) |
| Bookmarks | `bookmarks.js` (8) | CRUD + folder + batch-check |
| Reading history | `reading-history.js` (9) | CRUD + stats + streak + batch-check |
| Reactions | `reactions.js` (9) | toggle + đếm + trending |
| Personalization | `personalization.js` (10) | recommendations/interests/feed/trending/similar/settings |
| Notifications | `notifications.js` (6) | danh sách + đánh dấu đã đọc của user |
| Events | `events.js` (2) | danh sách cụm sự kiện + bài theo sự kiện |
| Feedback | `feedback.js` (2) | gửi góp ý/báo lỗi |
| Categories/Sources/Stats/Health/Images | 1 route mỗi file (trừ images: 4) | danh sách tĩnh + proxy ảnh (tránh CORS/hotlink) + health check |

Tổng **~93 route công khai**.

---

## 7. Routes quản trị (tòa soạn)

`routes/admin/index.js` mount 17 sub-router domain vào gốc `/api/admin` (không tách prefix riêng theo domain vì một vài domain — ví dụ `sources.js` — phủ nhiều prefix khác nhau cùng lúc, vd cả `/sources` lẫn `/crawler`). Tổng **~130 route quản trị**, các domain lớn nhất:

| Domain | File | Số route | Gate chủ đạo |
|---|---|---|---|
| Articles (quản trị) | `articles.js` | 11 | `staffAccess`/`isTopTierRole` tùy hành động |
| Moderation | `moderation.js` | 9 | `staffAccess` → `editorInChiefAccess` (gỡ/khôi phục) |
| Revision Requests | `revisionRequests.js` | 6 | `editorInChiefAccess` (tạo/duyệt) + `staffAccess` (nộp) |
| Sources (nguồn + crawler) | `sources.js` | 16 | `chiefEditorAccess`/`systemAdminAccess` |
| Chat nội bộ | `chat.js` | 9 | `staffAccess` |
| Reports | `reports.js` | 8 | `chiefEditorAccess` |
| Notifications | `notifications.js` | 8 | `chiefEditorAccess` |
| Tags | `tags.js` | 8 | `staffAccess`/`chiefEditorAccess` |
| Clusters | `clusters.js` | 9 | `staffAccess` |

**Route đáng chú ý nhất về nghiệp vụ:**
- `POST /moderation/:id/unpublish`, `/republish` — gate `editorInChiefAccess` (chỉ TBT/admin — mục 4).
- `POST /articles/:id/revision-requests`, `/revision-requests/:id/approve`, `/request-changes`, `/cancel` — cũng `editorInChiefAccess`; chỉ `POST /revision-requests/:id/submit` (BTV nộp lại bài đã sửa) mở ở `staffAccess`, tự kiểm tra người gọi đúng là `assigned_to`.
- `POST /moderation/:id/schedule`, `/cancel-schedule` — `chiefEditorAccess` (thấp hơn 1 bậc so với gỡ bài).
- `GET /staff` (`moderation.js`) — danh sách nhân sự để giao việc, gate `chiefEditorAccess`.

---

## 8. Luồng nghiệp vụ chính

**Vòng đời 1 bài viết (crawl → xuất bản):**
```
Crawler (Python) ghi thẳng MongoDB (pymongo, KHÔNG qua Mongoose)
  → moderation_status mặc định TRỐNG (không phải 'pending' — default Mongoose chỉ áp dụng khi
    tạo qua Mongoose; GET /moderation coi trống = chưa quyết định)
  → nlp_status/summary_status: 'pending' → NLP worker xử lý → 'done'
  → BTV/TKTS duyệt qua /moderation: approve → 'approved' | reject → 'rejected' | escalate (leo cấp
    lên chief_editor/admin, không tự duyệt)
  → [tùy chọn] lên lịch xuất bản (chiefEditorAccess) → 'scheduled' → cron mỗi phút tự chuyển 'approved'
  → publishableQuery() quyết định bài có xuất hiện công khai hay không (mục 5.2)
```

**Gỡ bài / đính chính (chỉ TBT):**
```
approved → unpublish (editorInChiefAccess, ghi retraction_reason/retracted_by/retracted_at)
  → 'unpublished' (khác 'rejected' — bài ĐÃ từng công khai)
  → [tùy chọn] republish (editorInChiefAccess) quay lại 'approved'
```

**Yêu cầu chỉnh sửa có cấu trúc (Revision Request):**
```
TBT tạo request (editorInChiefAccess) → gán 1 BTV cụ thể (assigned_to) kèm instructions + deadline
  → status 'open'
  → BTV sửa bài rồi POST .../submit (staffAccess, tự kiểm assigned_to === req.user) → 'submitted'
  → TBT approve (→ 'approved', bài coi như đạt) hoặc request-changes (quay lại chờ BTV sửa thêm,
    thread[] ghi thêm 1 lượt) hoặc cancel (editorInChiefAccess)
```
Bài **không tự động bị gỡ khỏi trạng thái đã duyệt** khi có Revision Request đang mở — đây là quyết định thiết kế có chủ đích (đọc thấy trong luồng, không phải side-effect thiếu sót): request chỉ là kênh giao việc/theo dõi, việc gỡ bài thật sự vẫn phải qua `unpublish` riêng nếu TBT thấy cần.

---

## 9. Pipeline crawler & NLP (Python)

Toàn bộ pipeline ML **chạy on-premise**, không gọi API AI ngoài (OpenAI/Gemini...) — Node spawn các script Python này làm **process con** qua `services/crawlerManager.js`/`nlpSuggestService.js`/`semanticEncoderService.js` (dùng `child_process.spawn`, giao tiếp qua stdout/stderr theo dòng), không phải microservice HTTP riêng.

**`crawler/Crawformongo.py`** (4240 dòng) — crawl RSS (`xml.etree.ElementTree`, không dùng thư viện `feedparser`) + scrape từng bài, ghi thẳng MongoDB qua `pymongo`. `calculate_quality_score()` tính điểm 0–100 theo tiêu chí cộng dồn (title ≥20 ký tự: +20, summary ≥50: +15, content ≥500: +30 hoặc ≥200: +15, có publish_date: +10, có category: +10, có ảnh: +5, có tác giả: +5, có tag: +5), rồi map ra `crawl_status` qua 2 ngưỡng cấu hình được (`CRAWL_SUCCESS_MIN_SCORE=70`, `CRAWL_PARTIAL_MIN_SCORE=40`).

**`crawler/nlp_worker.py`** (1033 dòng) — CLI với `--limit`, `--reprocess`, `--dry-run`, `--model`, `--category-bi-encoder`, `--phobert-category-model`, `--summary-style`. Đảm nhận: phân loại category (PhoBERT fine-tune hoặc bi-encoder, fallback keyword), tóm tắt (ViT5 hoặc fallback extractive), tính `content_hash`/`near_duplicate_hash`/`content_simhash` để lọc trùng.

**`crawler/event_clustering.py`** — gộp bài cùng sự kiện thời sự thành `EventCluster`, ghi `event_id` lên từng `Article`.

**Thư mục `ml/`** — huấn luyện/suy luận offline, chạy tay qua npm script (không nằm trong luồng request): `train_phobert_category.py`/`finetunePhobert.py` (fine-tune phân loại chủ đề — dùng đúng model đang cấu hình `phobert_news_classifier_v3`), `generate_article_embeddings.py` (embedding ngữ nghĩa 768 chiều bằng `vietnamese-bi-encoder`), `train_two_tower_recommender.py`/`infer_two_tower.py` (mô hình gợi ý two-tower), `evaluate_recommender.py`.

Model artifact được lưu ngay trong `models/` (thư mục con `phobert_news_classifier_v2/`, `phobert_news_classifier_v3/`, `vietnamese-bi-encoder/`, `vit5-vietnews/`, `recommender-two-tower/`, `kaggle/`) — trộn chung với model Mongoose trong cùng thư mục `models/`, dễ nhầm lẫn tên nếu không để ý (Mongoose model là file `.js`, ML model là thư mục chứa checkpoint).

---

## 10. Search, gợi ý & xếp hạng

Hệ thống có **3 tầng ranking khác nhau cho 3 use-case khác nhau** — không dùng chung 1 công thức:

**Trang chủ** (`Article.buildHomepageFeed`, mục 5.2): `recency×0.60 + popularity×0.25 + quality×0.12 + editorial_boost×0.20 + jitter`, cộng cân bằng nguồn (`balanceArticlesBySource`, tối đa 2 bài liên tiếp cùng nguồn).

**Tìm kiếm từ khóa** (`Article.findByFilters`, nhánh `search`): kết hợp MongoDB `$text` score (weight title×10/summary×5/content×1 khai báo ở text index) với điểm khớp field thủ công (`exactTitleMatch×8`, token khớp title×1.8, tag×5, category×4, summary phrase×3, token summary×0.7, source×1.5) cộng recency/popularity/quality — công thức: `search_rank = textScore×1.4 + fieldRelevance + recency×1.2 + popularity×0.8 + quality×0.5`. Có fallback sang regex nếu `$text` trả 0 kết quả (dữ liệu tiếng Việt có dấu, full-text index đôi khi bỏ sót).

**Tìm kiếm ngữ nghĩa** (`routes/articles.js`, dùng embedding qua `semanticEncoderService.js`): `semantic_score×0.68 + recency_score×0.17 + popularity_score×0.10 + quality_score_norm×0.05` — semantic áp đảo hẳn các yếu tố khác, khác hẳn tỉ trọng ở tìm kiếm từ khóa thường.

**Gợi ý cá nhân hóa** có 2 chiến lược song song, chọn qua `SystemSettings.recommender.strategy` (5 lựa chọn, `allowClientOverride` cho phép app tự ghi đè):
- **Rule-based** (`services/recommendationService.js`) — điểm từ `UserPreference` (category×0.4 + source×0.2 + tag trung bình×0.3 + tín hiệu phụ) kết hợp `recencyWeight`/`popularityWeight` cấu hình theo user, rồi áp `diversityFactor` để giảm điểm các bài lặp chủ đề.
- **Two-tower** (`services/twoTowerRecommendationService.js`) — mô hình học từ `RecommendationEvent`, trọng số nhãn theo loại tương tác (`click:1, read:1.5, reaction:2, bookmark:2.5`), suy luận qua `infer_two_tower.py`.

`newsReRanker.js` xếp hạng lại theo `ReadingHistory` cho các danh sách liên quan (bài tương tự...).

---

## 11. Services nền (schedulers, push, worker con)

| Service | Vai trò |
|---|---|
| `crawlerManager.js` (450 dòng) | Spawn/quản lý tiến trình `Crawformongo.py`/`nlp_worker.py`, ghi `CrawlerRun`, chống chạy trùng |
| `crawlerSchedulerService.js` | Cron (`node-cron`) chạy crawler tự động theo lịch cấu hình trong `SystemSettings.crawler` |
| `notificationDigestSchedulerService.js` + `notificationDigestService.js` (380 dòng) | Gộp bài mới nổi bật thành 1 thông báo digest định kỳ, tôn trọng `preferences.notifications.pushEnabled` từng user |
| `pushNotificationService.js` | **Điểm dùng chung duy nhất** cho audience resolution + gửi FCM — trước đây mỗi nơi (`routes/admin.js`, `server.js`, digest) tự viết lại logic này, dễ lệch (bug đã sửa: `preferences.notifications.pushEnabled` từng chỉ được tôn trọng ở digest, không ở broadcast admin) |
| `semanticEncoderService.js` (318 dòng) | Giữ 1 tiến trình Python worker sống (`ensureWorker`) để encode câu truy vấn thành embedding mà không phải khởi động lại model mỗi request — có cache theo `normalizeQuery(text)` |
| `nlpSuggestService.js` | Gợi ý category/tag AI ngay trong màn soạn bài thủ công (admin UI), tách khỏi luồng NLP worker crawl hàng loạt |
| `crawlerSourceTestService.js` | "Test nguồn" theo yêu cầu admin — kiểm tra RSS còn sống, tỉ lệ scrape mẫu thành công |
| `recommendationEventService.js` | Ghi `RecommendationEvent` — điểm chèn tín hiệu duy nhất cho cả rule-based lẫn two-tower |
| `semanticSearchEvaluationService.js` | Chạy đánh giá tự động cho tìm kiếm ngữ nghĩa, lưu `SemanticSearchEvaluation` |

---

## 12. Vận hành & độ bền

- **🔴 NGHIÊM TRỌNG: secrets thật đang public trên GitHub ngay lúc này** — `my-api/` là 1 git repo riêng, remote `origin` trỏ tới `github.com/namvcl2003/my-api.git`, và đã xác nhận **repo này ở chế độ public** (`"private": false"` qua GitHub API). `.env` (MongoDB URI, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `FIREBASE_PRIVATE_KEY`, `CLOUDINARY_API_SECRET`, `SMTP_PASSWORD`...) nằm trong commit `8297ef6 "Initial clean commit"` — **đã có sẵn trên `origin/main`**, nghĩa là bất kỳ ai cũng đang đọc được các secret này ngay bây giờ, không phải rủi ro lý thuyết. `.gitignore` có dòng `.env` nhưng chỉ chặn từ lúc thêm vào, không gỡ được lịch sử đã push trước đó. Đây là phát hiện thật, khẩn cấp, **không thuộc phạm vi tài liệu kiến trúc này** — cần xử lý ngay và riêng: rotate toàn bộ secret liên quan (Mongo URI/user password, JWT secrets, Firebase private key, Cloudinary secret, SMTP password), rồi mới tính đến dọn lịch sử git hoặc chuyển repo sang private.
- **Không có test suite thực chất** — `package.json` khai báo `jest`/`supertest` nhưng không tìm thấy thư mục `__tests__` hay file `*.test.js` nào trong `my-api/` khi khảo sát; `npm test` hiện không có gì để chạy.
- **File backup thủ công tích lũy, một phần đã lên git** — 17 file `news_backup_*.json` trong `my-api/` (một số >9MB), trong đó **9 file đã được track trong git** (cùng repo public nói trên) — vừa phình dung lượng repo vừa có thể lộ dữ liệu bài viết nội bộ; nên dọn cùng đợt xử lý `.env`.
- **Error handling tập trung tốt**: global error handler ở `server.js` map đúng 3 loại lỗi Mongoose phổ biến (ValidationError/CastError/duplicate key 11000) thành response chuẩn hóa, tránh lộ stack trace ra ngoài production.
- **Không dùng Redis dù có khai `redisUrl` trong `SystemSettings.integrations`** — trường tồn tại nhưng chưa thấy nơi nào thực sự kết nối/dùng Redis trong `services/`; nhiều khả năng là chỗ chừa sẵn cho tương lai (caching/queue) chứ chưa có hiệu lực.

---

## 13. Nhận xét kiến trúc

**Điểm mạnh:**
- Phân quyền tập trung hoàn toàn vào `roleGates.js` — không có "quyền tự chế" rải rác giữa các route (đã có tiền lệ dọn: comment trong `roleGates.js` ghi rõ *trước đây* logic này lặp lại 4 lần với 2 tên gọi khác nhau, giờ hợp nhất).
- Ranh giới dữ liệu công khai/nội bộ trên `Article` được đặt tên tường minh (`INTERNAL_ONLY_FIELDS`) và **thực thi ở tầng model** thay vì tin tưởng từng route tự `.select()` đúng — khó rò rỉ field nhạy cảm hơn.
- Nhiều quyết định thiết kế phi-hiển-nhiên được ghi chú tại chỗ kèm *lý do lịch sử* (vd. vì sao `nlpLimit` đổi từ 100 → 0, vì sao `AuditLog.action` enum phải đối chiếu thủ công, vì sao blacklist tách khỏi sensitiveKeywords) — hiếm gặp trong một dự án đồ án, giúp code tự giải thích thay vì phải đoán ý đồ.
- `publishableQuery()` và `pushNotificationService` là 2 ví dụ tốt về "một nguồn sự thật" được rút ra sau khi phát hiện logic bị lặp và lệch nhau ở nhiều nơi.

**Điểm cần lưu ý khi phát triển tiếp:**
- `routes/admin/articles.js` và `routes/admin/moderation.js` từng có 4 chỗ dùng mảng role hardcode `['admin', 'chief_editor']` thiếu `editor_in_chief` — một lỗ hổng phân quyền thật (TBT bị chặn nhầm khỏi hành động lẽ ra TBT phải làm được), đã phát hiện và sửa về dùng `isTopTierRole()`/`CHIEF_TIER_ROLES` sẵn có. Đáng để quét lại toàn bộ `routes/` một lượt tìm mảng role hardcode tương tự còn sót, vì đây là dạng lỗi dễ tái diễn khi thêm route mới mà quên dùng gate dựng sẵn.
- Thiếu test tự động (mục 12) là rủi ro lớn nhất về lâu dài, đặc biệt cho các luồng có nhiều nhánh trạng thái (`moderation_status` 6 giá trị, `RevisionRequest` 4 trạng thái) — dễ hồi quy khi sửa mà không có ai/cái gì phát hiện.
- 2 cron nội bộ trong `server.js` dùng `setInterval` thô thay vì `node-cron` (vốn đã là dependency có sẵn, đang dùng cho `crawlerSchedulerService`) — không sai nhưng thiếu nhất quán, và không tự tránh chồng lấp nếu 1 lượt chạy quá 60 giây.
- Model ML (`models/phobert_*`, `models/vietnamese-bi-encoder`...) nằm chung thư mục với Mongoose model (`models/*.js`) — dễ gây nhầm lẫn khi tìm kiếm/đọc code, nên cân nhắc tách sang thư mục riêng (vd. `ml_models/`) nếu có dịp tái cấu trúc.
