/* MathLingo · Tài khoản quản trị / giáo viên / học sinh (Firebase Auth + Firestore)
   - Quản trị (admin): tạo, sửa, khóa tài khoản giáo viên và học sinh; xem tiến độ mọi học sinh.
   - Giáo viên (teacher): tạo học sinh cho lớp mình, xem tiến độ học sinh của mình.
   - Học sinh (student): đăng nhập, tiến độ luyện tập tự đồng bộ lên tài khoản.
   Không có đăng nhập thì trang vẫn chạy như cũ ở chế độ khách. */
(() => {
'use strict';
/* Chạy được cả khi mở trực tiếp file index.html trên máy (file://): Firebase được tải bằng import() động. */
const FB_URL = 'https://www.gstatic.com/firebasejs/10.12.2/';
let initializeApp, getAuth, initializeAuth, inMemoryPersistence, onAuthStateChanged, signInWithEmailAndPassword,
  signOut, createUserWithEmailAndPassword, updatePassword, reauthenticateWithCredential, EmailAuthProvider,
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, serverTimestamp;

const CFG = window.MATHLINGO_FIREBASE || {};
const OPT = Object.assign({ emailDomain: 'mathlingo.com.vn', adminUsername: 'admin', adminEmail: '' }, window.MATHLINGO_AUTH || {});
const configured = !!(CFG.apiKey && CFG.projectId);
const ROLE_VI = { admin: 'Quản trị', teacher: 'Giáo viên', student: 'Học sinh' };
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/;

let auth = null, auth2 = null, db = null;
/* fbState: unconfigured | loading | ready | error */
let fbState = configured ? 'loading' : 'unconfigured', fbError = '';

const A = {
  user: null,          // hồ sơ người đang đăng nhập {uid, username, displayName, role, ...}
  view: 'list',        // trang quản lý: list | create | bulk | student
  users: null,         // danh sách tài khoản đã tải
  progress: {},        // username -> items
  loading: false,
  msg: null,           // {type:'ok'|'err', text}
  created: [],         // tài khoản vừa tạo (để in / tải CSV)
  filter: { role: 'all', cls: 'all', q: '' },
  editing: null,
  detail: null,
  busy: ''
};

/* ---------- tiện ích ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toEmail = u => (String(u).includes('@') ? String(u) : `${u}@${OPT.emailDomain}`).trim().toLowerCase();
const adminEmail = () => String(OPT.adminEmail || toEmail(OPT.adminUsername)).trim().toLowerCase();
const cleanUser = u => String(u || '').trim().toLowerCase();
const rerender = () => { try { render(); } catch (e) { console.error(e); } };
const isAdmin = () => A.user?.role === 'admin';
const isTeacher = () => A.user?.role === 'teacher';
const canManage = () => isAdmin() || isTeacher();
function genPassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const arr = new Uint32Array(8); crypto.getRandomValues(arr);
  return Array.from(arr, n => chars[n % chars.length]).join('');
}
function fmtTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  return d.toLocaleDateString('vi-VN') + ' ' + d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}
function tsToMs(t) { return t?.toMillis ? t.toMillis() : (typeof t === 'number' ? t : 0); }
function errText(e) {
  const c = e?.code || '';
  const map = {
    'auth/invalid-credential': 'Sai tên đăng nhập hoặc mật khẩu.',
    'auth/wrong-password': 'Sai tên đăng nhập hoặc mật khẩu.',
    'auth/user-not-found': 'Sai tên đăng nhập hoặc mật khẩu.',
    'auth/invalid-email': 'Tên đăng nhập không hợp lệ.',
    'auth/email-already-in-use': 'Tên đăng nhập này đã tồn tại.',
    'auth/weak-password': 'Mật khẩu cần ít nhất 6 ký tự.',
    'auth/too-many-requests': 'Thao tác quá nhiều lần. Vui lòng đợi vài phút rồi thử lại.',
    'auth/network-request-failed': 'Mất kết nối mạng.',
    'auth/requires-recent-login': 'Vui lòng đăng nhập lại rồi thử lần nữa.',
    'auth/operation-not-allowed': 'Chưa bật đăng nhập Email/Password trong Firebase.',
    'auth/unauthorized-domain': 'Tên miền này chưa được thêm vào Authorized domains của Firebase.',
    'permission-denied': 'Không có quyền thực hiện (kiểm tra lại firestore.rules).'
  };
  return map[c] || e?.message || String(e);
}
function setMsg(type, text) { A.msg = { type, text }; }
function msgBox() {
  if (!A.msg) return '';
  const m = A.msg;
  return `<div class="ml-msg ${m.type === 'ok' ? 'ok' : 'err'}" role="status">${esc(m.text)}</div>`;
}

/* ---------- tiến độ ---------- */
function guestProgress() { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; } }
function userKey() { return A.user ? `${KEY}:${A.user.username}` : KEY; }
function localUserProgress() { try { return JSON.parse(localStorage.getItem(userKey()) || '{}') || {}; } catch (e) { return {}; } }
function mergeItems(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) {
    const x = out[k];
    out[k] = !x ? v : { attempts: Math.max(x.attempts || 0, v.attempts || 0), best: !!(x.best || v.best), last: Math.max(x.last || 0, v.last || 0) };
  }
  return out;
}
async function loadMyProgress() {
  const ref = doc(db, 'progress', A.user.username);
  let cloud = {};
  try { const snap = await getDoc(ref); if (snap.exists()) cloud = snap.data().items || {}; } catch (e) { console.warn('Không tải được tiến độ', e); }
  const local = localUserProgress();
  const merged = mergeItems(cloud, local);
  st.progress = merged;
  try { localStorage.setItem(userKey(), JSON.stringify(merged)); } catch (e) { }
  if (Object.keys(merged).length > Object.keys(cloud).length) {
    try { await setDoc(ref, { uid: A.user.uid, username: A.user.username, items: merged, updatedAt: serverTimestamp() }, { merge: true }); } catch (e) { console.warn(e); }
  }
}
async function onRecord(k, v) {
  if (!A.user || !db) return;
  try {
    await setDoc(doc(db, 'progress', A.user.username),
      { uid: A.user.uid, username: A.user.username, items: { [k]: v }, updatedAt: serverTimestamp() }, { merge: true });
  } catch (e) { console.warn('Chưa đồng bộ được tiến độ (sẽ thử lại lần đăng nhập sau).', e); }
}
/* Tổng số câu hỏi có thể luyện của mỗi chương — giống cách app.js tính. */
function chapterTotals() {
  const saved = st.lesson; st.lesson = 'all';
  const out = {};
  try {
    for (const c of D.chapters) {
      const vocabQs = c.id === 2 ? [...D.chapter2.quiz.filter(q => q.kind === 'meaning'), ...vocabPractice(c)]
        : [...D.questions.filter(q => q.chapter === c.id && q.kind === 'meaning'), ...vocabPractice(c)];
      const keys = [...vocabQs.map(q => `${c.id}-vocab-${q.id}`), ...chapterQuiz(c).map(q => `${c.id}-math-${q.id}`)];
      out[c.id] = keys;
    }
  } finally { st.lesson = saved; }
  return out;
}
function summarize(items) {
  const v = Object.values(items || {});
  return {
    done: v.filter(x => x.best).length,
    tried: v.length,
    attempts: v.reduce((n, x) => n + (x.attempts || 0), 0),
    last: v.reduce((m, x) => Math.max(m, x.last || 0), 0)
  };
}

