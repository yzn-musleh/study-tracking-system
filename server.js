// Hassala: study from school PDFs, earn points, redeem them for screen time.
import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { all, get, run, setting, setSetting, now, today, startOfToday, UPLOAD_DIR } from './src/db.js';
import * as bank from './src/bank.js';
import * as network from './src/network.js';
import * as chatgpt from './src/chatgpt.js';
import * as ai from './src/ai.js';
import * as progress from './src/progress.js';
import * as discover from './src/discover.js';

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
    ['points_expire_days', 0, 365], ['quiz_easy', 0, 6], ['quiz_medium', 0, 6], ['quiz_hard', 0, 6],
    ['streak_every', 0, 30], ['streak_bonus', 0, 500], ['weekly_goal_target', 0, 10000], ['weekly_goal_bonus', 0, 1000], ['week_start', 0, 6],
  ]) if (b[key] !== undefined && b[key] !== '') setSetting(key, int(b[key], min, max, setting(key)));
  if (setting('quiz_easy') + setting('quiz_medium') + setting('quiz_hard') === 0) setSetting('quiz_medium', 1);
  if (typeof b.open_questions === 'boolean') setSetting('open_questions', b.open_questions);
  if (['quizzes', 'days', 'points'].includes(b.weekly_goal_type)) setSetting('weekly_goal_type', b.weekly_goal_type);
  if (Array.isArray(b.schedules)) {
    run('DELETE FROM schedules');
    const time = /^([01]\d|2[0-3]):[0-5]\d$/;
    for (const x of b.schedules.slice(0, 20)) {
      const days = [...new Set((x?.days || []).map(Number))].filter((d) => d >= 0 && d <= 6);
      if (days.length && time.test(x.start) && time.test(x.end) && x.start !== x.end) {
        run('INSERT INTO schedules (name, days, start, end) VALUES (?, ?, ?, ?)', String(x.name || '').trim().slice(0, 40), JSON.stringify(days), x.start, x.end);
      }
    }
    bank.tick();
  }
  if (Array.isArray(b.rewards)) {
    run('DELETE FROM rewards');
    for (const x of b.rewards.slice(0, 30)) {
      const cost = int(x?.cost, 1, 100000, 0);
      if (x?.name?.trim() && cost) run('INSERT INTO rewards (name, cost) VALUES (?, ?)', String(x.name).trim().slice(0, 60), cost);
    }
  }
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
const shuffle = (arr) => arr.map((v) => [Math.random(), v]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);

/**
 * Picks a quiz from a question bank: so many easy, medium and hard, and inside each
 * level a mix of multiple-choice and written questions. `pool` is taken in order,
 * so the caller can put the questions it prefers first.
 */
function draw(pool, counts) {
  if (!setting('open_questions') && pool.some((q) => q.type === 'mcq')) pool = pool.filter((q) => q.type === 'mcq');
  const picked = [];
  for (const level of [1, 2, 3]) {
    const byType = { mcq: pool.filter((q) => q.level === level && q.type === 'mcq'), open: pool.filter((q) => q.level === level && q.type === 'open') };
    for (let i = 0; i < counts[level]; i++) {
      const first = i % 2 ? 'open' : 'mcq', second = i % 2 ? 'mcq' : 'open';
      const q = byType[first].shift() || byType[second].shift();
      if (q) picked.push(q);
    }
  }
  // A thin bank (few questions at one level) is topped up from whatever is left.
  const want = counts[1] + counts[2] + counts[3];
  for (const q of pool) { if (picked.length >= want) break; if (!picked.includes(q)) picked.push(q); }
  return picked.sort((x, y) => x.level - y.level); // easy ones first, as a warm-up
}

function startQuiz(res, questions, lessonId, examId) {
  if (!questions.length) return res.status(400).json({ error: 'no_questions' });
  run('DELETE FROM quizzes WHERE created_at < ?', now() - 864e5);
  const { id } = run('INSERT INTO quizzes (lesson_id, exam_id, question_ids, created_at) VALUES (?, ?, ?, ?)',
    lessonId, examId, JSON.stringify(questions.map((q) => q.id)), now());
  res.json({
    quizId: id,
    // Correct answers stay on the server.
    questions: questions.map((q) => ({ id: q.id, q: q.q, type: q.type, level: q.level, lang: q.lang, options: q.type === 'mcq' ? shuffle(JSON.parse(q.options).map((text, index) => ({ text, index }))) : undefined })),
  });
}

