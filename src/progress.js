// Streaks, the weekly goal, exam plans and the progress report.
import { all, get, setting, setSetting, now, dayOf, today } from './db.js';
import * as bank from './bank.js';

const DAY = 864e5;
const STUDY_TYPES = "('quiz', 'effort', 'homework', 'exam')";
const startOfDay = (ms) => new Date(new Date(ms).setHours(0, 0, 0, 0)).getTime();

/** Midnight at the start of the week containing `ms` (the parent chooses the first weekday). */
export function weekStart(ms = now()) {
  const d = new Date(startOfDay(ms));
  d.setDate(d.getDate() - ((d.getDay() - setting('week_start') + 7) % 7));
  return d.getTime();
}

/** A "study day" is a day with at least one passed quiz or exam practice. */
const studyDays = (since = 0) =>
  new Set(all('SELECT created_at FROM attempts WHERE passed = 1 AND created_at >= ?', since).map((a) => dayOf(a.created_at)));

export function streak() {
  const days = studyDays(now() - 400 * DAY);
  const studiedToday = days.has(today());
  let count = 0;
  // Today not studied yet does not break the streak; it only breaks once a whole day is missed.
  for (let t = studiedToday ? now() : now() - DAY; days.has(dayOf(t)); t -= DAY) count++;
  return { count, studiedToday, every: setting('streak_every'), bonus: setting('streak_bonus') };
}

export function weeklyGoal() {
  const type = setting('weekly_goal_type'), target = setting('weekly_goal_target'), from = weekStart();
  let progress;
  if (type === 'days') progress = studyDays(from).size;
  else if (type === 'points') progress = get(`SELECT COALESCE(SUM(points), 0) AS s FROM ledger WHERE type IN ${STUDY_TYPES} AND created_at >= ?`, from).s;
  else {
    // Different lessons passed this week, plus exam practices passed (one per exam per day), so re-doing one lesson does not count twice.
    const passed = all('SELECT lesson_id, exam_id, created_at FROM attempts WHERE passed = 1 AND created_at >= ?', from);
    progress = new Set(passed.map((a) => (a.lesson_id ? `l${a.lesson_id}` : `e${a.exam_id}-${dayOf(a.created_at)}`))).size;
  }
  return { type, target, progress, bonus: setting('weekly_goal_bonus'), done: target > 0 && progress >= target };
}

/** Call right after a passed attempt is saved. Pays streak and weekly-goal bonuses that just became due. */
export function afterPass() {
  const bonuses = [];
  const s = streak();
  if (s.every > 0 && s.count > 0 && s.count % s.every === 0 && setting('streak_paid') !== today()) {
    setSetting('streak_paid', today());
    const points = bank.earn('streak', s.bonus, `${s.count}`);
    if (points) bonuses.push({ type: 'streak', points, days: s.count });
  }
  const g = weeklyGoal();
  if (g.done && setting('goal_paid') !== weekStart()) {
    setSetting('goal_paid', weekStart());
    const points = bank.earn('goal', g.bonus);
    if (points) bonuses.push({ type: 'goal', points });
  }
  return bonuses;
}

// ----- lessons and exams -----
/** new | retry | passed, plus his best score in %. */
export function lessonState(lessonId) {
  const a = get('SELECT MAX(passed) AS passed, COUNT(*) AS n, MAX(score * 100.0 / total) AS best FROM attempts WHERE lesson_id = ?', lessonId);
  return { status: a.passed ? 'passed' : a.n ? 'retry' : 'new', best: Math.round(a.best || 0) };
}

export function examLessons(exam) {
  const ids = JSON.parse(exam.lesson_ids);
  const lessons = all('SELECT id, title FROM lessons WHERE subject_id = ? ORDER BY document_id, idx', exam.subject_id)
    .filter((l) => !ids.length || ids.includes(l.id));
  return lessons.map((l) => ({ ...l, ...lessonState(l.id) }));
}

