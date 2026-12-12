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
CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY, lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  score INTEGER NOT NULL, total INTEGER NOT NULL, passed INTEGER NOT NULL, wrong TEXT NOT NULL,
  points INTEGER NOT NULL, revision TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS homework (
  id INTEGER PRIMARY KEY, note TEXT NOT NULL DEFAULT '', photo TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', points INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, decided_at INTEGER);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY, type TEXT NOT NULL, points INTEGER NOT NULL, minutes INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
`);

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
export const today = () => new Date().toLocaleDateString('en-CA');
export const startOfToday = () => new Date(new Date().setHours(0, 0, 0, 0)).getTime();
