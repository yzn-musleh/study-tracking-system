// Hassala: study from school PDFs, earn points, redeem them for screen time.
import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { all, get, run, setting, setSetting, now, startOfToday, UPLOAD_DIR } from './src/db.js';
import * as bank from './src/bank.js';
import * as network from './src/network.js';
import * as chatgpt from './src/chatgpt.js';
import * as ai from './src/ai.js';

const app = express();
app.use(express.json({ limit: '200kb' }));

// ---------- auth: one parent PIN, one kid PIN ----------
const hashPin = (pin) => {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(String(pin), salt, 32).toString('hex')}`;
};
const checkPin = (pin, stored) => {
  const [salt, hash] = (stored || ':').split(':');
  const given = scryptSync(String(pin), Buffer.from(salt, 'hex'), 32);
  return hash.length === 64 && timingSafeEqual(given, Buffer.from(hash, 'hex'));
};
const validPin = (pin) => /^\d{4,8}$/.test(String(pin ?? ''));
const isSetup = () => !!setting('parent_pin');

function role(req) {
  const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '')?.[1];
  if (!sid) return null;
  return get('SELECT role FROM auth_sessions WHERE token = ? AND expires > ?', sid, now())?.role || null;
}
function signIn(res, who) {
  const token = randomBytes(32).toString('hex');
  run('INSERT INTO auth_sessions (token, role, expires) VALUES (?, ?, ?)', token, who, now() + 30 * 864e5);
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}`);
}
const need = (...roles) => (req, res, next) =>
  roles.includes(role(req)) ? next() : res.status(401).json({ error: 'unauthorized' });
const parent = need('parent');
const kid = need('kid', 'parent');

const wrap = (fn) => (req, res) => new Promise((resolve) => resolve(fn(req, res))).catch((err) => {
  if (err instanceof bank.BankError) return res.status(400).json({ error: err.code });
  if (err instanceof chatgpt.ChatGPTError) return res.status(502).json({ error: 'ai', message: err.message });
  console.error(err);
  res.status(500).json({ error: 'server', message: String(err.message || err) });
});

const int = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

function saveRules(b) {
  for (const [key, min, max] of [
    ['daily_free_minutes', 0, 600], ['minutes_per_point', 1, 60], ['max_points', 10, 10000],
    ['pass_score', 40, 100], ['points_pass', 0, 500], ['points_effort', 0, 500], ['points_homework', 0, 500],
  ]) if (b[key] !== undefined) setSetting(key, int(b[key], min, max, setting(key)));
  if (typeof b.kid_name === 'string' && b.kid_name.trim()) setSetting('kid_name', b.kid_name.trim().slice(0, 40));
  if (b.grade !== undefined) setSetting('grade', String(b.grade).slice(0, 10));
  if (['en', 'ar'].includes(b.lang)) setSetting('lang', b.lang);
  if (Array.isArray(b.devices)) {
    run('DELETE FROM devices');
    for (const d of b.devices.slice(0, 20)) {
      if (d?.name?.trim()) run('INSERT INTO devices (name, mac) VALUES (?, ?)', String(d.name).trim().slice(0, 40), String(d.mac || '').trim().slice(0, 17));
    }
    network.reset();
    bank.tick();
  }
  if (Array.isArray(b.subjects)) {
    const have = all('SELECT name FROM subjects').map((s) => s.name);
    for (const name of b.subjects.map((s) => String(s).trim().slice(0, 40)).filter(Boolean)) {
      if (!have.includes(name)) { run('INSERT INTO subjects (name) VALUES (?)', name); have.push(name); }
    }
  }
}

// ---------- public ----------
app.get('/api/state', (req, res) => {
  res.json({ setup: isSetup(), role: role(req), kidName: setting('kid_name'), lang: setting('lang') });
});

