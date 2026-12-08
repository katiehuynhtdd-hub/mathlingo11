/* MathLingo · Cấu hình tài khoản (Firebase)
   1) Tạo project tại https://console.firebase.google.com
   2) Project settings → Your apps → Web app (</>) → sao chép firebaseConfig vào đây.
   3) Xem HUONG-DAN-TAI-KHOAN.md để bật Authentication, Firestore và dán firestore.rules.
   Để trống apiKey thì trang vẫn chạy bình thường ở chế độ khách (không có đăng nhập). */
window.MATHLINGO_FIREBASE = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: ""
};

window.MATHLINGO_AUTH = {
  /* Tên đăng nhập được đổi thành email nội bộ: an.nguyen → an.nguyen@mathlingo.com.vn
     (không gửi thư thật, chỉ để Firebase nhận dạng). */
  emailDomain: "mathlingo.com.vn",
  /* Email tài khoản quản trị (tạo trong Firebase → Authentication → Users).
     Phải khớp với email ghi trong hàm isBootstrapAdmin() của firestore.rules.
     Khi đăng nhập trên trang, gõ đầy đủ email này vào ô "Tên đăng nhập". */
  adminEmail: "thaohuynhthithu0612@gmail.com"
};
