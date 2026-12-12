// Points bank and the single screen-time clock shared by all his devices.
import { all, get, run, setting, setSetting, now, today } from './db.js';
import * as network from './network.js';

export class BankError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export const balance = () => get('SELECT COALESCE(SUM(points), 0) AS s FROM ledger').s;

/** Add points, never past the cap. Returns what was actually added. */
export function earn(type, points, note = '') {
  const added = Math.max(0, Math.min(Math.round(points), setting('max_points') - balance()));
  if (added > 0) run('INSERT INTO ledger (type, points, remaining, note, created_at) VALUES (?, ?, ?, ?, ?)', type, added, added, note, now());
  return added;
}

/** Take points out, oldest earnings first (so the oldest are also the first to be used before they expire). */
function take(type, points, minutes = 0, note = '') {
  if (points > balance()) throw new BankError('not_enough');
  let left = points;
  for (const row of all('SELECT id, remaining FROM ledger WHERE remaining > 0 ORDER BY created_at, id')) {
    if (left <= 0) break;
    const part = Math.min(left, row.remaining);
    run('UPDATE ledger SET remaining = remaining - ? WHERE id = ?', part, row.id);
    left -= part;
  }
  run('INSERT INTO ledger (type, points, minutes, note, created_at) VALUES (?, ?, ?, ?, ?)', type, -points, minutes, note, now());
}
export const spend = (points, note) => take('reward', points, 0, note);

/** Unspent points older than the parent's limit disappear. */
function expire() {
  const days = setting('points_expire_days');
  if (!days) return;
  const old = get('SELECT COALESCE(SUM(remaining), 0) AS s FROM ledger WHERE remaining > 0 AND created_at < ?', now() - days * 864e5).s;
  if (!old) return;
  run('UPDATE ledger SET remaining = 0 WHERE remaining > 0 AND created_at < ?', now() - days * 864e5);
  run('INSERT INTO ledger (type, points, created_at) VALUES (?, ?, ?)', 'expired', -old, now());
}

/** Points that will expire within the next two days, so he can be warned. */
export function expiringSoon() {
  const days = setting('points_expire_days');
  if (!days) return 0;
  return get('SELECT COALESCE(SUM(remaining), 0) AS s FROM ledger WHERE remaining > 0 AND created_at < ?', now() - (days - 2) * 864e5).s;
}

export function freeLeft() {
  const used = setting('free_used');
  return Math.max(0, setting('daily_free_minutes') - (used?.date === today() ? used.minutes : 0));
}

// ----- locks: the parent's button, and scheduled quiet times (bedtime, school hours) -----
const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** The schedule that is locking screens right now, if any. Windows may cross midnight. */
export function activeSchedule(at = new Date()) {
  const day = at.getDay(), m = at.getHours() * 60 + at.getMinutes();
  for (const s of all('SELECT * FROM schedules')) {
    const days = JSON.parse(s.days), start = minutesOf(s.start), end = minutesOf(s.end);
    const hit = start < end
      ? days.includes(day) && m >= start && m < end
      : start > end && ((days.includes(day) && m >= start) || (days.includes((day + 6) % 7) && m < end));
    if (hit) return { name: s.name, until: s.end };
  }
  return null;
}

export function lock() {
  if (setting('locked')) return { locked: true, reason: 'parent' };
  const s = activeSchedule();
  return s ? { locked: true, reason: 'schedule', name: s.name, until: s.until } : { locked: false };
}

const screen = () => setting('screen');
const remaining = (s) => (s.state === 'running' ? Math.max(0, Math.ceil((s.endsAt - now()) / 1000)) : s.remaining);

export function view() {
  const s = screen();
  const left = remaining(s);
  return { state: s.state === 'running' && left === 0 ? 'idle' : s.state, remaining: left, ...lock() };
}

/** Spend minutes: today's free allowance first, then points. Starts or extends the clock. */
export function redeem(minutes) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 600) throw new BankError('bad_amount');
  if (lock().locked) throw new BankError('locked');
  const free = Math.min(minutes, freeLeft());
  const points = Math.ceil((minutes - free) / setting('minutes_per_point'));
  take('redeem', points, minutes);
  if (free > 0) {
    const used = setting('free_used');
    setSetting('free_used', { date: today(), minutes: (used?.date === today() ? used.minutes : 0) + free });
  }
  const s = screen();
  setSetting('screen', { state: 'running', remaining: 0, endsAt: now() + (remaining(s) + minutes * 60) * 1000 });
  return tick();
}

/** Re-block and keep the minutes that are left. */
export function pause() {
  const s = screen();
  if (s.state === 'running') setSetting('screen', { state: 'paused', remaining: remaining(s), endsAt: 0 });
  return tick();
}

export function resume() {
  if (lock().locked) throw new BankError('locked');
  const s = screen();
  if (s.state === 'paused' && s.remaining > 0) {
    setSetting('screen', { state: 'running', remaining: 0, endsAt: now() + s.remaining * 1000 });
  }
  return tick();
}

/** Parent's pause button: locks everything and saves his remaining minutes. */
export function setLocked(locked) {
  setSetting('locked', !!locked);
  return tick();
}

/** Expire the clock and old points, apply locks, and make the router match. Runs every few seconds. */
export function tick() {
  let s = screen();
  if (s.state === 'running' && now() >= s.endsAt) setSetting('screen', (s = { state: 'idle', remaining: 0, endsAt: 0 }));
  // Any lock (button or schedule) pauses the clock, so his remaining minutes are saved.
  if (s.state === 'running' && lock().locked) setSetting('screen', (s = { state: 'paused', remaining: remaining(s), endsAt: 0 }));
  expire();
  network.sync(s.state === 'running' ? 'open' : 'blocked');
  return view();
}