app.get('/api/kid/home', kid, (req, res) => {
  const subjects = all('SELECT id, name FROM subjects ORDER BY id').map((s) => ({
    ...s,
    lessons: all('SELECT id, title FROM lessons WHERE subject_id = ? ORDER BY document_id, idx', s.id)
      .map((l) => ({ ...l, ...progress.lessonState(l.id) })),
  })).filter((s) => s.lessons.length);
  res.json({
    kidName: setting('kid_name'),
    balance: bank.balance(), maxPoints: setting('max_points'),
    minutesPerPoint: setting('minutes_per_point'), freeLeft: bank.freeLeft(),
    expiring: bank.expiringSoon(), expireDays: setting('points_expire_days'),
    screen: bank.view(), subjects,
    streak: progress.streak(), goal: progress.weeklyGoal(),
    exams: progress.upcomingExams(),
    rewards: all('SELECT id, name, cost FROM rewards ORDER BY cost'),
    rewardRequests: all("SELECT id, name, status FROM reward_requests WHERE status = 'pending' OR decided_at > ? ORDER BY id DESC LIMIT 5", now() - 3 * 864e5),
    homework: all('SELECT id, note, status, points, created_at FROM homework ORDER BY id DESC LIMIT 5'),
  });
});

app.get('/api/lessons/:id', kid, (req, res) => {
  const l = get('SELECT id, title, body, key_points, lang FROM lessons WHERE id = ?', req.params.id);
  if (!l) return res.status(404).json({ error: 'not_found' });
  res.json({ ...l, key_points: JSON.parse(l.key_points), ...progress.lessonState(l.id) });
});

app.post('/api/lessons/:id/quiz', kid, wrap((req, res) => {
  const lesson = get('SELECT id, lang FROM lessons WHERE id = ?', req.params.id);
  if (!lesson) return res.status(404).json({ error: 'not_found' });
  const pool = shuffle(all('SELECT * FROM questions WHERE lesson_id = ?', lesson.id)).map((q) => ({ ...q, lang: lesson.lang }));
  startQuiz(res, draw(pool, { 1: setting('quiz_easy'), 2: setting('quiz_medium'), 3: setting('quiz_hard') }), lesson.id, null);
}));

// Exam practice: questions from all the exam's lessons, leaning towards the ones he has not passed.
app.post('/api/exams/:id/quiz', kid, wrap((req, res) => {
  const exam = get('SELECT * FROM exams WHERE id = ?', req.params.id);
  if (!exam) return res.status(404).json({ error: 'not_found' });
  const lessons = progress.examLessons(exam);
  const weak = new Set(lessons.filter((l) => l.status !== 'passed').map((l) => l.id));
  const langs = Object.fromEntries(all('SELECT id, lang FROM lessons').map((l) => [l.id, l.lang]));
  const pool = shuffle(lessons.flatMap((l) => all('SELECT * FROM questions WHERE lesson_id = ?', l.id)))
    .map((q) => ({ ...q, lang: langs[q.lesson_id] }))
    .sort((x, y) => weak.has(y.lesson_id) - weak.has(x.lesson_id));
  // Same easy/medium/hard proportions as a lesson quiz, scaled to the exam's size.
  const mix = [setting('quiz_easy'), setting('quiz_medium'), setting('quiz_hard')];
  const sum = mix[0] + mix[1] + mix[2];
  const counts = { 1: Math.round(exam.questions * mix[0] / sum), 3: Math.round(exam.questions * mix[2] / sum) };
  counts[2] = Math.max(0, exam.questions - counts[1] - counts[3]);
  startQuiz(res, draw(pool, counts), null, exam.id);
}));

