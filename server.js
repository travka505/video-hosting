const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(path.join(__dirname, 'data.db'));
db.exec(`
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user');
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS videos(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL, description TEXT, file TEXT NOT NULL, restricted INTEGER NOT NULL DEFAULT 0, restriction_reason TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS reactions(user_id INTEGER NOT NULL, video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE, value INTEGER NOT NULL, PRIMARY KEY(user_id, video_id));
CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY AUTOINCREMENT, video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id), text TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
`);
const get = (s, ...p) => db.prepare(s).get(...p);
const all = (s, ...p) => db.prepare(s).all(...p);
const run = (s, ...p) => db.prepare(s).run(...p);

// Администратор по умолчанию
if (!get("SELECT 1 FROM users WHERE role = 'admin'")) {
  run('INSERT INTO users(name,email,password,role) VALUES(?,?,?,?)', 'Администратор', 'admin@example.com', bcrypt.hashSync('admin123', 10), 'admin');
}

const UP = path.join(__dirname, 'uploads');
fs.mkdirSync(UP, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: UP,
    filename: (q, f, cb) => cb(null, crypto.randomBytes(12).toString('hex') + path.extname(f.originalname).toLowerCase())
  }),
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: (q, f, cb) => cb(null, f.mimetype.startsWith('video/'))
});

const app = express();
app.use(express.json());
const err = (res, code, msg) => res.status(code).json({ error: msg });

// Определяем пользователя по cookie (гость = req.user === null)
app.use((req, res, next) => {
  const m = /(?:^|; )sid=([^;]+)/.exec(req.headers.cookie || '');
  req.user = m ? get('SELECT u.id,u.name,u.email,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?', m[1]) || null : null;
  next();
});
const auth = (req, res, next) => (req.user ? next() : err(res, 401, 'Войдите в аккаунт'));
const admin = (req, res, next) => (req.user && req.user.role === 'admin' ? next() : err(res, 403, 'Только для администратора'));
const canSee = (req, v) => !v.restricted || (req.user && (req.user.role === 'admin' || req.user.id === v.user_id));

function startSession(res, userId) {
  const t = crypto.randomBytes(24).toString('hex');
  run('INSERT INTO sessions VALUES(?,?)', t, userId);
  res.setHeader('Set-Cookie', `sid=${t}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800`);
}

// ---------- аккаунты ----------
app.post('/api/register', (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email || '') || !password || password.length < 6)
    return err(res, 400, 'Укажите имя, корректный email и пароль от 6 символов');
  if (get('SELECT 1 FROM users WHERE email=?', email)) return err(res, 409, 'Этот email уже занят');
  const id = run('INSERT INTO users(name,email,password) VALUES(?,?,?)', String(name).trim(), email, bcrypt.hashSync(password, 10)).lastInsertRowid;
  startSession(res, id);
  res.status(201).json(get('SELECT id,name,email,role FROM users WHERE id=?', id));
});

app.post('/api/login', (req, res) => {
  const u = get('SELECT * FROM users WHERE email=?', req.body.email || '');
  if (!u || !bcrypt.compareSync(req.body.password || '', u.password)) return err(res, 401, 'Неверный email или пароль');
  startSession(res, u.id);
  res.json({ id: u.id, name: u.name, email: u.email, role: u.role });
});