/* ---------- đăng nhập / đăng xuất ---------- */
async function loadProfile(fbUser) {
  const ref = doc(db, 'users', fbUser.uid);
  let snap = await getDoc(ref);
  const uname = (fbUser.email || '').split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 30) || 'admin';
  if (!snap.exists() && (fbUser.email || '').toLowerCase() === adminEmail()) {
    /* Lần đầu quản trị viên đăng nhập: tự tạo hồ sơ admin (firestore.rules chỉ cho phép đúng email này). */
    await setDoc(ref, { username: uname, displayName: 'Quản trị viên', role: 'admin', className: '', teacherUid: '', disabled: false, createdAt: serverTimestamp(), createdBy: fbUser.uid });
    snap = await getDoc(ref);
  }
  if (!snap.exists()) throw { message: 'Tài khoản chưa được cấp hồ sơ trên MathLingo. Liên hệ quản trị viên.' };
  const p = snap.data();
  if (p.disabled) throw { message: 'Tài khoản này đang bị khóa. Liên hệ giáo viên hoặc quản trị viên.' };
  return { uid: fbUser.uid, ...p };
}

function resetSession() {
  P.list = null; P.editing = null; P.expanded = new Set();
  A.users = null; A.progress = {}; A.created = []; A.editing = null; A.detail = null;
  A.view = 'list'; A.filter = { role: 'all', cls: 'all', q: '' };
}
function startAuthListener() {
  onAuthStateChanged(auth, async fbUser => {
    resetSession();
    if (!fbUser) {
      A.user = null; A.users = null; A.progress = {};
      st.progress = guestProgress();
      if (['manage', 'account'].includes(st.tab)) st.tab = 'login';
      rerender();
      loadPosts();
      return;
    }
    try {
      A.user = await loadProfile(fbUser);
      await loadMyProgress();
      updateDoc(doc(db, 'users', fbUser.uid), { lastLogin: serverTimestamp() }).catch(() => { });
      if (st.tab === 'login') { st.tab = canManage() ? 'manage' : 'vocab'; st.chapter = 0; A.view = 'list'; if (canManage()) loadUsers(); }
    } catch (e) {
      setMsg('err', errText(e));
      A.user = null;
      await signOut(auth).catch(() => { });
      st.tab = 'login';
    }
    rerender();
    loadPosts();
  });
}

window.mlLogin = async ev => {
  ev.preventDefault();
  if (fbState !== 'ready') { rerender(); return; }
  const f = ev.target;
  const u = cleanUser(f.username.value), p = f.password.value;
  if (!u || !p) return;
  A.msg = null; A.busy = 'login'; A.lastUser = u; rerender();
  try { await signInWithEmailAndPassword(auth, toEmail(u), p); }
  catch (e) { setMsg('err', errText(e)); }
  A.busy = ''; rerender();
};
window.mlLogout = async () => {
  if (A.created.length && !A.downloaded && !confirm('Danh sách mật khẩu vừa tạo chưa được tải về và sẽ mất khi đăng xuất. Vẫn đăng xuất?')) return;
  A.msg = null; A.downloaded = false; await signOut(auth); st.chapter = 0; st.tab = 'vocab'; rerender(); };
window.mlGo = (tab, view) => {
  A.msg = null; A.editing = null;
  st.chapter = 0; st.tab = tab;
  if (view) A.view = view;
  if (tab === 'manage' && !A.users) queueLoad();
  rerender(); scrollTo(0, 0);
};

/* ---------- tải danh sách tài khoản + tiến độ ---------- */
function queueLoad() { if (!A.loading) setTimeout(loadUsers, 0); }
async function loadUsers() {
  if (!canManage() || A.loading) return;
  A.loading = true; rerender();
  try {
    const q = isAdmin() ? collection(db, 'users') : query(collection(db, 'users'), where('teacherUid', '==', A.user.uid));
    const snap = await getDocs(q);
    A.users = snap.docs.map(d => ({ uid: d.id, ...d.data() }))
      .sort((a, b) => (a.role || '').localeCompare(b.role || '') || (a.className || '').localeCompare(b.className || '') || a.username.localeCompare(b.username));
    A.progress = {};
    if (isAdmin()) {
      const ps = await getDocs(collection(db, 'progress'));
      ps.forEach(d => { A.progress[d.id] = d.data().items || {}; });
    } else {
      await Promise.all(A.users.map(async u => {
        try { const s = await getDoc(doc(db, 'progress', u.username)); if (s.exists()) A.progress[u.username] = s.data().items || {}; }
        catch (e) { /* học sinh chưa luyện tập: chưa có dữ liệu */ }
      }));
    }
  } catch (e) { setMsg('err', 'Không tải được danh sách: ' + errText(e)); A.users = A.users || []; }
  A.loading = false; rerender();
}
window.mlReload = () => loadUsers();

/* ---------- tạo tài khoản ---------- */
async function createAccount({ username, password, displayName, role, className, teacherUid }) {
  username = cleanUser(username);
  if (!USERNAME_RE.test(username)) throw { message: `Tên đăng nhập “${username}” không hợp lệ (3–30 ký tự: a–z, 0–9, dấu . _ -, không dấu, không khoảng trắng).` };
  if (!password || password.length < 6) throw { message: 'Mật khẩu cần ít nhất 6 ký tự.' };
  if (isTeacher()) { role = 'student'; teacherUid = A.user.uid; }
  if (!['teacher', 'student'].includes(role)) throw { message: 'Vai trò không hợp lệ.' };
  const cred = await createUserWithEmailAndPassword(auth2, toEmail(username), password);
  try {
    await setDoc(doc(db, 'users', cred.user.uid), {
      username, displayName: displayName || username, role,
      className: className || '', teacherUid: role === 'student' ? (teacherUid || '') : '',
      disabled: false, createdAt: serverTimestamp(), createdBy: A.user.uid
    });
  } finally { await signOut(auth2).catch(() => { }); }
  return { username, password, displayName: displayName || username, role, className: className || '' };
}

window.mlGenPass = () => { const el = document.getElementById('ml-pass'); if (el) el.value = genPassword(); };

window.mlCreate = async ev => {
  ev.preventDefault();
  const f = ev.target;
  A.busy = 'create'; rerender();
  try {
    const r = await createAccount({
      username: f.username.value, password: f.password.value, displayName: f.displayName.value.trim(),
      role: f.role ? f.role.value : 'student', className: f.className.value.trim(), teacherUid: f.teacherUid ? f.teacherUid.value : ''
    });
    A.created = [r, ...A.created]; A.downloaded = false;
    setMsg('ok', `Đã tạo tài khoản ${ROLE_VI[r.role].toLowerCase()} “${r.username}”.`);
    A.users = null; queueLoad();
  } catch (e) { setMsg('err', errText(e)); }
  A.busy = ''; rerender();
};

