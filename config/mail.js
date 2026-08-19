// config/mail.js - SMTP transporter khởi tạo cho gửi email thật (xác thực tài khoản, quên mật
// khẩu). Dùng SMTP chuẩn qua nodemailer thay vì khoá cứng 1 nhà cung cấp — chạy được với
// SendGrid (smtp.sendgrid.net, user "apikey", password = API key), Gmail (smtp.gmail.com + App
// Password), Mailgun, AWS SES SMTP, v.v. chỉ cần đổi biến môi trường.

const nodemailer = require('nodemailer');

let transporter = null;

function initMailer() {
  if (transporter) return transporter;

  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD } = process.env;

  if (!SMTP_HOST || !SMTP_PORT || !SMTP_USER || !SMTP_PASSWORD) {
    console.warn('⚠️  Thiếu SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASSWORD trong .env — gửi email sẽ lỗi');
    return null;
  }

  transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT),
    secure: Number(SMTP_PORT) === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASSWORD },
  });

  return transporter;
}

async function sendMail({ to, subject, html }) {
  const t = initMailer();
  if (!t) {
    throw new Error('Chưa cấu hình dịch vụ gửi email (SMTP_* trong .env)');
  }

  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  await t.sendMail({ from, to, subject, html });
}

module.exports = { initMailer, sendMail };
