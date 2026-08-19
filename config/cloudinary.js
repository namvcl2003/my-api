// config/cloudinary.js - Cloudinary SDK initialization cho upload ảnh bài viết

const cloudinary = require('cloudinary').v2;

let configured = false;

function initCloudinary() {
  if (configured) return cloudinary;

  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = process.env;

  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
    console.warn('⚠️  Thiếu CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET trong .env — upload ảnh sẽ lỗi');
    return cloudinary;
  }

  cloudinary.config({
    cloud_name: CLOUDINARY_CLOUD_NAME,
    api_key: CLOUDINARY_API_KEY,
    api_secret: CLOUDINARY_API_SECRET,
    secure: true,
  });
  configured = true;
  return cloudinary;
}

module.exports = { initCloudinary };