app.post('/api/setup', wrap((req, res) => {
  if (isSetup()) return res.status(400).json({ error: 'already_setup' });
  const b = req.body;
  if (!validPin(b.parent_pin) || !validPin(b.kid_pin) || b.parent_pin === b.kid_pin || !b.kid_name?.trim()) {
    return res.status(400).json({ error: 'bad_input' });
  }
  saveRules(b);
  setSetting('kid_pin', hashPin(b.kid_pin));
  setSetting('parent_pin', hashPin(b.parent_pin));
  signIn(res, 'parent');
  res.json({ ok: true });
}));

let fails = 0, blockedUntil = 0; // slows down PIN guessing
app.post('/api/login', wrap((req, res) => {
  const who = req.body.role === 'parent' ? 'parent' : 'kid';
  if (now() < blockedUntil) return res.status(429).json({ error: 'wait' });
  if (!isSetup() || !checkPin(req.body.pin, setting(`${who}_pin`))) {
    if (++fails >= 5) { fails = 0; blockedUntil = now() + 60_000; }
    return res.status(401).json({ error: 'wrong_pin' });
  }
  fails = 0;
  signIn(res, who);
  res.json({ ok: true, role: who });
}));

app.post('/api/logout', (req, res) => {
  const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '')?.[1];
  if (sid) run('DELETE FROM auth_sessions WHERE token = ?', sid);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// ---------- kid ----------
const lessonStatus = (lessonId) => {
  const a = get('SELECT MAX(passed) AS passed, COUNT(*) AS n FROM attempts WHERE lesson_id = ?', lessonId);
  return a.passed ? 'passed' : a.n ? 'retry' : 'new';
};

app.get('/api/kid/home', kid, (req, res) => {
  const subjects = all('SELECT id, name FROM subjects ORDER BY id').map((s) => ({
    ...s,
    lessons: all('SELECT id, title FROM lessons WHERE subject_id = ? ORDER BY document_id, idx', s.id)
      .map((l) => ({ ...l, status: lessonStatus(l.id) })),
  })).filter((s) => s.lessons.length);
  res.json({
    kidName: setting('kid_name'),
    balance: bank.balance(), maxPoints: setting('max_points'),
    minutesPerPoint: setting('minutes_per_point'), freeLeft: bank.freeLeft(),
    screen: bank.view(), subjects,
    homework: all('SELECT id, note, status, points, created_at FROM homework ORDER BY id DESC LIMIT 5'),
  });
});

app.get('/api/lessons/:id', kid, (req, res) => {
  const l = get('SELECT id, title, body, key_points, lang FROM lessons WHERE id = ?', req.params.id);
  if (!l) return res.status(404).json({ error: 'not_found' });
  res.json({
    ...l, key_points: JSON.parse(l.key_points), status: lessonStatus(l.id),
    questions: all('SELECT id, q, options FROM questions WHERE lesson_id = ?', l.id)
      .map((q) => ({ ...q, options: JSON.parse(q.options) })), // answers stay on the server
  });
});

app.post('/api/lessons/:id/attempt', kid, wrap((req, res) => {
  const lesson = get('SELECT id, title FROM lessons WHERE id = ?', req.params.id);
  if (!lesson) return res.status(404).json({ error: 'not_found' });
  const questions = all('SELECT * FROM questions WHERE lesson_id = ?', lesson.id);
  const answers = req.body.answers || {};
  const review = questions.map((q) => {
    const options = JSON.parse(q.options);
    const given = answers[q.id];
    return { id: q.id, q: q.q, given: options[given] ?? null, correct: options[q.answer], right: given === q.answer, explanation: q.explanation };
  });
  const score = review.filter((r) => r.right).length;
  const passed = score / questions.length * 100 >= setting('pass_score');
  // Points are paid once per lesson: full reward for the first pass, and a smaller
  // effort reward for the first honest try, so a bad quiz never leaves him with nothing.
  const before = get('SELECT MAX(passed) AS passed, COUNT(*) AS n FROM attempts WHERE lesson_id = ?', lesson.id);
  let points = 0;
  if (passed && !before.passed) points = bank.earn('quiz', setting('points_pass'), lesson.title);
  else if (!passed && !before.n) points = bank.earn('effort', setting('points_effort'), lesson.title);
  const { id } = run('INSERT INTO attempts (lesson_id, score, total, passed, wrong, points, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    lesson.id, score, questions.length, passed ? 1 : 0, JSON.stringify(review.filter((r) => !r.right)), points, now());
  // Correct answers are only shown once he has passed; otherwise he goes to revision first.
  res.json({
    attemptId: id, score, total: questions.length, passed, points, balance: bank.balance(),
    review: passed ? review : review.map(({ correct, explanation, ...r }) => r),
  });
}));

app.post('/api/attempts/:id/revision', kid, wrap(async (req, res) => {
  const attempt = get('SELECT * FROM attempts WHERE id = ?', req.params.id);
  if (!attempt) return res.status(404).json({ error: 'not_found' });
  const lesson = get('SELECT * FROM lessons WHERE id = ?', attempt.lesson_id);
  if (!attempt.revision) {
    attempt.revision = await ai.makeRevision(lesson, JSON.parse(attempt.wrong));
    run('UPDATE attempts SET revision = ? WHERE id = ?', attempt.revision, attempt.id);
  }
  res.json({ lessonId: lesson.id, title: lesson.title, lang: lesson.lang, revision: attempt.revision });
}));

app.post('/api/screen/redeem', kid, wrap((req, res) => res.json(bank.redeem(Number(req.body.minutes)))));
app.post('/api/screen/pause', kid, wrap((req, res) => res.json(bank.pause())));
app.post('/api/screen/resume', kid, wrap((req, res) => res.json(bank.resume())));

// ---------- uploads ----------
const upload = (types) => multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, randomBytes(12).toString('hex') + path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '')),
  }),
  limits: { fileSize: 40 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, types.test(file.mimetype)),
}).single('file');

