// config/firebase.js - Firebase Admin SDK initialization

const admin = require('firebase-admin');

let firebaseApp = null;

const initFirebase = () => {
  if (firebaseApp) return firebaseApp;

  try {
    // Option 1: Dùng service account file (recommended cho production)
    // Download từ Firebase Console > Project Settings > Service accounts
    const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;

    if (serviceAccountPath) {
      const serviceAccount = require(serviceAccountPath);
      firebaseApp = admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
      });
    }
    // Option 2: Dùng environment variables
    else if (process.env.FIREBASE_PROJECT_ID) {
      firebaseApp = admin.initializeApp({
        credential: admin.credential.cert({
          projectId: process.env.FIREBASE_PROJECT_ID,
          clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
          // Thay \n thành newline thực sự trong private key
          privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
        }),
      });
    } else {
      console.warn('⚠️  Firebase chưa được cấu hình. Social login sẽ không hoạt động.');
      console.warn('   Thêm FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY vào .env');
      return null;
    }

    console.log('✅ Firebase Admin SDK đã khởi tạo');
    return firebaseApp;
  } catch (error) {
    console.error('❌ Lỗi khởi tạo Firebase Admin:', error.message);
    return null;
  }
};

// Verify Firebase ID token từ client
const verifyFirebaseToken = async (idToken) => {
  const app = initFirebase();
  if (!app) {
    throw new Error('Firebase chưa được cấu hình');
  }

  try {
    const decodedToken = await admin.auth().verifyIdToken(idToken);
    return decodedToken;
  } catch (error) {
    throw new Error('Firebase token không hợp lệ: ' + error.message);
  }
};

module.exports = { initFirebase, verifyFirebaseToken };