app.post('/api/logout', (req, res) => {
  const m = /(?:^|; )sid=([^;]+)/.exec(req.headers.cookie || '');
  if (m) run('DELETE FROM sessions WHERE token=?', m[1]);
  res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => res.json(req.user));

// ---------- видео ----------
const base = `SELECT v.id, v.user_id, v.title, v.description, v.created_at, v.restricted, v.restriction_reason,
  u.name AS author,
  (SELECT COUNT(*) FROM reactions r WHERE r.video_id=v.id AND r.value=1) AS likes,
  (SELECT COUNT(*) FROM reactions r WHERE r.video_id=v.id AND r.value=-1) AS dislikes,
  (SELECT COUNT(*) FROM comments c WHERE c.video_id=v.id) AS comments
  FROM videos v JOIN users u ON u.id=v.user_id`;

app.get('/api/videos', (req, res) => res.json(all(base + ' WHERE v.restricted=0 ORDER BY v.id DESC')));

app.get('/api/videos/:id', (req, res) => {
  const v = get(base + ' WHERE v.id=?', Number(req.params.id));
  if (!v) return err(res, 404, 'Видео не найдено');
  if (!canSee(req, v)) return err(res, 403, 'Видео ограничено администратором: ' + (v.restriction_reason || 'нарушение правил'));
  const mine = req.user && get('SELECT value FROM reactions WHERE user_id=? AND video_id=?', req.user.id, v.id);
  res.json({
    ...v,
    my: mine ? mine.value : 0,
    commentList: all('SELECT c.id,c.text,c.created_at,u.name AS author FROM comments c JOIN users u ON u.id=c.user_id WHERE c.video_id=? ORDER BY c.id DESC', v.id)
  });
});

app.get('/media/:id', (req, res) => {
  const v = get('SELECT * FROM videos WHERE id=?', Number(req.params.id));
  if (!v) return res.sendStatus(404);
  if (!canSee(req, v)) return res.sendStatus(403);
  res.sendFile(path.join(UP, v.file));
});

app.post('/api/videos', auth, upload.single('video'), (req, res) => {
  if (!req.file) return err(res, 400, 'Выберите видеофайл (mp4, webm и т.п.)');
  const title = (req.body.title || '').trim();
  if (!title) { fs.unlinkSync(req.file.path); return err(res, 400, 'Укажите название'); }
  const id = run('INSERT INTO videos(user_id,title,description,file) VALUES(?,?,?,?)', req.user.id, title, req.body.description || '', req.file.filename).lastInsertRowid;
  res.status(201).json({ id });
});

// Лайк (1), дизлайк (-1), снять оценку (0)
app.post('/api/videos/:id/react', auth, (req, res) => {
  const id = Number(req.params.id), val = Number(req.body.value);
  if (![1, -1, 0].includes(val)) return err(res, 400, 'value: 1, -1 или 0');
  if (!get('SELECT 1 FROM videos WHERE id=? AND restricted=0', id)) return err(res, 404, 'Видео недоступно');
  if (val === 0) run('DELETE FROM reactions WHERE user_id=? AND video_id=?', req.user.id, id);
  else run('INSERT INTO reactions VALUES(?,?,?) ON CONFLICT(user_id,video_id) DO UPDATE SET value=excluded.value', req.user.id, id, val);
  res.json(get('SELECT (SELECT COUNT(*) FROM reactions WHERE video_id=? AND value=1) AS likes, (SELECT COUNT(*) FROM reactions WHERE video_id=? AND value=-1) AS dislikes', id, id));
});

app.post('/api/videos/:id/comments', auth, (req, res) => {
  const id = Number(req.params.id), text = (req.body.text || '').trim();
  if (!text || text.length > 500) return err(res, 400, 'Комментарий: от 1 до 500 символов');
  if (!get('SELECT 1 FROM videos WHERE id=? AND restricted=0', id)) return err(res, 404, 'Видео недоступно');
  run('INSERT INTO comments(video_id,user_id,text) VALUES(?,?,?)', id, req.user.id, text);
  res.status(201).json({ ok: true });
});

// ---------- администратор ----------
app.get('/api/admin/videos', auth, admin, (req, res) => res.json(all(base + ' ORDER BY v.id DESC')));

app.put('/api/admin/videos/:id/restrict', auth, admin, (req, res) => {
  const r = req.body.restricted ? 1 : 0;
  const info = run('UPDATE videos SET restricted=?, restriction_reason=? WHERE id=?', r, r ? String(req.body.reason || '') : null, Number(req.params.id));
  info.changes ? res.json({ ok: true }) : err(res, 404, 'Видео не найдено');
});

app.use(express.static(path.join(__dirname, 'public')));
app.use((e, req, res, next) => {
  if (e.code === 'LIMIT_FILE_SIZE') return err(res, 413, 'Файл больше 200 МБ');
  if (e.type === 'entity.parse.failed') return err(res, 400, 'Некорректный JSON');
  console.error(e);
  err(res, 500, 'Внутренняя ошибка сервера');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Видеохостинг: http://localhost:${PORT}  (админ: admin@example.com / admin123)`));