app.post('/api/homework', kid, upload(/^image\//), wrap((req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no_photo' });
  run('INSERT INTO homework (note, photo, created_at) VALUES (?, ?, ?)', String(req.body.note || '').slice(0, 200), req.file.filename, now());
  res.json({ ok: true });
}));

app.get('/uploads/:file', kid, (req, res) => res.sendFile(path.join(UPLOAD_DIR, path.basename(req.params.file))));

// ---------- parent ----------
app.get('/api/parent/summary', parent, (req, res) => {
  const t0 = startOfToday();
  const weak = all(`SELECT l.id, l.title, s.name AS subject, COUNT(a.id) AS tries, MAX(a.score * 100 / a.total) AS best
    FROM lessons l JOIN attempts a ON a.lesson_id = l.id JOIN subjects s ON s.id = l.subject_id
    GROUP BY l.id HAVING MAX(a.passed) = 0 ORDER BY MAX(a.created_at) DESC LIMIT 10`);
  res.json({
    kidName: setting('kid_name'),
    balance: bank.balance(), freeLeft: bank.freeLeft(), screen: bank.view(), network: network.status(),
    today: {
      attempts: all(`SELECT l.title, s.name AS subject, a.score, a.total, a.passed, a.points, a.created_at
        FROM attempts a JOIN lessons l ON l.id = a.lesson_id JOIN subjects s ON s.id = l.subject_id
        WHERE a.created_at >= ? ORDER BY a.id DESC`, t0),
      earned: get('SELECT COALESCE(SUM(points), 0) AS s FROM ledger WHERE points > 0 AND created_at >= ?', t0).s,
      usedMinutes: get("SELECT COALESCE(SUM(minutes), 0) AS s FROM ledger WHERE type = 'redeem' AND created_at >= ?", t0).s,
    },
    weak,
    homework: all("SELECT * FROM homework WHERE status = 'pending' ORDER BY id"),
    subjects: all('SELECT id, name FROM subjects ORDER BY id'),
    documents: all(`SELECT d.id, d.filename, d.status, d.note, s.name AS subject,
      (SELECT COUNT(*) FROM lessons WHERE document_id = d.id) AS lessons
      FROM documents d JOIN subjects s ON s.id = d.subject_id ORDER BY d.id DESC`),
    ai: process.env.AI_MODE === 'mock' ? { mock: true, connected: true } : chatgpt.status(),
  });
});