app.post('/api/quizzes/:id/attempt', kid, wrap(async (req, res) => {
  const quiz = get('SELECT * FROM quizzes WHERE id = ?', req.params.id);
  if (!quiz) return res.status(404).json({ error: 'not_found' });
  const questions = JSON.parse(quiz.question_ids).map((id) => get('SELECT * FROM questions WHERE id = ?', id)).filter(Boolean);
  if (!questions.length) return res.status(404).json({ error: 'not_found' });
  const answers = req.body.answers || {};
  const marks = await ai.gradeOpen(questions.filter((q) => q.type === 'open')
    .map((q) => ({ id: q.id, q: q.q, model: JSON.parse(q.options)[0], answer: answers[q.id] })));
  if (!run('DELETE FROM quizzes WHERE id = ?', quiz.id).changes) return res.status(409).json({ error: 'already_done' }); // one try per quiz

  const review = questions.map((q) => {
    const options = JSON.parse(q.options);
    const base = { id: q.id, q: q.q, type: q.type, level: q.level, lesson_id: q.lesson_id, explanation: q.explanation };
    if (q.type === 'open') {
      return { ...base, given: String(answers[q.id] ?? '').trim().slice(0, 500), correct: options[0], score: marks[q.id].score, feedback: marks[q.id].feedback };
    }
    return { ...base, given: options[answers[q.id]] ?? null, correct: options[q.answer], score: answers[q.id] === q.answer ? 1 : 0, feedback: '' };
  });
  // Harder questions are worth more: easy 1, medium 2, hard 3.
  const total = review.reduce((s, r) => s + r.level, 0);
  const earned = review.reduce((s, r) => s + r.level * r.score, 0);
  const percent = Math.round(earned * 100 / total);
  const passed = percent >= setting('pass_score');

  let points = 0;
  if (quiz.lesson_id) {
    // Paid once per lesson: the full reward for the first pass, and a smaller effort reward
    // for the first honest try, so a bad quiz never leaves him with nothing.
    const title = get('SELECT title FROM lessons WHERE id = ?', quiz.lesson_id)?.title || '';
    const before = get('SELECT MAX(passed) AS passed, COUNT(*) AS n FROM attempts WHERE lesson_id = ?', quiz.lesson_id);
    if (passed && !before.passed) points = bank.earn('quiz', setting('points_pass'), title);
    else if (!passed && !before.n) points = bank.earn('effort', setting('points_effort'), title);
  } else if (passed) {
    // Exam practice pays its bonus once a day.
    const exam = get('SELECT * FROM exams WHERE id = ?', quiz.exam_id);
    const doneToday = get('SELECT 1 FROM attempts WHERE exam_id = ? AND passed = 1 AND created_at >= ?', quiz.exam_id, startOfToday());
    if (exam && !doneToday) points = bank.earn('exam', exam.bonus, exam.name);
  }
  const { id } = run('INSERT INTO attempts (lesson_id, exam_id, score, total, passed, wrong, points, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    quiz.lesson_id, quiz.exam_id, earned, total, passed ? 1 : 0,
    JSON.stringify(review.filter((r) => r.score < 1).map(({ q, correct, lesson_id }) => ({ q, correct, lesson_id }))), points, now());
  for (const level of [1, 2, 3]) {
    const at = review.filter((r) => r.level === level);
    if (at.length) run('INSERT INTO level_results (attempt_id, level, asked, got, created_at) VALUES (?, ?, ?, ?, ?)', id, level, at.length, at.reduce((s, r) => s + r.score, 0), now());
  }
  const bonuses = passed ? progress.afterPass() : [];
  res.json({
    attemptId: id, percent, passed, points, bonuses, balance: bank.balance(), lessonId: quiz.lesson_id, examId: quiz.exam_id,
    // Correct answers are only shown once he has passed; otherwise he goes to revision first.
    review: review.map(({ lesson_id, correct, explanation, ...r }) => (passed ? { ...r, correct, explanation } : r)),
  });
}));

