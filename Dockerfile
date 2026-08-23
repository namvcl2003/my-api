# syntax=docker/dockerfile:1
#
# Backend my-api — Node.js/Express + worker Python thường trực (semantic search, gợi ý cá nhân hoá
# Two-Tower, gợi ý sửa lỗi chính tả). Build 2 giai đoạn: "builder" cài công cụ biên dịch (chỉ cần
# lúc build, vd sentencepiece có thể cần compile), "runtime" là image cuối, không có build-essential
# nên nhẹ hơn đáng kể.
#
# Cách build + chạy (models/ KHÔNG nằm trong image — xem .dockerignore — phải mount lúc chạy):
#   docker build -t my-api .
#   docker run -d \
#     --name my-api \
#     -p 3000:3000 \
#     --env-file .env \
#     -v "$(pwd)/models:/app/models:ro" \
#     my-api
#
# Đổi PYTHON_BIN/TWO_TOWER_PYTHON_BIN/SEMANTIC_PYTHON_BIN/NLP_SUGGEST_PYTHON_BIN trong .env nếu
# muốn trỏ sang python khác — mặc định image đã set PYTHON_BIN=/opt/venv/bin/python (venv có sẵn
# torch/transformers/sentence-transformers), không cần override trừ khi có nhu cầu đặc biệt.

# ── Stage 1: builder ──────────────────────────────────────────────────────────
FROM node:20-bookworm-slim AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 \
      python3-venv \
      python3-pip \
      build-essential \
    && rm -rf /var/lib/apt/lists/*

# Venv riêng thay vì cài python package thẳng vào hệ thống — Debian 12 (bookworm) mặc định chặn
# `pip install` global (PEP 668 "externally managed environment"). Venv cũng là cách gọn nhất để
# copy nguyên cụm dependency Python sang stage runtime ở dưới.
RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

WORKDIR /app

# Cài Python deps trước (đổi hiếm, cache Docker layer hiệu quả nhất khi chỉ sửa code).
COPY requirements-ml.txt ./
# torch CPU-only trước — bản mặc định trên PyPI kéo theo CUDA runtime nặng thêm vài GB, không cần
# thiết vì mọi worker Python trong dự án đều chạy CPU (không có GPU trong container). Dùng
# --extra-index-url (BỔ SUNG index PyTorch, không thay hẳn PyPI mặc định) chứ không phải
# --index-url — trên kiến trúc aarch64 (Apple Silicon build qua Docker Desktop), index CPU của
# PyTorch thiếu wheel sẵn cho vài dependency phụ (vd typing-extensions), pip phải build từ source
# và cần flit_core — gói này chỉ có trên PyPI mặc định, không có trên index PyTorch, nên nếu dùng
# --index-url (giới hạn CHỈ index đó) sẽ lỗi "No matching distribution found for flit_core".
# pip thấy torch đã thoả điều kiện >=2.2.0 ở requirements-ml.txt nên không cài đè lại.
RUN pip install --no-cache-dir torch --extra-index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir -r requirements-ml.txt

# Cài Node deps (tách layer riêng theo package*.json, không phụ thuộc vào phần code còn lại).
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

# ── Stage 2: runtime ──────────────────────────────────────────────────────────
FROM node:20-bookworm-slim AS runtime

# Chỉ cần python3 để CHẠY — pip/venv-tools/build-essential đã làm xong việc ở stage builder,
# không copy qua đây, giữ image runtime gọn hơn.
RUN apt-get update && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/*

ENV PATH="/opt/venv/bin:$PATH" \
    PYTHON_BIN=/opt/venv/bin/python \
    NODE_ENV=production \
    PORT=3000

WORKDIR /app

COPY --from=builder /opt/venv /opt/venv
COPY --from=builder /app/node_modules ./node_modules
COPY . .

# models/ và data/ bị loại khỏi build context (xem .dockerignore, có giải thích lý do) — tạo sẵn
# thư mục rỗng để mount volume vào, tránh lỗi "no such file or directory" nếu code nào đó gọi
# fs.existsSync trước khi kiểm tra nội dung bên trong. logs/ tạo sẵn phòng trường hợp cần sau này,
# hiện server.js không ghi log ra file.
RUN mkdir -p models data logs

# Image node chính thức có sẵn user "node" (uid 1000) — chạy bằng user thường thay vì root, đúng
# khuyến nghị bảo mật container. Đã kiểm tra kỹ toàn bộ file/thư mục trong repo không còn quyền hạn
# chế bất thường (chỉ chủ sở hữu đọc được) trước khi viết Dockerfile này — nếu về sau gặp lỗi EACCES
# lúc container khởi động, khả năng cao là quyền file trên máy host bị lỗi tương tự, kiểm tra lại
# bằng `find . -perm -700 -a ! -perm -044` trước khi nghi ngờ Dockerfile.
RUN chown -R node:node /app
USER node

EXPOSE 3000

# GET /api/health đã có sẵn (routes/health.js) — kiểm tra kết nối DB thật, không chỉ "tiến trình
# còn sống". Dùng node thay vì cài thêm curl/wget chỉ để phục vụ healthcheck.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "server.js"]