app.post('/api/parent/homework/:id', parent, wrap((req, res) => {
  const hw = get("SELECT * FROM homework WHERE id = ? AND status = 'pending'", req.params.id);
  if (!hw) return res.status(404).json({ error: 'not_found' });
  const approved = req.body.decision === 'approve';
  const points = approved ? bank.earn('homework', setting('points_homework'), hw.note) : 0;
  run('UPDATE homework SET status = ?, points = ?, decided_at = ? WHERE id = ?', approved ? 'approved' : 'rejected', points, now(), hw.id);
  res.json({ ok: true, points });
}));

app.post('/api/parent/bonus', parent, wrap((req, res) => {
  const points = int(req.body.points, 1, 1000, 0);
  if (!points) return res.status(400).json({ error: 'bad_amount' });
  res.json({ added: bank.earn('bonus', points, String(req.body.note || '').slice(0, 100)), balance: bank.balance() });
}));

app.post('/api/parent/lock', parent, wrap((req, res) => res.json(bank.setLocked(!!req.body.locked))));

app.get('/api/parent/settings', parent, (req, res) => {
  const keys = ['kid_name', 'grade', 'lang', 'daily_free_minutes', 'minutes_per_point', 'max_points', 'pass_score', 'points_pass', 'points_effort', 'points_homework'];
  res.json({
    ...Object.fromEntries(keys.map((k) => [k, setting(k)])),
    devices: all('SELECT name, mac FROM devices ORDER BY id'),
    subjects: all('SELECT id, name FROM subjects ORDER BY id'),
    network: network.status(),
  });
});

app.post('/api/parent/settings', parent, wrap((req, res) => {
  const b = req.body;
  for (const who of ['parent', 'kid']) {
    if (b[`${who}_pin`]) {
      if (!validPin(b[`${who}_pin`])) return res.status(400).json({ error: 'bad_input' });
      setSetting(`${who}_pin`, hashPin(b[`${who}_pin`]));
    }
  }
  saveRules(b);
  res.json({ ok: true });
}));

app.delete('/api/parent/subjects/:id', parent, wrap((req, res) => {
  for (const d of all('SELECT file FROM documents WHERE subject_id = ?', req.params.id)) fs.rmSync(path.join(UPLOAD_DIR, d.file), { force: true });
  run('DELETE FROM subjects WHERE id = ?', req.params.id);
  res.json({ ok: true });
}));