app.post('/api/attempts/:id/revision', kid, wrap(async (req, res) => {
  const attempt = get('SELECT * FROM attempts WHERE id = ?', req.params.id);
  if (!attempt) return res.status(404).json({ error: 'not_found' });
  const wrong = JSON.parse(attempt.wrong);
  const ids = attempt.lesson_id ? [attempt.lesson_id] : [...new Set(wrong.map((w) => w.lesson_id))];
  const lessons = ids.map((id) => get('SELECT title, lang, source FROM lessons WHERE id = ?', id)).filter(Boolean);
  if (!lessons.length || !wrong.length) return res.status(404).json({ error: 'not_found' });
  if (!attempt.revision) {
    attempt.revision = await ai.makeRevision(lessons.map((l) => l.source).join('\n\n'), lessons[0].lang, wrong);
    run('UPDATE attempts SET revision = ? WHERE id = ?', attempt.revision, attempt.id);
  }
  const exam = attempt.exam_id && get('SELECT name FROM exams WHERE id = ?', attempt.exam_id);
  res.json({ lessonId: attempt.lesson_id, examId: attempt.exam_id, title: exam ? exam.name : lessons[0].title, lang: lessons[0].lang, revision: attempt.revision });
}));

app.post('/api/rewards/:id/buy', kid, wrap((req, res) => {
  const reward = get('SELECT * FROM rewards WHERE id = ?', req.params.id);
  if (!reward) return res.status(404).json({ error: 'not_found' });
  bank.spend(reward.cost, reward.name);
  run('INSERT INTO reward_requests (name, cost, created_at) VALUES (?, ?, ?)', reward.name, reward.cost, now());
  res.json({ ok: true, balance: bank.balance() });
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
  const weak = all(`SELECT l.id, l.title, s.name AS subject, COUNT(a.id) AS tries, CAST(ROUND(MAX(a.score * 100.0 / a.total)) AS INTEGER) AS best
    FROM lessons l JOIN attempts a ON a.lesson_id = l.id JOIN subjects s ON s.id = l.subject_id
    GROUP BY l.id HAVING MAX(a.passed) = 0 ORDER BY MAX(a.created_at) DESC LIMIT 10`);
  res.json({
    kidName: setting('kid_name'),
    balance: bank.balance(), freeLeft: bank.freeLeft(), screen: bank.view(), network: network.status(),
    today: {
      attempts: all(`SELECT COALESCE(l.title, e.name) AS title, s.name AS subject, a.exam_id, CAST(ROUND(a.score * 100.0 / a.total) AS INTEGER) AS percent, a.passed, a.points, a.created_at
        FROM attempts a LEFT JOIN lessons l ON l.id = a.lesson_id LEFT JOIN exams e ON e.id = a.exam_id
        JOIN subjects s ON s.id = COALESCE(l.subject_id, e.subject_id)
        WHERE a.created_at >= ? ORDER BY a.id DESC`, t0),
      earned: get('SELECT COALESCE(SUM(points), 0) AS s FROM ledger WHERE points > 0 AND created_at >= ?', t0).s,
      usedMinutes: get("SELECT COALESCE(SUM(minutes), 0) AS s FROM ledger WHERE type = 'redeem' AND created_at >= ?", t0).s,
    },
    weak,
    streak: progress.streak(), goal: progress.weeklyGoal(), exams: progress.upcomingExams(),
    expiring: bank.expiringSoon(),
    rewardRequests: all("SELECT * FROM reward_requests WHERE status = 'pending' ORDER BY id"),
    homework: all("SELECT * FROM homework WHERE status = 'pending' ORDER BY id"),
    subjects: all('SELECT id, name FROM subjects ORDER BY id'),
    documents: all(`SELECT d.id, d.filename, d.status, d.note, d.kind, s.name AS subject,
      (SELECT COUNT(*) FROM lessons WHERE document_id = d.id) AS lessons,
      EXISTS (SELECT 1 FROM documents p WHERE p.subject_id = d.subject_id AND p.kind = 'past' AND p.status = 'ready') AS has_past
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
  const keys = ['kid_name', 'grade', 'lang', 'daily_free_minutes', 'minutes_per_point', 'max_points', 'pass_score', 'points_pass', 'points_effort', 'points_homework',
    'points_expire_days', 'quiz_easy', 'quiz_medium', 'quiz_hard', 'open_questions', 'streak_every', 'streak_bonus',
    'weekly_goal_type', 'weekly_goal_target', 'weekly_goal_bonus', 'week_start'];
  res.json({
    ...Object.fromEntries(keys.map((k) => [k, setting(k)])),
    devices: all('SELECT name, mac FROM devices ORDER BY id'),
    subjects: all('SELECT id, name FROM subjects ORDER BY id'),
    schedules: all('SELECT name, days, start, end FROM schedules ORDER BY id').map((x) => ({ ...x, days: JSON.parse(x.days) })),
    rewards: all('SELECT name, cost FROM rewards ORDER BY id'),
    network: network.status(),
  });
});

// ----- finding devices without typing MAC addresses -----
let lastScan = null;
app.get('/api/parent/network/scan', parent, wrap(async (req, res) => {
  const found = await discover.scan();
  const mine = all('SELECT mac FROM devices').map((d) => d.mac.toLowerCase());
  const me = (await discover.whoIs(req.socket.remoteAddress || ''))?.mac;
  // "isNew" = was not there on the previous scan: switch a device on between two scans to spot it.
  const devices = found.map((d) => ({ ...d, added: mine.includes(d.mac), isNew: !!lastScan && !lastScan.has(d.mac), me: d.mac === me }));
  lastScan = new Set(found.map((d) => d.mac));
  res.json({ devices: devices.sort((x, y) => y.isNew - x.isNew || y.me - x.me) });
}));
app.get('/api/parent/network/me', parent, wrap(async (req, res) => {
  res.json({ device: await discover.whoIs(req.socket.remoteAddress || '') });
}));

// ----- exams, goals, rewards, report -----
app.get('/api/parent/plan', parent, (req, res) => {
  res.json({
    today: today(),
    streak: progress.streak(), goal: progress.weeklyGoal(),
    exams: all('SELECT * FROM exams ORDER BY date').map(progress.examStatus),
    subjects: all('SELECT id, name FROM subjects ORDER BY id').map((s) => ({
      ...s, lessons: all('SELECT id, title FROM lessons WHERE subject_id = ? ORDER BY document_id, idx', s.id),
    })),
  });
});

app.post('/api/parent/exams', parent, wrap((req, res) => {
  const b = req.body;
  const subject = get('SELECT id FROM subjects WHERE id = ?', b.subject_id);
  if (!b.name?.trim() || !subject || !/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) return res.status(400).json({ error: 'bad_input' });
  const fields = [String(b.name).trim().slice(0, 60), subject.id, b.date,
    JSON.stringify((Array.isArray(b.lesson_ids) ? b.lesson_ids : []).map(Number).filter(Number.isInteger)),
    int(b.questions, 3, 30, 8), int(b.bonus, 0, 500, 15)];
  if (b.id) run('UPDATE exams SET name = ?, subject_id = ?, date = ?, lesson_ids = ?, questions = ?, bonus = ? WHERE id = ?', ...fields, b.id);
  else run('INSERT INTO exams (name, subject_id, date, lesson_ids, questions, bonus, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', ...fields, now());
  res.json({ ok: true });
}));
app.delete('/api/parent/exams/:id', parent, wrap((req, res) => { run('DELETE FROM exams WHERE id = ?', req.params.id); res.json({ ok: true }); }));

app.post('/api/parent/reward-requests/:id', parent, wrap((req, res) => {
  const r = get("SELECT * FROM reward_requests WHERE id = ? AND status = 'pending'", req.params.id);
  if (!r) return res.status(404).json({ error: 'not_found' });
  const given = req.body.decision === 'given';
  if (!given) bank.earn('refund', r.cost, r.name);
  run('UPDATE reward_requests SET status = ?, decided_at = ? WHERE id = ?', given ? 'given' : 'refunded', now(), r.id);
  res.json({ ok: true });
}));

app.get('/api/parent/report', parent, (req, res) => res.json(progress.report(int(req.query.weeks, 2, 26, 8))));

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
    if (doc.kind === 'past') { // a past quiz or exam: keep its text as a style example, no AI call
      run('UPDATE documents SET style = ? WHERE id = ?', chunks.join('\n').slice(0, 3000), id);
      return status('ready');
    }
    const done = get('SELECT COUNT(*) AS n FROM lessons WHERE document_id = ?', id).n; // resume after a failure
    for (let i = done; i < Math.min(chunks.length, ai.MAX_LESSONS); i++) {
      const lesson = await ai.makeLesson(chunks[i], i + 1, styleFor(doc.subject_id));
      if (!get('SELECT 1 FROM documents WHERE id = ?', id)) return; // deleted meanwhile
      if (!lesson) continue;
      const row = run('INSERT INTO lessons (document_id, subject_id, idx, title, body, key_points, lang, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, doc.subject_id, i, lesson.title, lesson.lesson, JSON.stringify(lesson.key_points), ai.isArabic(lesson.lesson) ? 'ar' : 'en', chunks[i], now());
      for (const q of lesson.questions) {
        run('INSERT INTO questions (lesson_id, q, options, answer, explanation, type, level) VALUES (?, ?, ?, ?, ?, ?, ?)',
          row.id, q.q, JSON.stringify(q.options), q.answer, q.explanation, q.type, q.level);
      }
    }
    status('ready', chunks.length > ai.MAX_LESSONS ? 'truncated' : null);
  } catch (err) {
    console.error('[lessons]', err.message || err);
    status('error', String(err.message || err).slice(0, 300));
  }
}
const enqueue = (id) => { queue = queue.then(() => processDocument(id)); };

/** Past quizzes and exams Mom uploaded for a subject, newest first, as one style sample for the AI. */
function styleFor(subjectId) {
  return all("SELECT filename, style FROM documents WHERE subject_id = ? AND kind = 'past' AND status = 'ready' ORDER BY id DESC LIMIT 3", subjectId)
    .map((d) => `--- ${d.filename} ---\n${d.style}`).join('\n\n').slice(0, 6000);
}

/** Rewrite the question bank of a book's lessons in the style of the past papers. Lessons and his results stay. */
async function restyleDocument(id) {
  const doc = get("SELECT * FROM documents WHERE id = ? AND kind = 'material'", id);
  if (!doc) return;
  const status = (s, note = null) => run('UPDATE documents SET status = ?, note = ? WHERE id = ?', s, note, id);
  try {
    status('working');
    for (const l of all('SELECT id, idx, source FROM lessons WHERE document_id = ?', id)) {
      const lesson = await ai.makeLesson(l.source, l.idx + 1, styleFor(doc.subject_id));
      if (!lesson || !get('SELECT 1 FROM lessons WHERE id = ?', l.id)) continue;
      run('DELETE FROM quizzes'); // quizzes in progress point at the old questions
      run('DELETE FROM questions WHERE lesson_id = ?', l.id);
      for (const q of lesson.questions) {
        run('INSERT INTO questions (lesson_id, q, options, answer, explanation, type, level) VALUES (?, ?, ?, ?, ?, ?, ?)',
          l.id, q.q, JSON.stringify(q.options), q.answer, q.explanation, q.type, q.level);
      }
    }
    status('ready', doc.note === 'truncated' ? 'truncated' : null);
  } catch (err) {
    console.error('[restyle]', err.message || err);
    status('ready', String(err.message || err).slice(0, 300)); // the old questions are still there
  }
}

app.post('/api/parent/documents', parent, upload(/^application\/pdf$/), wrap((req, res) => {
  const subject = get('SELECT id FROM subjects WHERE id = ?', req.body.subject_id);
  if (!req.file || !subject) return res.status(400).json({ error: 'bad_input' });
  const { id } = run('INSERT INTO documents (subject_id, filename, file, kind, created_at) VALUES (?, ?, ?, ?, ?)',
    subject.id, Buffer.from(req.file.originalname, 'latin1').toString('utf8').slice(0, 120), req.file.filename, req.body.kind === 'past' ? 'past' : 'material', now());
  enqueue(id);
  res.json({ id });
}));

app.post('/api/parent/documents/:id/retry', parent, wrap((req, res) => { enqueue(Number(req.params.id)); res.json({ ok: true }); }));

app.post('/api/parent/documents/:id/restyle', parent, wrap((req, res) => {
  const id = Number(req.params.id);
  queue = queue.then(() => restyleDocument(id));
  res.json({ ok: true });
}));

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
