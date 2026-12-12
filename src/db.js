// SQLite storage (built into Node, no native dependency).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'hassala.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS auth_sessions (token TEXT PRIMARY KEY, role TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS devices (id INTEGER PRIMARY KEY, name TEXT NOT NULL, mac TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS subjects (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  filename TEXT NOT NULL, file TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', note TEXT,
  created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL, idx INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  key_points TEXT NOT NULL, lang TEXT NOT NULL, source TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY, lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  q TEXT NOT NULL, options TEXT NOT NULL, answer INTEGER NOT NULL, explanation TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS exams (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  date TEXT NOT NULL, lesson_ids TEXT NOT NULL DEFAULT '[]', questions INTEGER NOT NULL DEFAULT 8,
  bonus INTEGER NOT NULL DEFAULT 15, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS quizzes (
  id INTEGER PRIMARY KEY, lesson_id INTEGER, exam_id INTEGER, question_ids TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, days TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rewards (id INTEGER PRIMARY KEY, name TEXT NOT NULL, cost INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reward_requests (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, cost INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL, decided_at INTEGER);
CREATE TABLE IF NOT EXISTS homework (
  id INTEGER PRIMARY KEY, note TEXT NOT NULL DEFAULT '', photo TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', points INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, decided_at INTEGER);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY, type TEXT NOT NULL, points INTEGER NOT NULL, minutes INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
`);

const ATTEMPTS = `(
  id INTEGER PRIMARY KEY, lesson_id INTEGER REFERENCES lessons(id) ON DELETE CASCADE,
  exam_id INTEGER REFERENCES exams(id) ON DELETE CASCADE,
  score REAL NOT NULL, total REAL NOT NULL, passed INTEGER NOT NULL, wrong TEXT NOT NULL,
  points INTEGER NOT NULL, revision TEXT, created_at INTEGER NOT NULL)`;
db.exec(`CREATE TABLE IF NOT EXISTS attempts ${ATTEMPTS}`);
db.exec(`CREATE TABLE IF NOT EXISTS level_results (
  attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  level INTEGER NOT NULL, asked REAL NOT NULL, got REAL NOT NULL, created_at INTEGER NOT NULL)`);

// Upgrades for databases created by an earlier version.
const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
const addColumn = (table, name, def) => {
  if (columns(table).includes(name)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  return true;
};
addColumn('documents', 'kind', "TEXT NOT NULL DEFAULT 'material'"); // material (book) | past (old quiz or exam)
addColumn('documents', 'style', 'TEXT'); // text of a past paper, shown to the AI as a style example
addColumn('questions', 'type', "TEXT NOT NULL DEFAULT 'mcq'"); // mcq | open
addColumn('questions', 'level', 'INTEGER NOT NULL DEFAULT 2');  // 1 easy, 2 medium, 3 hard
if (!columns('attempts').includes('exam_id')) {
  db.exec(`ALTER TABLE attempts RENAME TO attempts_old;
    CREATE TABLE attempts ${ATTEMPTS};
    INSERT INTO attempts (id, lesson_id, score, total, passed, wrong, points, revision, created_at)
      SELECT id, lesson_id, score, total, passed, wrong, points, revision, created_at FROM attempts_old;
    DROP TABLE attempts_old;`);
}
// "remaining" = how much of an earning is still unspent, so the oldest points are spent and expire first.
if (addColumn('ledger', 'remaining', 'INTEGER NOT NULL DEFAULT 0')) {
  db.exec('UPDATE ledger SET remaining = points WHERE points > 0');
  let spent = -db.prepare('SELECT COALESCE(SUM(points), 0) AS s FROM ledger WHERE points < 0').get().s;
  for (const row of db.prepare('SELECT id, remaining FROM ledger WHERE remaining > 0 ORDER BY id').all()) {
    if (spent <= 0) break;
    const take = Math.min(spent, row.remaining);
    db.prepare('UPDATE ledger SET remaining = remaining - ? WHERE id = ?').run(take, row.id);
    spent -= take;
  }
}

export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const run = (sql, ...p) => {
  const r = db.prepare(sql).run(...p);
  return { id: Number(r.lastInsertRowid), changes: Number(r.changes) };
};

const DEFAULTS = {
  kid_name: '', grade: '5', lang: 'en',
  daily_free_minutes: 30, // free screen time every day, never earned
  minutes_per_point: 1,
  max_points: 180,        // cap on the bank, stops weekend binges
  pass_score: 70,         // % needed to pass a quiz
  points_pass: 20, points_effort: 5, points_homework: 15,
  locked: false,          // parent's pause button (dinner, bedtime)
  points_expire_days: 14, // unspent points disappear after this many days (0 = never)
  quiz_easy: 2, quiz_medium: 2, quiz_hard: 1, // how many questions of each level in a lesson quiz
  open_questions: true,   // include written-answer questions, graded by the AI
  streak_every: 3, streak_bonus: 10,          // bonus each time he completes N study days in a row
  weekly_goal_type: 'quizzes',                // quizzes | days | points
  weekly_goal_target: 5, weekly_goal_bonus: 30,
  week_start: 0,          // 0 = Sunday ... 6 = Saturday
  screen: { state: 'idle', remaining: 0, endsAt: 0 },
};

export function setting(key) {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  return row ? JSON.parse(row.value) : DEFAULTS[key] ?? null;
}
export function setSetting(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key, JSON.stringify(value));
}
export const now = () => Date.now();
/** Local calendar day, used for the daily allowance and "today" summaries. */
export const dayOf = (ms) => new Date(ms).toLocaleDateString('en-CA');
export const today = () => dayOf(Date.now());
export const startOfToday = () => new Date(new Date().setHours(0, 0, 0, 0)).getTime();