// PDFs become lessons in the background, one at a time, so plan limits are used gently.
let queue = Promise.resolve();
async function processDocument(id) {
  const doc = get('SELECT * FROM documents WHERE id = ?', id);
  if (!doc) return;
  const status = (s, note = null) => run('UPDATE documents SET status = ?, note = ? WHERE id = ?', s, note, id);
  try {
    status('working');
    const chunks = await ai.pdfChunks(fs.readFileSync(path.join(UPLOAD_DIR, doc.file)));
    if (!chunks.length) return status('error', 'no_text'); // scanned PDF: pictures of pages, no real text
    const done = get('SELECT COUNT(*) AS n FROM lessons WHERE document_id = ?', id).n; // resume after a failure
    for (let i = done; i < Math.min(chunks.length, ai.MAX_LESSONS); i++) {
      const lesson = await ai.makeLesson(chunks[i], i + 1);
      if (!get('SELECT 1 FROM documents WHERE id = ?', id)) return; // deleted meanwhile
      if (!lesson) continue;
      const row = run('INSERT INTO lessons (document_id, subject_id, idx, title, body, key_points, lang, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, doc.subject_id, i, lesson.title, lesson.lesson, JSON.stringify(lesson.key_points), ai.isArabic(lesson.lesson) ? 'ar' : 'en', chunks[i], now());
      for (const q of lesson.quiz) {
        run('INSERT INTO questions (lesson_id, q, options, answer, explanation) VALUES (?, ?, ?, ?, ?)', row.id, q.q, JSON.stringify(q.options), q.answer, q.explanation);
      }
    }
    status('ready', chunks.length > ai.MAX_LESSONS ? 'truncated' : null);
  } catch (err) {
    console.error('[lessons]', err.message || err);
    status('error', String(err.message || err).slice(0, 300));
  }
}
const enqueue = (id) => { queue = queue.then(() => processDocument(id)); };

app.post('/api/parent/documents', parent, upload(/^application\/pdf$/), wrap((req, res) => {
  const subject = get('SELECT id FROM subjects WHERE id = ?', req.body.subject_id);
  if (!req.file || !subject) return res.status(400).json({ error: 'bad_input' });
  const { id } = run('INSERT INTO documents (subject_id, filename, file, created_at) VALUES (?, ?, ?, ?)',
    subject.id, Buffer.from(req.file.originalname, 'latin1').toString('utf8').slice(0, 120), req.file.filename, now());
  enqueue(id);
  res.json({ id });
}));

app.post('/api/parent/documents/:id/retry', parent, wrap((req, res) => { enqueue(Number(req.params.id)); res.json({ ok: true }); }));

app.delete('/api/parent/documents/:id', parent, wrap((req, res) => {
  const doc = get('SELECT file FROM documents WHERE id = ?', req.params.id);
  if (doc) fs.rmSync(path.join(UPLOAD_DIR, doc.file), { force: true });
  run('DELETE FROM documents WHERE id = ?', req.params.id);
  res.json({ ok: true });
}));

// ---------- ChatGPT connection ----------
app.get('/api/parent/chatgpt', parent, wrap(async (req, res) => {
  const s = chatgpt.status();
  res.json({ ...s, redirectHost: `127.0.0.1:${chatgpt.PORT}`, models: s.connected ? await chatgpt.listModels().catch(() => []) : [] });
}));
app.post('/api/parent/chatgpt/connect', parent, wrap(async (req, res) => {
  // OpenAI sends the browser back to 127.0.0.1, so this only works on the machine running Hassala.
  if (req.headers.host !== `127.0.0.1:${chatgpt.PORT}`) return res.status(400).json({ error: 'not_local' });
  res.json({ url: await chatgpt.startSignIn() });
}));
app.post('/api/parent/chatgpt/model', parent, wrap((req, res) => { chatgpt.setModel(String(req.body.model)); res.json({ ok: true }); }));
app.post('/api/parent/chatgpt/disconnect', parent, wrap((req, res) => { chatgpt.disconnect(); res.json({ ok: true }); }));

app.get('/auth/callback', async (req, res) => {
  let message = '';
  try { await chatgpt.finishSignIn(req.query); } catch (err) { message = err.message || 'Sign-in failed.'; }
  res.redirect(`/#/parent/settings${message ? `?error=${encodeURIComponent(message)}` : '?connected=1'}`);
});

app.use(express.static(path.join(import.meta.dirname, 'public')));
app.use((err, req, res, next) => res.status(400).json({ error: 'bad_request', message: String(err.message || err) }));

// Anything interrupted by a restart goes back in the queue.
for (const d of all("SELECT id FROM documents WHERE status IN ('queued', 'working')")) enqueue(d.id);
bank.tick();
setInterval(bank.tick, 3000);

app.listen(chatgpt.PORT, () => {
  console.log(`Hassala is running:  http://127.0.0.1:${chatgpt.PORT}`);
  console.log(`Router adapter: ${network.adapterName()}${process.env.AI_MODE === 'mock' ? '  |  AI: demo mode (no ChatGPT)' : ''}`);
});