/* ---------- nhập danh sách từ file ---------- */
const HEADER = ['Tên đăng nhập', 'Họ và tên', 'Lớp', 'Mật khẩu (bỏ trống = tự tạo)'];
function isHeaderRow(cells) {
  const a = normalizeSearch(cells[0] || '');
  return a.includes('ten dang nhap') || a === 'username' || a.includes('tai khoan');
}
/* Các dòng hợp lệ của ô danh sách (bỏ dòng trống, dòng ghi chú # và dòng tiêu đề). */
function bulkRows(text) {
  return String(text || '').split(/\r?\n/).map(l => l.trim())
    .filter(l => l && !l.startsWith('#') && !isHeaderRow(l.split(/[,;\t]/).map(x => x.trim())));
}
function parseCsv(text) {
  text = text.replace(/^\ufeff/, '');
  const first = text.split(/\r?\n/)[0] || '';
  const d = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : (first.includes('\t') ? '\t' : ',');
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === d) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
function rowsToText(rows) {
  return rows.map(r => r.slice(0, 4).map(x => String(x ?? '').replace(/[,;\t\r\n]+/g, ' ').trim()))
    .filter(r => r.some(Boolean) && !isHeaderRow(r))
    .map(r => { while (r.length && !r[r.length - 1]) r.pop(); return r.join(', '); })
    .join('\n');
}
function loadSheetJs() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((ok, fail) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
    sc.onload = () => ok(window.XLSX); sc.onerror = () => fail(new Error('Không tải được thư viện đọc Excel (kiểm tra mạng).'));
    document.head.appendChild(sc);
  });
}
window.mlBulkText = v => {
  A.bulkText = v;
  const el = document.getElementById('ml-bulk-count');
  if (el) { const n = bulkRows(v).length; el.textContent = n ? `${n} người trong danh sách.` : ''; }
};
window.mlTemplate = async () => {
  const rows = [HEADER, ['an.nguyen', 'Nguyễn Văn An', '11A1', ''], ['binh.tran', 'Trần Thị Bình', '11A1', 'matkhau123'], ['chi.le', 'Lê Minh Chi', '11A2', '']];
  try {
    const X = await loadSheetJs();
    const ws = X.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 18 }, { wch: 26 }, { wch: 8 }, { wch: 28 }];
    const wb = X.utils.book_new(); X.utils.book_append_sheet(wb, ws, 'Danh sach');
    X.writeFile(wb, 'MathLingo-mau-tao-tai-khoan.xlsx');
  } catch (e) {
    downloadCsv(rows, 'MathLingo-mau-tao-tai-khoan.csv');
  }
};
window.mlImportFile = async input => {
  const f = input.files && input.files[0];
  if (!f) return;
  try {
    let rows;
    if (/\.(xlsx|xls)$/i.test(f.name)) {
      const X = await loadSheetJs();
      const wb = X.read(await f.arrayBuffer(), { type: 'array' });
      rows = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
    } else {
      rows = parseCsv(await f.text());
    }
    A.bulkText = rowsToText(rows);
    const n = bulkRows(A.bulkText).length;
    setMsg(n ? 'ok' : 'err', n ? `Đã đọc ${n} người từ file “${f.name}”. Kiểm tra danh sách rồi bấm “Tạo các tài khoản”.` : `Không tìm thấy dòng nào trong file “${f.name}”.`);
  } catch (e) { setMsg('err', 'Không đọc được file: ' + errText(e)); }
  input.value = '';
  rerender();
};

window.mlBulk = async () => {
  const text = document.getElementById('ml-bulk')?.value || '';
  const role = isAdmin() ? (document.getElementById('ml-bulk-role')?.value || 'student') : 'student';
  const teacherUid = document.getElementById('ml-bulk-teacher')?.value || '';
  const lines = bulkRows(text);
  if (!lines.length) { setMsg('err', 'Chưa có dòng nào để tạo.'); rerender(); return; }
  const fails = []; let ok = 0;
  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i].split(/[,;\t]/).map(x => x.trim());
    const [username, displayName, className, pass] = parts;
    A.busy = `Đang tạo ${i + 1}/${lines.length}: ${username}…`; rerender();
    try {
      const r = await createAccount({ username, displayName, className, role, teacherUid, password: pass || genPassword() });
      A.created = [r, ...A.created]; A.downloaded = false; ok++;
    } catch (e) {
      fails.push(`${username || '(trống)'}: ${errText(e)}`);
      if (e?.code === 'auth/too-many-requests') { fails.push('Dừng lại do giới hạn của Firebase — đợi một lúc rồi chạy tiếp các dòng còn lại.'); break; }
    }
  }
  A.busy = '';
  if (!fails.length) A.bulkText = '';
  setMsg(fails.length ? 'err' : 'ok', `Đã tạo ${ok}/${lines.length} tài khoản.` + (fails.length ? ' Lỗi: ' + fails.join(' | ') : ''));
  A.users = null; queueLoad();
  rerender();
};

