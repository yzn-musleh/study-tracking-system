// Points bank and the single screen-time clock shared by all his devices.
import { get, run, setting, setSetting, now, today } from './db.js';
import * as network from './network.js';

export class BankError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export const balance = () => get('SELECT COALESCE(SUM(points), 0) AS s FROM ledger').s;

/** Add points, never past the cap. Returns what was actually added. */
export function earn(type, points, note = '') {
  const added = Math.max(0, Math.min(points, setting('max_points') - balance()));
  if (added > 0) run('INSERT INTO ledger (type, points, note, created_at) VALUES (?, ?, ?, ?)', type, added, note, now());
  return added;
}

export function freeLeft() {
  const used = setting('free_used');
  return Math.max(0, setting('daily_free_minutes') - (used?.date === today() ? used.minutes : 0));
}

const screen = () => setting('screen');
const remaining = (s) => (s.state === 'running' ? Math.max(0, Math.ceil((s.endsAt - now()) / 1000)) : s.remaining);

export function view() {
  const s = screen();
  const left = remaining(s);
  return { state: s.state === 'running' && left === 0 ? 'idle' : s.state, remaining: left, locked: setting('locked') };
}

/** Spend minutes: today's free allowance first, then points. Starts or extends the clock. */
export function redeem(minutes) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 600) throw new BankError('bad_amount');
  if (setting('locked')) throw new BankError('locked');
  const free = Math.min(minutes, freeLeft());
  const points = Math.ceil((minutes - free) / setting('minutes_per_point'));
  if (points > balance()) throw new BankError('not_enough');

  if (free > 0) {
    const used = setting('free_used');
    setSetting('free_used', { date: today(), minutes: (used?.date === today() ? used.minutes : 0) + free });
  }
  run('INSERT INTO ledger (type, points, minutes, created_at) VALUES (?, ?, ?, ?)', 'redeem', -points, minutes, now());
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
  if (setting('locked')) throw new BankError('locked');
  const s = screen();
  if (s.state === 'paused' && s.remaining > 0) {
    setSetting('screen', { state: 'running', remaining: 0, endsAt: now() + s.remaining * 1000 });
  }
  return tick();
}

/** Parent's pause button: locks everything and saves his remaining minutes. */
export function setLocked(locked) {
  setSetting('locked', !!locked);
  if (locked) pause();
  return tick();
}

/** Expire the clock and make the router match. Runs every few seconds. */
export function tick() {
  const s = screen();
  if (s.state === 'running' && now() >= s.endsAt) setSetting('screen', { state: 'idle', remaining: 0, endsAt: 0 });
  const open = screen().state === 'running' && !setting('locked');
  network.sync(open ? 'open' : 'blocked');
  return view();
}