/** Where he stands for one exam, and what today's share of the plan is. */
export function examStatus(exam) {
  const lessons = examLessons(exam);
  const daysLeft = Math.round((startOfDay(new Date(`${exam.date}T12:00:00`).getTime()) - startOfDay(now())) / DAY);
  // Weakest first: lessons he failed, then ones he has not opened.
  const open = lessons.filter((l) => l.status !== 'passed').sort((a, b) => (a.status === 'retry' ? 0 : 1) - (b.status === 'retry' ? 0 : 1));
  // Spread what is left evenly over the days before the exam (the exam day itself is not a study day).
  const perDay = Math.ceil(open.length / Math.max(1, daysLeft));
  const practicedToday = !!get('SELECT 1 FROM attempts WHERE exam_id = ? AND passed = 1 AND created_at >= ?', exam.id, startOfDay(now()));
  return {
    id: exam.id, name: exam.name, date: exam.date, subject_id: exam.subject_id, questions: exam.questions, bonus: exam.bonus,
    lesson_ids: JSON.parse(exam.lesson_ids), daysLeft,
    lessonsTotal: lessons.length, lessonsPassed: lessons.length - open.length,
    readiness: lessons.length ? Math.round(lessons.reduce((s, l) => s + l.best, 0) / lessons.length) : 0,
    todayLessons: daysLeft >= 0 ? open.slice(0, perDay) : [],
    practicedToday,
    practiceDays: get('SELECT COUNT(DISTINCT date(created_at / 1000, \'unixepoch\', \'localtime\')) AS n FROM attempts WHERE exam_id = ? AND passed = 1', exam.id).n,
  };
}

/** Exams that have not passed yet, soonest first. */
export const upcomingExams = () =>
  all('SELECT * FROM exams WHERE date >= ? ORDER BY date', today()).map(examStatus);

// ----- report -----
export function report(weeks = 8) {
  const first = weekStart() - (weeks - 1) * 7 * DAY;
  const series = [];
  for (let i = 0; i < weeks; i++) {
    // Rebuilt from a date each time so daylight-saving shifts cannot drift the boundaries.
    const from = weekStart(first + i * 7 * DAY + DAY / 2), to = weekStart(from + 7 * DAY + DAY / 2);
    const a = get('SELECT COUNT(*) AS n, COALESCE(SUM(passed), 0) AS passed, AVG(score * 100.0 / total) AS avg FROM attempts WHERE created_at >= ? AND created_at < ?', from, to);
    series.push({
      week: dayOf(from),
      points: get(`SELECT COALESCE(SUM(points), 0) AS s FROM ledger WHERE points > 0 AND type != 'refund' AND created_at >= ? AND created_at < ?`, from, to).s,
      screenMinutes: get("SELECT COALESCE(SUM(minutes), 0) AS s FROM ledger WHERE type = 'redeem' AND created_at >= ? AND created_at < ?", from, to).s,
      quizzes: a.n, passed: a.passed, avgScore: a.n ? Math.round(a.avg) : null,
      studyDays: new Set(all('SELECT created_at FROM attempts WHERE passed = 1 AND created_at >= ? AND created_at < ?', from, to).map((x) => dayOf(x.created_at))).size,
    });
  }
  const subjects = all('SELECT id, name FROM subjects ORDER BY id').map((s) => {
    const lessons = all('SELECT id FROM lessons WHERE subject_id = ?', s.id).map((l) => lessonState(l.id));
    const tried = lessons.filter((l) => l.status !== 'new');
    return {
      name: s.name, lessons: lessons.length, passed: lessons.filter((l) => l.status === 'passed').length,
      avgBest: tried.length ? Math.round(tried.reduce((sum, l) => sum + l.best, 0) / tried.length) : null,
    };
  });
  // How he does at each difficulty, from the questions he got wrong vs. was asked.
  const levels = [1, 2, 3].map((level) => {
    const r = get('SELECT COALESCE(SUM(asked), 0) AS asked, COALESCE(SUM(got), 0) AS got FROM level_results WHERE level = ? AND created_at >= ?', level, first);
    return { level, asked: r.asked, correct: r.asked ? Math.round(r.got * 100 / r.asked) : null };
  });
  return { weeks: series, subjects, levels, streak: streak(), goal: weeklyGoal() };
}