function csvCell(v) { const s = String(v ?? ''); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function downloadCsv(rows, name) {
  const csv = '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), name);
}
window.mlDownloadCreated = () => {
  downloadCsv([['Tên đăng nhập', 'Mật khẩu', 'Họ tên', 'Vai trò', 'Lớp'], ...A.created.map(r => [r.username, r.password, r.displayName, ROLE_VI[r.role], r.className])],
    'MathLingo-tai-khoan-moi.csv');
  A.downloaded = true;
};
window.mlClearCreated = () => { A.created = []; rerender(); };

/* ---------- sửa / khóa / xóa hồ sơ ---------- */
window.mlEdit = uid => { A.msg = null; A.editing = uid; rerender(); document.getElementById('ml-edit')?.scrollIntoView({ block: 'center' }); };
window.mlCancelEdit = () => { A.editing = null; rerender(); };
window.mlSaveEdit = async ev => {
  ev.preventDefault();
  const f = ev.target, u = A.users.find(x => x.uid === A.editing);
  if (!u) return;
  const patch = { displayName: f.displayName.value.trim() || u.username, className: f.className.value.trim() };
  if (isAdmin() && u.role === 'student') patch.teacherUid = f.teacherUid.value;
  if (isAdmin() && f.role && ['teacher', 'student'].includes(f.role.value)) { patch.role = f.role.value; if (patch.role === 'teacher') patch.teacherUid = ''; }
  try { await updateDoc(doc(db, 'users', u.uid), patch); Object.assign(u, patch); A.editing = null; setMsg('ok', `Đã cập nhật “${u.username}”.`); }
  catch (e) { setMsg('err', errText(e)); }
  rerender();
};
window.mlToggle = async uid => {
  const u = A.users.find(x => x.uid === uid);
  if (!u || uid === A.user.uid) return;
  const next = !u.disabled;
  if (next && !confirm(`Khóa tài khoản “${u.username}”? Người này sẽ không đăng nhập được nữa (tiến độ vẫn được giữ).`)) return;
  try { await updateDoc(doc(db, 'users', uid), { disabled: next }); u.disabled = next; setMsg('ok', `${next ? 'Đã khóa' : 'Đã mở khóa'} “${u.username}”.`); }
  catch (e) { setMsg('err', errText(e)); }
  rerender();
};
window.mlDeleteProfile = async uid => {
  const u = A.users.find(x => x.uid === uid);
  if (!u || !isAdmin() || uid === A.user.uid) return;
  if (!confirm(`Xóa hồ sơ “${u.username}” khỏi MathLingo?\n\nTiến độ học vẫn được giữ theo tên đăng nhập. Để tạo lại cùng tên đăng nhập, cần xóa thêm người dùng này trong Firebase Console → Authentication.`)) return;
  try { await deleteDoc(doc(db, 'users', uid)); A.users = A.users.filter(x => x.uid !== uid); setMsg('ok', `Đã xóa hồ sơ “${u.username}”.`); }
  catch (e) { setMsg('err', errText(e)); }
  rerender();
};
window.mlFilter = (k, v) => {
  A.filter[k] = v; rerender();
  if (k === 'q') { const el = document.getElementById('ml-q'); if (el) { el.focus(); el.setSelectionRange(v.length, v.length); } }
};
window.mlDetail = uid => { A.msg = null; A.detail = uid; A.view = 'student'; rerender(); scrollTo(0, 0); };
window.mlExportProgress = () => {
  const totals = chapterTotals();
  const rows = [['Tên đăng nhập', 'Họ tên', 'Lớp', 'Câu đúng', 'Câu đã làm', 'Lượt trả lời', ...D.chapters.map(c => `Chương ${c.id} (đúng/tổng)`), 'Hoạt động gần nhất']];
  for (const u of filteredUsers().filter(x => x.role === 'student')) {
    const it = A.progress[u.username] || {}, s = summarize(it);
    rows.push([u.username, u.displayName, u.className, s.done, s.tried, s.attempts,
      ...D.chapters.map(c => `${totals[c.id].filter(k => it[k]?.best).length}/${totals[c.id].length}`), s.last ? fmtTime(s.last) : '']);
  }
  downloadCsv(rows, 'MathLingo-tien-do-hoc-sinh.csv');
};

/* ---------- đổi mật khẩu ---------- */
window.mlChangePass = async ev => {
  ev.preventDefault();
  const f = ev.target;
  if (f.newPass.value !== f.newPass2.value) { setMsg('err', 'Mật khẩu nhập lại không khớp.'); rerender(); return; }
  A.busy = 'pass'; rerender();
  try {
    const cred = EmailAuthProvider.credential(auth.currentUser.email, f.oldPass.value);
    await reauthenticateWithCredential(auth.currentUser, cred);
    await updatePassword(auth.currentUser, f.newPass.value);
    setMsg('ok', 'Đã đổi mật khẩu.');
  } catch (e) { setMsg('err', errText(e)); }
  A.busy = ''; rerender();
};

/* ---------- giao diện ---------- */
function navButtons() {
  const posts = fbState === 'ready' ? nav('📰 Bài viết', "mlGo('posts')", st.tab === 'posts') : '';
  if (!A.user) return posts + `<button class="ml-navlogin ${st.tab === 'login' ? 'active' : ''}" onclick="mlGo('login')">🔐 Đăng nhập</button>`;
  let out = posts;
  if (isAdmin()) out += nav('⚙️ Quản trị', "mlGo('manage','list')", st.tab === 'manage');
  if (isTeacher()) out += nav('👩‍🏫 Lớp của tôi', "mlGo('manage','list')", st.tab === 'manage');
  out += nav('👤 ' + esc(A.user.displayName || A.user.username), "mlGo('account')", st.tab === 'account');
  return out;
}

function setupBox() {
  if (fbState === 'unconfigured') return `<div class="ml-setup"><b>⚠️ Chưa kết nối máy chủ tài khoản (Firebase)</b>
    <p>Trang chưa có thông tin Firebase nên chưa đăng nhập được. Quản trị viên làm một lần:</p>
    <ol><li>Tạo project trên <a href="https://console.firebase.google.com" target="_blank" rel="noopener">console.firebase.google.com</a>, thêm Web app.</li>
    <li>Dán <code>firebaseConfig</code> vào file <code>firebase-config.js</code>.</li>
    <li>Bật Authentication → Email/Password; tạo Firestore và dán <code>firestore.rules</code>.</li>
    <li>Authentication → Users → Add user: <code>${esc(adminEmail())}</code> + mật khẩu.</li>
    <li>Tải lại trang này, đăng nhập bằng <code>${esc(OPT.adminEmail ? adminEmail() : OPT.adminUsername)}</code>.</li></ol>
    <p class="small">Chi tiết: HUONG-DAN-TAI-KHOAN.md</p></div>`;
  if (fbState === 'error') return `<div class="ml-setup"><b>⚠️ Không tải được Firebase</b><p>Kiểm tra kết nối Internet rồi tải lại trang. (${esc(fbError)})</p></div>`;
  return '';
}

function renderLogin() {
  if (A.user) return renderAccount();
  return `<section class="ml-auth" aria-labelledby="ml-login-title">
    <div class="ml-auth-brand">
      <div class="ml-auth-logo"><span class="logoicon">∑</span><span>MathLingo</span></div>
      <h2>Learn Mathematics<br>Through English</h2>
      <p>Đăng nhập để lưu tiến độ học tập trên mọi thiết bị và để giáo viên theo dõi kết quả.</p>
      <ul class="ml-auth-roles">
        <li><b>⚙️ Quản trị</b><span>Tạo tài khoản giáo viên, học sinh</span></li>
        <li><b>👩‍🏫 Giáo viên</b><span>Quản lý lớp, xem tiến độ học sinh</span></li>
        <li><b>🎓 Học sinh</b><span>Luyện tập, lưu kết quả vào tài khoản</span></li>
      </ul>
    </div>
    <div class="ml-auth-form">
      <h1 id="ml-login-title">Đăng nhập</h1>
      <p class="small">Dùng tài khoản do quản trị viên hoặc giáo viên cấp.</p>
      ${setupBox()}${msgBox()}
      <form onsubmit="mlLogin(event)" autocomplete="on" novalidate>
        <label class="ml-field"><span>Tên đăng nhập</span>
          <span class="ml-icoinput"><i aria-hidden="true">👤</i><input class="input" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required placeholder="tên đăng nhập hoặc email quản trị" value="${esc(A.lastUser || '')}"></span></label>
        <label class="ml-field"><span>Mật khẩu</span>
          <span class="ml-icoinput"><i aria-hidden="true">🔒</i><input class="input" id="ml-login-pass" name="password" type="password" autocomplete="current-password" required placeholder="••••••••">
          <button type="button" class="ml-eye" onclick="mlTogglePass()" aria-label="Hiện / ẩn mật khẩu">👁</button></span></label>
        <button class="btn ml-submit" type="submit" ${A.busy || fbState !== 'ready' ? 'disabled' : ''}>${A.busy === 'login' ? 'Đang đăng nhập…' : fbState === 'loading' ? 'Đang kết nối…' : 'Đăng nhập →'}</button>
      </form>
      <p class="small ml-auth-help">Quên mật khẩu? Báo giáo viên hoặc quản trị viên để được cấp lại.</p>
      <button class="ml-guest" onclick="home()">Học tiếp ở chế độ khách (không lưu tài khoản)</button>
    </div>
  </section>`;
}
window.mlTogglePass = () => { const el = document.getElementById('ml-login-pass'); if (el) { el.type = el.type === 'password' ? 'text' : 'password'; el.focus(); } };

function renderAccount() {
  if (!A.user) return renderLogin();
  const u = A.user, s = summarize(st.progress);
  return `<div class="ml-wrap ml-narrow">
    <div class="crumb"><button onclick="home()">Home</button> / Tài khoản</div>
    <h1>Tài khoản của tôi</h1>${msgBox()}
    <div class="panel">
      <dl class="ml-dl"><dt>Họ tên</dt><dd>${esc(u.displayName)}</dd><dt>Tên đăng nhập</dt><dd>${esc(u.username)}</dd>
      <dt>Vai trò</dt><dd><span class="ml-role ${u.role}">${ROLE_VI[u.role]}</span></dd>${u.className ? `<dt>Lớp</dt><dd>${esc(u.className)}</dd>` : ''}
      <dt>Tiến độ</dt><dd>${s.done} câu trả lời đúng · ${s.tried} câu đã làm</dd></dl>
      <button class="btn outline" onclick="mlLogout()">Đăng xuất</button>
    </div>
    <div class="panel"><h3>Đổi mật khẩu</h3>
      <form onsubmit="mlChangePass(event)" class="ml-form">
        <label class="ml-field"><span>Mật khẩu hiện tại</span><input class="input" type="password" name="oldPass" autocomplete="current-password" required></label>
        <label class="ml-field"><span>Mật khẩu mới (ít nhất 6 ký tự)</span><input class="input" type="password" name="newPass" minlength="6" autocomplete="new-password" required></label>
        <label class="ml-field"><span>Nhập lại mật khẩu mới</span><input class="input" type="password" name="newPass2" minlength="6" autocomplete="new-password" required></label>
        <button class="btn" type="submit" ${A.busy ? 'disabled' : ''}>${A.busy === 'pass' ? 'Đang lưu…' : 'Đổi mật khẩu'}</button>
      </form></div>
  </div>`;
}

function teachers() { return (A.users || []).filter(u => u.role === 'teacher'); }
function teacherName(uid) {
  if (!uid) return '—';
  if (uid === A.user.uid) return esc(A.user.displayName);
  const t = (A.users || []).find(u => u.uid === uid);
  return t ? esc(t.displayName || t.username) : '—';
}
function teacherOptions(sel) {
  return `<option value="">— Chưa phân công —</option>` + teachers().map(t => `<option value="${t.uid}" ${t.uid === sel ? 'selected' : ''}>${esc(t.displayName)} (${esc(t.username)})</option>`).join('');
}
function classes() { return [...new Set((A.users || []).filter(u => u.className).map(u => u.className))].sort(); }
function filteredUsers() {
  const f = A.filter, q = normalizeSearch(f.q);
  return (A.users || []).filter(u =>
    (f.role === 'all' || u.role === f.role) &&
    (f.cls === 'all' || u.className === f.cls) &&
    (!q || normalizeSearch(`${u.username} ${u.displayName} ${u.className}`).includes(q)));
}

function manageTabs() {
  const t = (id, label) => `<button class="${A.view === id ? 'active' : ''}" onclick="mlGo('manage','${id}')">${label}</button>`;
  return `<div class="tabs">${t('list', isAdmin() ? '📋 Danh sách tài khoản' : '📋 Học sinh của tôi')}${t('create', isAdmin() ? '➕ Tạo tài khoản' : '➕ Tạo học sinh')}${t('bulk', '📥 Tạo hàng loạt')}</div>`;
}

function renderManage() {
  if (!A.user) return renderLogin();
  if (!canManage()) return `<div class="empty">Trang này chỉ dành cho giáo viên và quản trị viên.</div>`;
  const title = isAdmin() ? 'Quản trị tài khoản' : 'Lớp của tôi';
  const sub = isAdmin() ? 'Tạo và quản lý tài khoản giáo viên, học sinh; theo dõi tiến độ học tập.' : 'Tạo tài khoản học sinh và theo dõi tiến độ luyện tập của lớp.';
  let body = '';
  if (A.view === 'create') body = renderCreate();
  else if (A.view === 'bulk') body = renderBulk();
  else if (A.view === 'student') body = renderStudent();
  else body = renderList();
  return `<div class="crumb"><button onclick="home()">Home</button> / ${title}</div>
    <div class="chaptertop"><div><h1>${title}</h1><p>${sub}</p></div><span class="ml-role ${A.user.role}">${ROLE_VI[A.user.role]} · ${esc(A.user.username)}</span></div>
    ${manageTabs()}${msgBox()}${A.busy && !['login', 'pass', 'create'].includes(A.busy) ? `<div class="note">${esc(A.busy)}</div>` : ''}${body}${renderCreated()}`;
}

function renderStats() {
  const all = A.users || [];
  const studs = all.filter(u => u.role === 'student');
  const active = studs.filter(u => { const s = summarize(A.progress[u.username]); return s.last && Date.now() - s.last < 7 * 864e5; }).length;
  const cells = isAdmin()
    ? [[all.filter(u => u.role === 'teacher').length, 'Giáo viên'], [studs.length, 'Học sinh'], [classes().length, 'Lớp'], [active, 'HS hoạt động 7 ngày qua']]
    : [[studs.length, 'Học sinh'], [classes().length, 'Lớp'], [active, 'Hoạt động 7 ngày qua'], [studs.filter(u => u.disabled).length, 'Đang bị khóa']];
  return `<div class="stats">${cells.map(([n, l]) => `<div class="stat"><strong>${n}</strong><small>${l}</small></div>`).join('')}</div>`;
}

function renderEdit() {
  const u = (A.users || []).find(x => x.uid === A.editing);
  if (!u) return '';
  return `<div class="panel ml-editpanel" id="ml-edit"><h3>Sửa tài khoản “${esc(u.username)}”</h3>
    <form onsubmit="mlSaveEdit(event)" class="ml-grid2">
      <label class="ml-field"><span>Họ tên</span><input class="input" name="displayName" value="${esc(u.displayName)}"></label>
      <label class="ml-field"><span>Lớp</span><input class="input" name="className" value="${esc(u.className)}" list="ml-classes"></label>
      ${isAdmin() && u.role !== 'admin' ? `<label class="ml-field"><span>Vai trò</span><select class="select" name="role"><option value="student" ${u.role === 'student' ? 'selected' : ''}>Học sinh</option><option value="teacher" ${u.role === 'teacher' ? 'selected' : ''}>Giáo viên</option></select></label>` : ''}
      ${isAdmin() && u.role === 'student' ? `<label class="ml-field"><span>Giáo viên phụ trách</span><select class="select" name="teacherUid">${teacherOptions(u.teacherUid)}</select></label>` : ''}
      <div class="ml-actions"><button class="btn" type="submit">Lưu</button><button class="btn outline" type="button" onclick="mlCancelEdit()">Hủy</button></div>
    </form></div>`;
}

function renderList() {
  if (A.loading && !A.users) return `<div class="empty">Đang tải danh sách…</div>`;
  if (!A.users) { queueLoad(); return `<div class="empty">Đang tải danh sách…</div>`; }
  const rows = filteredUsers();
  const f = A.filter;
  const cls = classes();
  const totals = chapterTotals();
  const totalQ = Object.values(totals).reduce((n, a) => n + a.length, 0);
  const tr = rows.map(u => {
    const s = summarize(A.progress[u.username]);
    const pct = totalQ ? Math.round(100 * s.done / totalQ) : 0;
    const me = u.uid === A.user.uid;
    return `<tr class="${u.disabled ? 'is-off' : ''}">
      <td><strong>${esc(u.username)}</strong>${me ? ' <small>(bạn)</small>' : ''}</td>
      <td>${esc(u.displayName)}</td>
      ${isAdmin() ? `<td><span class="ml-role ${u.role}">${ROLE_VI[u.role] || esc(u.role)}</span></td>` : ''}
      <td>${esc(u.className) || '—'}</td>
      ${isAdmin() ? `<td>${u.role === 'student' ? teacherName(u.teacherUid) : '—'}</td>` : ''}
      <td>${u.role === 'student' ? `<div class="ml-mini"><span style="width:${pct}%"></span></div><small>${s.done} đúng · ${s.tried} đã làm</small>` : '—'}</td>
      <td><small>${fmtTime(s.last || tsToMs(u.lastLogin))}</small></td>
      <td>${u.disabled ? '<span class="ml-badge off">Đã khóa</span>' : '<span class="ml-badge on">Hoạt động</span>'}</td>
      <td class="ml-rowact">
        ${u.role === 'student' ? `<button onclick="mlDetail('${u.uid}')">Tiến độ</button>` : ''}
        ${!me && u.role !== 'admin' ? `<button onclick="mlEdit('${u.uid}')">Sửa</button><button onclick="mlToggle('${u.uid}')">${u.disabled ? 'Mở khóa' : 'Khóa'}</button>` : ''}
        ${isAdmin() && !me && u.role !== 'admin' && u.disabled ? `<button class="danger" onclick="mlDeleteProfile('${u.uid}')">Xóa</button>` : ''}
      </td></tr>`;
  }).join('');
  return `${renderStats()}${renderEdit()}
    <datalist id="ml-classes">${cls.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
    <div class="toolbar ml-toolbar">
      ${isAdmin() ? `<select class="select" onchange="mlFilter('role',this.value)" aria-label="Lọc vai trò"><option value="all">Mọi vai trò</option>${['teacher', 'student', 'admin'].map(r => `<option value="${r}" ${f.role === r ? 'selected' : ''}>${ROLE_VI[r]}</option>`).join('')}</select>` : ''}
      <select class="select" onchange="mlFilter('cls',this.value)" aria-label="Lọc lớp"><option value="all">Mọi lớp</option>${cls.map(c => `<option ${f.cls === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
      <input id="ml-q" class="input" placeholder="Tìm tên / tên đăng nhập…" value="${esc(f.q)}" oninput="mlFilter('q',this.value)">
      <button class="btn secondary" onclick="mlReload()">↻ Tải lại</button>
      <button class="btn outline" onclick="mlExportProgress()">⬇ Xuất tiến độ (CSV)</button>
    </div>
    <div class="ml-tablewrap"><table class="ml-table"><thead><tr><th>Tên đăng nhập</th><th>Họ tên</th>${isAdmin() ? '<th>Vai trò</th>' : ''}<th>Lớp</th>${isAdmin() ? '<th>Giáo viên</th>' : ''}<th>Tiến độ</th><th>Gần nhất</th><th>Trạng thái</th><th></th></tr></thead>
    <tbody>${tr || `<tr><td colspan="9" class="small">Chưa có tài khoản nào${isAdmin() ? '' : ' — bấm “Tạo học sinh” để bắt đầu'}.</td></tr>`}</tbody></table></div>
    <p class="small">${rows.length} tài khoản · Tiến độ tính trên tổng ${totalQ} câu luyện tập của học kỳ I.</p>`;
}

function renderCreate() {
  if (!A.users) queueLoad();
  return `<div class="panel ml-narrow0"><h3>${isAdmin() ? 'Tạo tài khoản mới' : 'Tạo tài khoản học sinh'}</h3>
    <form onsubmit="mlCreate(event)" class="ml-grid2" autocomplete="off">
      ${isAdmin() ? `<label class="ml-field"><span>Vai trò</span><select class="select" name="role" onchange="document.getElementById('ml-teacher-row').style.display=this.value==='student'?'':'none'"><option value="student">Học sinh</option><option value="teacher">Giáo viên</option></select></label>` : ''}
      <label class="ml-field"><span>Họ và tên</span><input class="input" name="displayName" required placeholder="Nguyễn Văn An"></label>
      <label class="ml-field"><span>Tên đăng nhập</span><input class="input" name="username" required pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]{2,29}" autocapitalize="none" spellcheck="false" placeholder="an.nguyen"><small>3–30 ký tự, không dấu, không khoảng trắng</small></label>
      <label class="ml-field"><span>Mật khẩu ban đầu</span><span class="ml-inline"><input class="input" id="ml-pass" name="password" required minlength="6" value="${genPassword()}"><button type="button" class="btn secondary" onclick="mlGenPass()">🎲</button></span></label>
      <label class="ml-field"><span>Lớp</span><input class="input" name="className" placeholder="11A1" list="ml-classes"></label>
      ${isAdmin() ? `<label class="ml-field" id="ml-teacher-row"><span>Giáo viên phụ trách</span><select class="select" name="teacherUid">${teacherOptions('')}</select></label>` : ''}
      <div class="ml-actions"><button class="btn" type="submit" ${A.busy ? 'disabled' : ''}>${A.busy === 'create' ? 'Đang tạo…' : 'Tạo tài khoản'}</button></div>
    </form>
    <datalist id="ml-classes">${classes().map(c => `<option value="${esc(c)}">`).join('')}</datalist>
    <p class="small">Sau khi tạo, hãy ghi lại hoặc tải danh sách mật khẩu bên dưới để phát cho người dùng. Người dùng có thể tự đổi mật khẩu trong mục “Tài khoản”.</p></div>`;
}

function renderBulk() {
  if (!A.users) queueLoad();
  return `<div class="panel"><h3>Tạo nhiều tài khoản cùng lúc</h3>
    <p class="small">Mỗi dòng một người, các cột cách nhau bởi dấu phẩy (có thể dán trực tiếp từ Excel):<br><code>tên_đăng_nhập, Họ và tên, Lớp, mật_khẩu</code> — bỏ trống mật khẩu thì hệ thống tự tạo.</p>
    <div class="toolbar">
      ${isAdmin() ? `<label>Vai trò <select class="select" id="ml-bulk-role" onchange="document.getElementById('ml-bulk-teacher').disabled=this.value!=='student'"><option value="student">Học sinh</option><option value="teacher">Giáo viên</option></select></label>
      <label>Giáo viên phụ trách <select class="select" id="ml-bulk-teacher">${teacherOptions('')}</select></label>` : ''}
    </div>
    <div class="ml-filebar">
      <div><b>Cách 1 — dùng file Excel:</b> tải file mẫu, điền danh sách (mỗi người một dòng), lưu lại rồi chọn file.</div>
      <div class="ml-filebtns">
        <button type="button" class="btn outline" onclick="mlTemplate()">⬇ Tải file mẫu (Excel)</button>
        <label class="btn secondary ml-filepick">📂 Chọn file danh sách (.xlsx, .csv)<input type="file" accept=".xlsx,.xls,.csv,.txt" onchange="mlImportFile(this)" hidden></label>
      </div>
    </div>
    <p class="small"><b>Cách 2 — dán trực tiếp</b> vào ô dưới. Kiểm tra lại danh sách trước khi bấm “Tạo các tài khoản”.</p>
    <textarea id="ml-bulk" class="input ml-textarea" rows="9" spellcheck="false" oninput="mlBulkText(this.value)" placeholder="an.nguyen, Nguyễn Văn An, 11A1&#10;binh.tran, Trần Thị Bình, 11A1, matkhau123&#10;chi.le, Lê Minh Chi, 11A2">${esc(A.bulkText || '')}</textarea>
    <p class="small" id="ml-bulk-count">${bulkRows(A.bulkText || '').length ? `${bulkRows(A.bulkText).length} người trong danh sách.` : ''}</p>
    <div class="ml-actions"><button class="btn" onclick="mlBulk()" ${A.busy ? 'disabled' : ''}>Tạo các tài khoản</button></div>
    <p class="small">Firebase giới hạn số tài khoản tạo mới từ một địa chỉ IP trong một giờ; nếu gặp thông báo giới hạn, đợi khoảng một giờ rồi chạy tiếp các dòng còn lại.</p></div>`;
}

function renderCreated() {
  if (!A.created.length) return '';
  return `<div class="panel ml-created"><div class="ml-head"><h3>Tài khoản vừa tạo (${A.created.length})</h3>
    <span><button class="btn" onclick="mlDownloadCreated()">⬇ Tải danh sách (CSV)</button> <button class="btn outline" onclick="mlClearCreated()">Ẩn</button></span></div>
    <p class="small">Mật khẩu chỉ hiển thị ở đây trong phiên này — hãy tải về trước khi rời trang.</p>
    <div class="ml-tablewrap"><table class="ml-table"><thead><tr><th>Tên đăng nhập</th><th>Mật khẩu</th><th>Họ tên</th><th>Vai trò</th><th>Lớp</th></tr></thead><tbody>
    ${A.created.map(r => `<tr><td><strong>${esc(r.username)}</strong></td><td><code>${esc(r.password)}</code></td><td>${esc(r.displayName)}</td><td>${ROLE_VI[r.role]}</td><td>${esc(r.className) || '—'}</td></tr>`).join('')}
    </tbody></table></div></div>`;
}

function renderStudent() {
  const u = (A.users || []).find(x => x.uid === A.detail);
  if (!u) return `<div class="empty">Không tìm thấy học sinh. <button class="btn outline" onclick="mlGo('manage','list')">Quay lại</button></div>`;
  const it = A.progress[u.username] || {}, s = summarize(it), totals = chapterTotals();
  const chapters = D.chapters.map(c => {
    const keys = totals[c.id], done = keys.filter(k => it[k]?.best).length, tried = keys.filter(k => it[k]).length;
    const vk = keys.filter(k => k.includes('-vocab-')), mk = keys.filter(k => k.includes('-math-'));
    const pct = keys.length ? Math.round(100 * done / keys.length) : 0;
    return `<div class="panel ml-chap"><div class="ml-head"><strong>Chapter ${c.id} · ${esc(c.en)}</strong><span>${pct}%</span></div>
      <div class="progressline"><span style="width:${pct}%"></span></div>
      <p class="small">${done}/${keys.length} câu đúng · ${tried} câu đã làm · Từ vựng ${vk.filter(k => it[k]?.best).length}/${vk.length} · Toán ${mk.filter(k => it[k]?.best).length}/${mk.length}</p></div>`;
  }).join('');
  return `<button class="btn outline" onclick="mlGo('manage','list')">← Danh sách</button>
    <div class="panel" style="margin-top:14px"><h3>${esc(u.displayName)} <small class="small">(${esc(u.username)}${u.className ? ' · ' + esc(u.className) : ''})</small></h3>
    <div class="stats"><div class="stat"><strong>${s.done}</strong><small>Câu trả lời đúng</small></div><div class="stat"><strong>${s.tried}</strong><small>Câu đã làm</small></div><div class="stat"><strong>${s.attempts}</strong><small>Lượt trả lời</small></div><div class="stat"><strong style="font-size:15px">${fmtTime(s.last)}</strong><small>Luyện tập gần nhất</small></div></div></div>
    ${chapters}`;
}


/* ================= Bài viết / thông báo =================
   Quản trị: đăng, sửa, xóa mọi bài, ghim bài. Giáo viên: đăng, sửa, xóa bài của mình.
   Học sinh, khách: xem. audience: 'public' (mọi người) | 'members' (người đã đăng nhập). */
const P = { list: null, loading: false, editing: null, expanded: new Set() };
const canWritePosts = () => canManage();
const canEditPost = p => isAdmin() || (isTeacher() && p.authorUid === A.user.uid);
async function loadPosts() {
  if (!db || P.loading) return;
  P.loading = true;
  try {
    const q = A.user ? collection(db, 'posts') : query(collection(db, 'posts'), where('audience', '==', 'public'));
    const snap = await getDocs(q);
    P.list = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.pinned === true) - (a.pinned === true) || tsToMs(b.createdAt) - tsToMs(a.createdAt));
  } catch (e) { console.warn('Không tải được bài viết', e); P.list = P.list || []; }
  P.loading = false;
  rerender();
}
function postBody(p, full) {
  let body = String(p.body || '');
  const long = body.length > 700 && !full;
  if (long) body = body.slice(0, 650).replace(/\s+\S*$/, '') + '…';
  let html = fmt(body).replace(/(https?:\/\/[^\s<]+)/g, u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
  return { html, long };
}
function audienceBadge(p) {
  return p.audience === 'members' ? '<span class="ml-badge off">🔒 Chỉ thành viên</span>' : '<span class="ml-badge on">🌐 Công khai</span>';
}
function postCard(p) {
  const full = P.expanded.has(p.id), b = postBody(p, full);
  const img = /^https:\/\//.test(p.imageUrl || '') ? `<img class="ml-postimg" src="${esc(p.imageUrl)}" alt="" loading="lazy">` : '';
  const edited = tsToMs(p.updatedAt) && tsToMs(p.updatedAt) - tsToMs(p.createdAt) > 60000 ? ' · đã sửa' : '';
  return `<article class="panel ml-post${p.pinned ? ' is-pinned' : ''}" id="post-${esc(p.id)}">
    <div class="ml-posthead">
      <div>${p.pinned ? '<span class="ml-pin">📌 Ghim</span>' : ''}<h3>${esc(p.title)}</h3>
        <p class="small">${esc(p.authorName || '')} <span class="ml-role ${esc(p.authorRole || '')}">${ROLE_VI[p.authorRole] || ''}</span> · ${fmtTime(tsToMs(p.createdAt))}${edited}${p.className ? ` · Lớp ${esc(p.className)}` : ''}</p></div>
      ${A.user && canEditPost(p) ? `<div class="ml-rowact"><button onclick="mlEditPost('${esc(p.id)}')">Sửa</button><button class="danger" onclick="mlDeletePost('${esc(p.id)}')">Xóa</button></div>` : ''}
    </div>
    ${img}<div class="ml-postbody">${b.html}</div>
    ${b.long || full ? `<button class="ml-more" onclick="mlTogglePost('${esc(p.id)}')">${full ? 'Thu gọn ▲' : 'Xem thêm ▼'}</button>` : ''}
    ${canWritePosts() ? `<div class="ml-postfoot">${audienceBadge(p)}</div>` : ''}
  </article>`;
}
function postEditor() {
  const p = P.editing === 'new' ? { title: '', body: '', audience: 'public', className: '', pinned: false, imageUrl: '' } : (P.list || []).find(x => x.id === P.editing);
  if (!p) return '';
  return `<div class="panel ml-editpanel" id="ml-post-editor"><h3>${P.editing === 'new' ? '✏️ Viết bài mới' : '✏️ Sửa bài viết'}</h3>
    <form onsubmit="mlSavePost(event)" class="ml-grid2">
      <label class="ml-field ml-span2"><span>Tiêu đề</span><input class="input" name="title" required maxlength="200" value="${esc(p.title)}" placeholder="vd: Lịch kiểm tra Chương 2"></label>
      <label class="ml-field"><span>Ai được xem</span><select class="select" name="audience">
        <option value="public" ${p.audience !== 'members' ? 'selected' : ''}>🌐 Công khai — mọi người xem được</option>
        <option value="members" ${p.audience === 'members' ? 'selected' : ''}>🔒 Chỉ người đã đăng nhập</option></select></label>
      <label class="ml-field"><span>Lớp (để trống = tất cả)</span><input class="input" name="className" maxlength="30" value="${esc(p.className)}" placeholder="11B3"></label>
      <label class="ml-field ml-span2"><span>Ảnh minh họa (không bắt buộc) — dán đường link ảnh bắt đầu bằng https://</span><input class="input" name="imageUrl" maxlength="500" value="${esc(p.imageUrl)}" placeholder="https://…/anh.png"></label>
      <label class="ml-field ml-span2"><span>Nội dung</span><textarea class="input ml-textarea" name="body" rows="12" maxlength="20000" required placeholder="Viết nội dung bài… Xuống dòng bình thường. Công thức toán viết trong \\( ... \\), ví dụ \\(u_n = u_1 + (n-1)d\\). Đường link https://… tự thành liên kết.">${esc(p.body)}</textarea></label>
      ${isAdmin() ? `<label class="ml-check ml-span2"><input type="checkbox" name="pinned" ${p.pinned ? 'checked' : ''}> 📌 Ghim bài này lên đầu</label>` : ''}
      <div class="ml-actions"><button class="btn" type="submit" ${P.saving ? 'disabled' : ''}>${P.saving ? 'Đang lưu…' : (P.editing === 'new' ? 'Đăng bài' : 'Lưu thay đổi')}</button><button class="btn outline" type="button" onclick="mlCancelPost()">Hủy</button></div>
    </form></div>`;
}
function renderPosts() {
  if (fbState !== 'ready') return `<h1>Bài viết</h1><div class="empty">Chức năng bài viết cần kết nối Firebase.</div>`;
  if (P.list === null) { if (!P.loading) setTimeout(loadPosts, 0); }
  const list = P.list || [];
  return `<div class="ml-wrap ml-postwrap"><div class="crumb"><button onclick="home()">Home</button> / Bài viết</div>
    <div class="chaptertop"><div><h1>📰 Bài viết & thông báo</h1><p>${canWritePosts() ? 'Đăng thông báo, bài học thêm, tài liệu cho học sinh.' : 'Thông báo và bài viết từ thầy cô.'}</p></div>
    ${canWritePosts() && !P.editing ? `<button class="btn" onclick="mlNewPost()">✏️ Viết bài mới</button>` : ''}</div>
    ${msgBox()}${P.editing ? postEditor() : ''}
    ${P.list === null ? '<div class="empty">Đang tải bài viết…</div>' : list.length ? list.map(postCard).join('') : `<div class="empty">Chưa có bài viết nào.${canWritePosts() ? ' Bấm “Viết bài mới” để đăng bài đầu tiên.' : ''}</div>`}
    ${!A.user ? '<p class="small">Một số bài chỉ hiện khi đăng nhập.</p>' : ''}</div>`;
}
function homePosts() {
  const list = (P.list || []).slice(0, 3);
  if (!list.length) return '';
  return `<div class="sectiontitle"><h2>📰 Thông báo mới</h2><button class="btn outline" onclick="mlGo('posts')">Xem tất cả →</button></div>
    <div class="ml-homeposts">${list.map(p => `<article class="panel ml-homepost" role="button" tabindex="0" onclick="mlOpenPost('${esc(p.id)}')" onkeydown="if(event.key==='Enter')mlOpenPost('${esc(p.id)}')">
      ${p.pinned ? '<span class="ml-pin">📌 Ghim</span>' : ''}<h3>${esc(p.title)}</h3>
      <p class="small">${esc(p.authorName || '')} · ${fmtTime(tsToMs(p.createdAt))}${p.className ? ` · Lớp ${esc(p.className)}` : ''}</p>
      <p class="ml-snippet">${esc(String(p.body || '').replace(/\\\(|\\\)|\\\[|\\\]/g, '').slice(0, 140))}${String(p.body || '').length > 140 ? '…' : ''}</p></article>`).join('')}</div>`;
}
window.mlOpenPost = id => { P.expanded.add(id); mlGo('posts'); setTimeout(() => document.getElementById('post-' + id)?.scrollIntoView({ block: 'start' }), 50); };
window.mlTogglePost = id => { P.expanded.has(id) ? P.expanded.delete(id) : P.expanded.add(id); rerender(); };
window.mlNewPost = () => { A.msg = null; P.editing = 'new'; rerender(); document.getElementById('ml-post-editor')?.scrollIntoView({ block: 'center' }); };
window.mlEditPost = id => { A.msg = null; P.editing = id; rerender(); document.getElementById('ml-post-editor')?.scrollIntoView({ block: 'center' }); };
window.mlCancelPost = () => { P.editing = null; rerender(); };
window.mlSavePost = async ev => {
  ev.preventDefault();
  if (!canWritePosts()) return;
  const f = ev.target;
  const imageUrl = f.imageUrl.value.trim();
  if (imageUrl && !/^https:\/\//.test(imageUrl)) { setMsg('err', 'Link ảnh phải bắt đầu bằng https://'); rerender(); return; }
  const data = {
    title: f.title.value.trim(), body: f.body.value.replace(/\s+$/, ''), audience: f.audience.value === 'members' ? 'members' : 'public',
    className: f.className.value.trim(), imageUrl, updatedAt: serverTimestamp()
  };
  if (!data.title || !data.body.trim()) { setMsg('err', 'Cần có tiêu đề và nội dung.'); rerender(); return; }
  P.saving = true; rerender();
  try {
    if (P.editing === 'new') {
      const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      await setDoc(doc(db, 'posts', id), { ...data, pinned: isAdmin() && !!f.pinned?.checked, authorUid: A.user.uid,
        authorName: A.user.displayName || A.user.username, authorRole: A.user.role, createdAt: serverTimestamp() });
      setMsg('ok', 'Đã đăng bài “' + data.title + '”.');
    } else {
      if (isAdmin()) data.pinned = !!f.pinned?.checked;
      await updateDoc(doc(db, 'posts', P.editing), data);
      setMsg('ok', 'Đã lưu bài “' + data.title + '”.');
    }
    P.editing = null; P.list = null; P.saving = false;
    await loadPosts();
  } catch (e) { P.saving = false; setMsg('err', 'Không lưu được: ' + errText(e)); rerender(); }
};
window.mlDeletePost = async id => {
  const p = (P.list || []).find(x => x.id === id);
  if (!p || !canEditPost(p)) return;
  if (!confirm(`Xóa bài “${p.title}”? Không thể hoàn tác.`)) return;
  try { await deleteDoc(doc(db, 'posts', id)); P.list = P.list.filter(x => x.id !== id); setMsg('ok', 'Đã xóa bài “' + p.title + '”.'); }
  catch (e) { setMsg('err', 'Không xóa được: ' + errText(e)); }
  rerender();
};

function renderPage(tab) {
  if (tab === 'login') return renderLogin();
  if (tab === 'account') return renderAccount();
  if (tab === 'manage') return renderManage();
  if (tab === 'posts') return renderPosts();
  return '';
}

window.MLAuth = {
  pages: ['login', 'account', 'manage', 'posts'],
  homePosts,
  get user() { return A.user; },
  configured,
  navButtons, renderPage, onRecord,
  storageKey: () => A.user ? userKey() : KEY
};
rerender();

async function initFirebase() {
  if (!configured) return;
  try {
    const [fa, fu, ff] = await Promise.all([
      import(FB_URL + 'firebase-app.js'), import(FB_URL + 'firebase-auth.js'), import(FB_URL + 'firebase-firestore.js')]);
    ({ initializeApp } = fa);
    ({ getAuth, initializeAuth, inMemoryPersistence, onAuthStateChanged, signInWithEmailAndPassword, signOut,
      createUserWithEmailAndPassword, updatePassword, reauthenticateWithCredential, EmailAuthProvider } = fu);
    ({ getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, serverTimestamp } = ff);
    const app1 = initializeApp(CFG);
    auth = getAuth(app1);
    db = getFirestore(app1);
    /* App phụ, chỉ dùng để tạo tài khoản mới mà không đăng xuất quản trị viên. */
    const app2 = initializeApp(CFG, 'mathlingo-creator');
    auth2 = initializeAuth(app2, { persistence: inMemoryPersistence });
    fbState = 'ready';
    startAuthListener();
  } catch (e) {
    console.warn('Không tải được Firebase', e);
    fbState = 'error'; fbError = e?.message || String(e);
  }
  rerender();
}
initFirebase();
})();
