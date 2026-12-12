import { t, lang, setLang, hasLang } from './i18n.js';
import { barChart, lineChart, levelBars, wireTips } from './charts.js';

const $app = document.getElementById('app');
const $top = document.getElementById('top');
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel) => $app.querySelector(sel);
const on = (sel, ev, fn) => $app.querySelectorAll(sel).forEach((el) => el.addEventListener(ev, fn));
const val = (id) => $(`#${id}`).value.trim();

let state = {};
let timers = [];
const every = (ms, fn) => timers.push(setInterval(() => Promise.resolve().then(fn).catch(() => {}), ms));

async function api(path, { method = 'GET', body, form } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: form || (body ? JSON.stringify(body) : undefined),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.error === 'unauthorized' && state.role) go('#/'); // session ended
  if (!res.ok) throw Object.assign(new Error(data.message || data.error || 'error'), { code: data.error, status: res.status });
  return data;
}

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 3000);
}
const fail = (err) => toast(err?.code === 'ai' ? err.message : t('error'));

function header() {
  $top.innerHTML = `<span class="brand">${h(t('appName'))}</span>
    <button id="langBtn">${h(t('otherLang'))}</button>
    ${state.role ? `<button id="outBtn">${h(t('logout'))}</button>` : ''}`;
  $top.querySelector('#langBtn').onclick = () => { setLang(lang === 'ar' ? 'en' : 'ar'); route(); };
  const out = $top.querySelector('#outBtn');
  if (out) out.onclick = async () => { await api('/api/logout', { method: 'POST' }); go('#/'); };
}

async function boot() {
  state = await api('/api/state');
  if (!hasLang()) setLang(state.lang || 'en'); else setLang(lang);
  route();
}

/** Refresh who is signed in first, then move, so a page never renders for the wrong role. */
async function go(hash) {
  state = await api('/api/state');
  if (location.hash === hash) route(); else location.hash = hash;
}

function route() {
  timers.forEach(clearInterval); timers = [];
  speechSynthesis?.cancel();
  header();
  const [path, query] = location.hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  if (!state.setup) return setupPage();
  if (!state.role) return loginPage();
  if (state.role === 'parent') {
    if (parts[1] === 'material') return parentMaterial();
    if (parts[1] === 'plan') return parentPlan();
    if (parts[1] === 'report') return parentReport();
    if (parts[1] === 'settings') return parentSettings(new URLSearchParams(query));
    return parentToday();
  }
  if (parts[0] === 'lesson') return lessonPage(parts[1]);
  if (parts[0] === 'quiz') return quizPage(`/api/lessons/${parts[1]}/quiz`, `#/lesson/${parts[1]}`);
  if (parts[0] === 'exam') return quizPage(`/api/exams/${parts[1]}/quiz`, '#/');
  if (parts[0] === 'revision') return revisionPage(parts[1]);
  return kidHome();
}
window.addEventListener('hashchange', route);

// ---------- small shared pieces ----------
const deviceRow = (d = {}) => `<div class="row device">
  <input class="grow" data-f="name" placeholder="${h(t('deviceName'))}" value="${h(d.name)}">
  <input class="grow" data-f="mac" placeholder="AA:BB:CC:DD:EE:FF" value="${h(d.mac)}" dir="ltr">
  <button type="button" class="ghost small rm">${h(t('remove'))}</button></div>`;

/** Rows that can be added and removed: devices, rewards, schedules. */
function bindRows(listSel, addSel, rowHtml) {
  const wire = () => on(`${listSel} .rm`, 'click', (e) => e.target.closest(`${listSel} > *`).remove());
  wire();
  if ($(addSel)) $(addSel).onclick = () => { $(listSel).insertAdjacentHTML('beforeend', rowHtml()); wire(); };
  return wire;
}
const readRows = (sel) => [...$app.querySelectorAll(sel)].map((el) =>
  Object.fromEntries([...el.querySelectorAll('[data-f]')].map((i) => [i.dataset.f, i.value.trim()])));
const readDevices = () => readRows('.device');

const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const time = (ms) => new Date(ms).toLocaleTimeString(lang === 'ar' ? 'ar' : 'en', { hour: 'numeric', minute: '2-digit' });
const dayNames = () => Array.from({ length: 7 }, (_, d) => new Date(2024, 0, 7 + d).toLocaleDateString(lang === 'ar' ? 'ar' : 'en', { weekday: 'short' }));
const paragraphs = (text) => text.split(/\n+/).filter((p) => p.trim()).map((p) => `<p>${h(p)}</p>`).join('');
const dirOf = (l) => `dir="${l === 'ar' ? 'rtl' : 'ltr'}" lang="${l}"`;
const levelTag = (level) => `<span class="tag lvl${level}">${h(t(`level${level}`))}</span>`;
const statusTag = (s) => `<span class="tag ${s === 'passed' ? 'good' : s === 'retry' ? 'bad' : 'gold'}">${h(t(s === 'passed' ? 'statusPassed' : s === 'retry' ? 'statusRetry' : 'statusNew'))}</span>`;
const meter = (value, max) => `<div class="meter"><div style="width:${Math.min(100, max ? Math.round(value * 100 / max) : 0)}%"></div></div>`;
const lockText = (s) => (s.reason === 'schedule' ? `${t('lockedSchedule')} ${s.name} (${t('until')} ${s.until})` : t('locked'));
const examWhen = (e) => (e.daysLeft === 0 ? t('examToday') : e.daysLeft === 1 ? t('examTomorrow') : `${t('examIn')} ${e.daysLeft} ${t('days')}`);

// ---------- setup & login ----------
function setupPage() {
  $app.innerHTML = `<h1>${h(t('welcome'))}</h1><p class="muted">${h(t('welcomeSub'))}</p>
  <form id="f">
    <div class="card"><div class="fields">
      <div><label>${h(t('kidName'))}</label><input id="kid_name" required></div>
      <div><label>${h(t('grade'))}</label><input id="grade" value="5"></div>
      <div><label>${h(t('language'))}</label><select id="lang"><option value="en">English</option><option value="ar" ${lang === 'ar' ? 'selected' : ''}>العربية</option></select></div>
      <div><label>${h(t('parentPin'))}</label><input id="parent_pin" type="password" inputmode="numeric" required></div>
      <div><label>${h(t('kidPin'))}</label><input id="kid_pin" type="password" inputmode="numeric" required></div>
    </div></div>
    <div class="card"><h2>${h(t('subjects'))}</h2><input id="subjects"><p class="muted">${h(t('subjectsHint'))}</p></div>
    <div class="card"><h2>${h(t('rules'))}</h2><div class="fields">
      <div><label>${h(t('dailyFree'))}</label><input id="daily_free_minutes" type="number" value="30" min="0"></div>
      <div><label>${h(t('minutesPerPoint'))}</label><input id="minutes_per_point" type="number" value="1" min="1"></div>
      <div><label>${h(t('maxPoints'))}</label><input id="max_points" type="number" value="180" min="10"></div>
    </div></div>
    <button>${h(t('start'))}</button>
  </form>`;
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/setup', { method: 'POST', body: {
        kid_name: val('kid_name'), grade: val('grade'), lang: val('lang'), parent_pin: val('parent_pin'), kid_pin: val('kid_pin'),
        subjects: val('subjects').split(/[,،]/),
        daily_free_minutes: val('daily_free_minutes'), minutes_per_point: val('minutes_per_point'), max_points: val('max_points'),
      } });
      setLang(val('lang'));
      go('#/parent/settings');
    } catch (err) { toast(err.code === 'bad_input' ? t('pinsBad') : t('error')); }
  };
}

function loginPage() {
  let who = 'kid';
  const draw = () => {
    $app.innerHTML = `<div class="card center"><h1>${h(t('whoAreYou'))}</h1>
      <div class="row" style="justify-content:center">
        <button class="${who === 'kid' ? '' : 'ghost'}" data-who="kid">${h(state.kidName)}</button>
        <button class="${who === 'parent' ? '' : 'ghost'}" data-who="parent">${h(t('iAmParent'))}</button>
      </div>
      <form id="f" class="stack" style="max-width:260px;margin:18px auto 0">
        <input id="pin" type="password" inputmode="numeric" placeholder="${h(t('pin'))}" autocomplete="off" required>
        <button>${h(t('enter'))}</button>
      </form></div>`;
    on('[data-who]', 'click', (e) => { who = e.target.dataset.who; draw(); });
    $('#pin').focus();
    $('#f').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/api/login', { method: 'POST', body: { role: who, pin: val('pin') } }); go('#/'); }
      catch (err) { toast(t(err.code === 'wait' ? 'wait' : 'wrongPin')); }
    };
  };
  draw();
}

// ---------- kid ----------
function streakGoalCard(d) {
  const s = d.streak, g = d.goal;
  const toBonus = s.every ? s.every - (s.count % s.every) : 0;
  return `<div class="card"><div class="duo">
    <div><div class="big">${s.count}</div><b>${h(t('streakDays'))}</b>
      <div class="muted">${s.studiedToday ? (s.every ? `${toBonus} ${h(t('streakNext'))} +${s.bonus}` : '') : h(t('streakToday'))}</div></div>
    ${g.target ? `<div><b>${h(t('weeklyGoal'))}</b><div class="muted">${g.progress} / ${g.target} ${h(t(`goal_${g.type}`))}</div>
      ${meter(g.progress, g.target)}<div class="muted">${g.done ? h(t('goalDone')) : `+${g.bonus} ${h(t('points'))}`}</div></div>` : ''}
  </div></div>`;
}

async function kidHome() {
  let d;
  const load = async () => { d = await api('/api/kid/home'); draw(); };
  const act = async (path, body) => {
    try { await api(path, { method: 'POST', body }); }
    catch (err) { toast(err.code === 'not_enough' ? t('notEnough') : err.code === 'locked' ? lockText(d.screen) : t('error')); }
    load();
  };
  function draw() {
    const s = d.screen;
    $app.innerHTML = `<h1>${h(t('hi'))} ${h(d.kidName)}</h1>
    <div class="card bank">
      ${s.state === 'idle'
        ? `<div class="points">${d.balance}</div><div>${h(t('points'))} ${h(t('inBank'))}</div>`
        : `<div class="clock" id="clock">${clock(s.remaining)}</div><div>${h(t(s.state === 'paused' ? 'paused' : 'timeLeft'))} · ${d.balance} ${h(t('points'))}</div>`}
      <div class="muted">${d.freeLeft} ${h(t('freeToday'))}</div>
      ${s.locked ? `<p></p><div class="notice">${h(lockText(s))}</div>` : `<div class="row">
        ${s.state === 'running' ? `<button id="pause">${h(t('pause'))}</button>` : ''}
        ${s.state === 'paused' ? `<button id="resume" class="gold">${h(t('resume'))}</button>` : ''}
        ${[15, 30, 60].map((m) => `<button data-min="${m}">${s.state === 'idle' ? h(t('redeem')) : '+'} ${m} ${h(t('min'))}</button>`).join('')}
      </div>`}
      ${d.expiring ? `<p></p><div class="notice">${d.expiring} ${h(t('expiringNote'))}</div>` : ''}
    </div>
    ${streakGoalCard(d)}
    ${d.exams.map((e) => `<div class="card exam"><div class="row"><h2 class="grow" style="margin:0">${h(e.name)}</h2><span class="tag gold">${h(examWhen(e))}</span></div>
      ${meter(e.lessonsPassed, e.lessonsTotal)}
      ${e.todayLessons.length ? `<p class="muted" style="margin:10px 0 0"><b>${h(t('todayPlan'))}</b></p><ul class="list">
        ${e.todayLessons.map((l) => `<li><a href="#/lesson/${l.id}">${h(l.title)}</a>${statusTag(l.status)}</li>`).join('')}</ul>` : `<p class="muted" style="margin-top:10px">${h(t('planDone'))}</p>`}
      <div class="row" style="margin-top:10px"><a class="btn" href="#/exam/${e.id}">${h(t('practice'))}${e.practicedToday ? '' : ` +${e.bonus}`}</a>
        ${e.practicedToday ? `<span class="tag good">${h(t('practiceDone'))}</span>` : ''}</div></div>`).join('')}
    <div class="card"><h2>${h(t('lessons'))}</h2>
      ${d.subjects.length ? d.subjects.map((sub) => `<p class="muted"><b>${h(sub.name)}</b></p><ul class="list">
        ${sub.lessons.map((l) => `<li><a href="#/lesson/${l.id}">${h(l.title)}</a>${statusTag(l.status)}</li>`).join('')}</ul>`).join('')
        : `<p class="muted">${h(t('noLessons'))}</p>`}
    </div>
    ${d.rewards.length || d.rewardRequests.length ? `<div class="card"><h2>${h(t('rewards'))}</h2><ul class="list">
      ${d.rewards.map((r) => `<li><span style="flex:1"><b>${h(r.name)}</b></span><span class="tag gold">${r.cost} ${h(t('points'))}</span>
        <button class="small" data-buy="${r.id}" ${r.cost > d.balance ? 'disabled' : ''}>${h(t('buy'))}</button></li>`).join('')}
      ${d.rewardRequests.map((r) => `<li><span style="flex:1">${h(r.name)}</span><span class="tag ${r.status === 'given' ? 'good' : ''}">${h(t(r.status === 'pending' ? 'bought' : r.status))}</span></li>`).join('')}
    </ul></div>` : ''}
    <div class="card"><h2>${h(t('homework'))}</h2><p class="muted">${h(t('homeworkHint'))}</p>
      <form id="hw" class="stack">
        <input id="note" placeholder="${h(t('note'))}" maxlength="200">
        <input id="photo" type="file" accept="image/*" capture="environment" required>
        <button>${h(t('sendPhoto'))}</button>
      </form>
      ${d.homework.length ? `<ul class="list" style="margin-top:12px">${d.homework.map((x) => `<li><span style="flex:1">${h(x.note || t('homework'))}</span>
        <span class="tag ${x.status === 'approved' ? 'good' : x.status === 'rejected' ? 'bad' : ''}">${h(t(x.status))}${x.points ? ` +${x.points}` : ''}</span></li>`).join('')}</ul>` : ''}
    </div>`;
    on('[data-min]', 'click', (e) => act('/api/screen/redeem', { minutes: Number(e.target.dataset.min) }));
    on('[data-buy]', 'click', (e) => act(`/api/rewards/${e.target.dataset.buy}/buy`));
    if ($('#pause')) $('#pause').onclick = () => act('/api/screen/pause');
    if ($('#resume')) $('#resume').onclick = () => act('/api/screen/resume');
    $('#hw').onsubmit = async (e) => {
      e.preventDefault();
      const form = new FormData();
      form.append('note', val('note'));
      form.append('file', $('#photo').files[0]);
      try { await api('/api/homework', { method: 'POST', form }); toast(t('sent')); load(); } catch (err) { fail(err); }
    };
  }
  await load();
  every(1000, () => {
    if (d.screen.state !== 'running') return;
    d.screen.remaining = Math.max(0, d.screen.remaining - 1);
    const el = $('#clock');
    if (el) el.textContent = clock(d.screen.remaining);
    if (d.screen.remaining === 0) load();
  });
  every(15000, () => { if (!['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName) && !$('#photo')?.files.length) load(); });
}

function speakButton(text, lessonLang) {
  if (!('speechSynthesis' in window)) return '';
  setTimeout(() => {
    const btn = $('#speak');
    if (!btn) return;
    btn.onclick = () => {
      if (speechSynthesis.speaking) { speechSynthesis.cancel(); btn.textContent = t('listen'); return; }
      // Short pieces: long utterances get cut off in some browsers.
      const parts = text.split(/\n+|(?<=[.!?؟])\s+/).filter((p) => p.trim());
      parts.forEach((p, i) => {
        const u = new SpeechSynthesisUtterance(p);
        u.lang = lessonLang === 'ar' ? 'ar-SA' : 'en-US';
        u.rate = 0.9;
        if (i === parts.length - 1) u.onend = () => { btn.textContent = t('listen'); };
        speechSynthesis.speak(u);
      });
      btn.textContent = t('stop');
    };
  });
  return `<button id="speak" class="gold">${h(t('listen'))}</button>`;
}

async function lessonPage(id) {
  const l = await api(`/api/lessons/${id}`);
  $app.innerHTML = `<p><a href="#/">← ${h(t('back'))}</a></p>
  <div class="card lesson" ${dirOf(l.lang)}>
    <h1>${h(l.title)}</h1>
    <div class="row" style="margin-bottom:14px">${speakButton(`${l.title}.\n${l.body}`, l.lang)}</div>
    ${paragraphs(l.body)}
    ${l.key_points.length ? `<h2>${h(t('keyPoints'))}</h2><ul>${l.key_points.map((k) => `<li>${h(k)}</li>`).join('')}</ul>` : ''}
  </div>
  <a class="btn" href="#/quiz/${l.id}">${h(t('takeQuiz'))}</a>`;
}

/** A quiz is a fresh draw each time: a mix of easy, medium and hard, some to pick and some to write. */
async function quizPage(startUrl, backHash) {
  let quiz;
  try { quiz = await api(startUrl, { method: 'POST' }); }
  catch (err) { fail(err); location.hash = backHash; return; }
  $app.innerHTML = `<p><a href="${backHash}">← ${h(t('back'))}</a></p>
  <form id="quiz" class="card"><h1>${h(t('quiz'))}</h1>
    ${quiz.questions.map((q, n) => `<div class="question" ${dirOf(q.lang)}><div class="q">${n + 1}. ${h(q.q)} ${levelTag(q.level)}</div>
      ${q.type === 'open'
        ? `<textarea name="q${q.id}" rows="2" maxlength="500" placeholder="${h(t('writeAnswer'))}"></textarea>`
        : q.options.map((o) => `<label class="option"><input type="radio" name="q${q.id}" value="${o.index}"> ${h(o.text)}</label>`).join('')}</div>`).join('')}
    <button id="send">${h(t('submit'))}</button></form>`;
  $('#quiz').onsubmit = async (e) => {
    e.preventDefault();
    const answers = {};
    for (const q of quiz.questions) {
      if (q.type === 'open') {
        answers[q.id] = $(`textarea[name=q${q.id}]`).value.trim();
        if (!answers[q.id]) return toast(t('answerAll'));
      } else {
        const picked = $(`input[name=q${q.id}]:checked`);
        if (!picked) return toast(t('answerAll'));
        answers[q.id] = Number(picked.value);
      }
    }
    const btn = $('#send');
    btn.disabled = true; btn.textContent = t('checking');
    try { resultPage(await api(`/api/quizzes/${quiz.quizId}/attempt`, { method: 'POST', body: { answers } })); }
    catch (err) { fail(err); btn.disabled = false; btn.textContent = t('submit'); }
  };
}

function resultPage(r) {
  window.scrollTo(0, 0);
  const mark = (x) => (x.score === 1 ? ['right', '✓'] : x.score > 0 ? ['half', '½'] : ['wrong', '✗']);
  $app.innerHTML = `<div class="card center">
    <h1>${h(t(r.passed ? 'passedTitle' : 'failedTitle'))}</h1>
    <div class="big">${r.percent}%</div>
    <p>${r.points ? `<span class="tag gold">${h(t('earned'))} +${r.points} ${h(t('points'))}</span> ` : ''}
      ${r.bonuses.map((b) => `<span class="tag gold">${h(t(`bonus_${b.type}`))} +${b.points}</span>`).join(' ')}</p>
    <div class="row" style="justify-content:center;margin-top:12px">
      ${r.passed ? `<a class="btn" href="#/">${h(t('home'))}</a>` : `<button id="revise">${h(t('revise'))}</button>`}
    </div></div>
  <div class="card review">${r.review.map((x) => `<div class="question">
      <div class="q ${mark(x)[0]}">${mark(x)[1]} ${h(x.q)} ${levelTag(x.level)}</div>
      <div class="muted">${h(t('yourAnswer'))}: ${h(x.given)}</div>
      ${x.correct && x.score < 1 ? `<div class="muted">${h(t('correctAnswer'))}: ${h(x.correct)}</div>` : ''}
      ${x.feedback ? `<div class="muted">${h(x.feedback)}</div>` : ''}
      ${x.explanation ? `<div class="muted">${h(x.explanation)}</div>` : ''}</div>`).join('')}</div>`;
  if ($('#revise')) $('#revise').onclick = () => { location.hash = `#/revision/${r.attemptId}`; };
}

async function revisionPage(attemptId) {
  $app.innerHTML = `<div class="card center"><p>${h(t('preparing'))}</p></div>`;
  try {
    const r = await api(`/api/attempts/${attemptId}/revision`, { method: 'POST' });
    $app.innerHTML = `<div class="card lesson" ${dirOf(r.lang)}><h1>${h(t('revision'))}: ${h(r.title)}</h1>
      <div class="row" style="margin-bottom:14px">${speakButton(r.revision, r.lang)}</div>${paragraphs(r.revision)}</div>
      <div class="row"><a class="btn" href="${r.examId ? `#/exam/${r.examId}` : `#/quiz/${r.lessonId}`}">${h(t('retake'))}</a>
      <a class="btn" style="background:#ece7db;color:inherit" href="${r.examId ? '#/' : `#/lesson/${r.lessonId}`}">${h(t(r.examId ? 'home' : 'lessons'))}</a></div>`;
  } catch (err) {
    fail(err);
    $app.innerHTML = `<div class="card center"><p>${h(err.code === 'ai' ? err.message : t('error'))}</p><a class="btn" href="#/">${h(t('home'))}</a></div>`;
  }
}

// ---------- parent ----------
const tabs = (cur) => `<nav class="tabs">${[['', 'tabToday'], ['/material', 'tabMaterial'], ['/plan', 'tabPlan'], ['/report', 'tabReport'], ['/settings', 'tabSettings']]
  .map(([p, k]) => `<a class="${cur === p ? 'on' : ''}" href="#/parent${p}">${h(t(k))}</a>`).join('')}</nav>`;
const quiet = () => !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);

async function parentToday() {
  const load = async () => {
    const d = await api('/api/parent/summary');
    const s = d.screen, g = d.goal;
    const openNow = s.state === 'running';
    $app.innerHTML = `${tabs('')}
    ${d.ai.connected ? '' : `<div class="notice bad" style="margin-bottom:14px">${h(t('aiOff'))} <a href="#/parent/settings">${h(t('tabSettings'))}</a></div>`}
    ${d.network.error ? `<div class="notice bad" style="margin-bottom:14px">${h(t('routerErr'))}: ${h(d.network.error)}</div>` : ''}
    <div class="card"><h2>${h(d.kidName)}</h2><div class="stats">
      <div class="stat"><b>${d.balance}</b>${h(t('bank'))} (${h(t('points'))})</div>
      <div class="stat"><b>${d.today.earned}</b>${h(t('earnedToday'))}</div>
      <div class="stat"><b>${d.today.usedMinutes}</b>${h(t('usedToday'))}</div>
      <div class="stat"><b>${d.freeLeft}</b>${h(t('freeLeft'))}</div>
      <div class="stat"><b>${d.streak.count}</b>${h(t('streakDays'))}</div>
      ${g.target ? `<div class="stat"><b>${g.progress}/${g.target}</b>${h(t('weeklyGoal'))}: ${h(t(`goal_${g.type}`))}</div>` : ''}
    </div></div>
    <div class="card"><div class="row"><h2 class="grow" style="margin:0">${h(t('screens'))}
        <span class="tag ${openNow ? 'gold' : 'good'}">${h(t(openNow ? 'open' : 'blocked'))}${s.remaining ? ` · ${clock(s.remaining)}` : ''}</span></h2>
      <button id="lock" class="${s.reason === 'parent' ? 'gold' : 'danger'}">${h(t(s.reason === 'parent' ? 'unlock' : 'lockNow'))}</button></div>
      ${s.reason === 'parent' ? `<p class="muted" style="margin-top:8px">${h(t('lockedByYou'))}</p>` : ''}
      ${s.reason === 'schedule' ? `<p class="muted" style="margin-top:8px">${h(lockText(s))}</p>` : ''}</div>
    ${d.homework.length ? `<div class="card"><h2>${h(t('approvals'))}</h2>${d.homework.map((x) => `<div class="stack" style="margin-bottom:16px">
        <img class="photo" src="/uploads/${h(x.photo)}" alt="">
        <div class="row"><span class="grow">${h(x.note)} <span class="muted">${time(x.created_at)}</span></span>
        <button class="small" data-hw="${x.id}" data-d="approve">${h(t('approve'))}</button>
        <button class="small danger" data-hw="${x.id}" data-d="reject">${h(t('reject'))}</button></div></div>`).join('')}</div>` : ''}
    ${d.rewardRequests.length ? `<div class="card"><h2>${h(t('rewardRequests'))}</h2><ul class="list">${d.rewardRequests.map((x) => `<li>
        <span style="flex:1"><b>${h(x.name)}</b> <span class="muted">${x.cost} ${h(t('points'))}</span></span>
        <button class="small" data-rr="${x.id}" data-d="given">${h(t('give'))}</button>
        <button class="small ghost" data-rr="${x.id}" data-d="refund">${h(t('refund'))}</button></li>`).join('')}</ul></div>` : ''}
    ${d.exams.length ? `<div class="card"><h2>${h(t('exams'))}</h2><ul class="list">${d.exams.map((e) => `<li><span style="flex:1"><b>${h(e.name)}</b>
        <span class="muted">${h(examWhen(e))} · ${e.lessonsPassed}/${e.lessonsTotal} ${h(t('lessonsPassed'))}</span></span>
        <span class="tag ${e.readiness >= 70 ? 'good' : 'gold'}">${e.readiness}% ${h(t('readiness'))}</span></li>`).join('')}</ul></div>` : ''}
    <div class="card"><h2>${h(t('studiedToday'))}</h2>
      ${d.today.attempts.length ? `<ul class="list">${d.today.attempts.map((a) => `<li><span style="flex:1"><b>${h(a.title)}</b> <span class="muted">${h(a.subject)}${a.exam_id ? ` · ${h(t('practice'))}` : ''} · ${time(a.created_at)}</span></span>
        <span class="tag ${a.passed ? 'good' : 'bad'}">${a.percent}%</span></li>`).join('')}</ul>` : `<p class="muted">${h(t('nothingToday'))}</p>`}</div>
    <div class="card"><h2>${h(t('weakSpots'))}</h2>
      ${d.weak.length ? `<ul class="list">${d.weak.map((w) => `<li><span style="flex:1"><b>${h(w.title)}</b> <span class="muted">${h(w.subject)}</span></span>
        <span class="tag bad">${w.tries} ${h(t('tries'))} · ${h(t('best'))} ${w.best}%</span></li>`).join('')}</ul>` : `<p class="muted">${h(t('weakNone'))}</p>`}</div>
    <div class="card"><h2>${h(t('bonus'))}</h2><form id="bonus" class="row">
      <input class="grow" id="bp" type="number" min="1" value="15" aria-label="${h(t('bonusPoints'))}">
      <button class="gold">${h(t('bonusBtn'))}</button></form></div>`;
    $('#lock').onclick = async () => { await api('/api/parent/lock', { method: 'POST', body: { locked: s.reason !== 'parent' } }); load(); };
    on('[data-hw]', 'click', async (e) => {
      await api(`/api/parent/homework/${e.target.dataset.hw}`, { method: 'POST', body: { decision: e.target.dataset.d } });
      load();
    });
    on('[data-rr]', 'click', async (e) => {
      await api(`/api/parent/reward-requests/${e.target.dataset.rr}`, { method: 'POST', body: { decision: e.target.dataset.d } });
      load();
    });
    $('#bonus').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/api/parent/bonus', { method: 'POST', body: { points: val('bp') } }); toast(t('bonusGiven')); load(); } catch (err) { fail(err); }
    };
  };
  await load();
  every(20000, () => { if (quiet()) load(); });
}

async function parentMaterial() {
  const load = async () => {
    const d = await api('/api/parent/summary');
    $app.innerHTML = `${tabs('/material')}
    ${d.ai.mock ? `<div class="notice" style="margin-bottom:14px">${h(t('aiMock'))}</div>` : d.ai.connected ? '' : `<div class="notice bad" style="margin-bottom:14px">${h(t('aiOff'))} <a href="#/parent/settings">${h(t('tabSettings'))}</a></div>`}
    <div class="card"><h2>${h(t('uploadPdf'))}</h2>
      ${d.subjects.length ? `<form id="up" class="stack">
        <div><label>${h(t('subject'))}</label><select id="subject">${d.subjects.map((s) => `<option value="${s.id}">${h(s.name)}</option>`).join('')}</select></div>
        <div><label>${h(t('docKind'))}</label><select id="kind"><option value="material">${h(t('kindMaterial'))}</option><option value="past">${h(t('kindPast'))}</option></select></div>
        <input id="pdf" type="file" accept="application/pdf" required>
        <p class="muted">${h(t('uploadHint'))}</p>
        <p class="muted">${h(t('pastHint'))}</p>
        <button>${h(t('upload'))}</button></form>` : `<p class="muted">${h(t('needSubject'))}</p>`}</div>
    <div class="card"><h2>${h(t('docs'))}</h2>
      ${d.documents.length ? `<ul class="list">${d.documents.map((x) => `<li><span style="flex:1"><b>${h(x.filename)}</b>
          <span class="muted">${h(x.subject)} · ${x.kind === 'past' ? h(t('pastTag')) : `${x.lessons} ${h(t('lessonsCount'))}`}</span>
          ${x.note ? `<br><span class="muted">${h(x.note === 'no_text' ? t('noText') : x.note === 'truncated' ? t('truncated') : x.note)}</span>` : ''}</span>
        <span class="tag ${x.status === 'ready' ? 'good' : x.status === 'error' ? 'bad' : 'gold'}">${h(t(`st_${x.status}`))}</span>
        ${x.kind !== 'past' && x.status === 'ready' && x.has_past && x.lessons ? `<button class="small ghost" data-restyle="${x.id}">${h(t('restyle'))}</button>` : ''}
        ${x.status === 'error' && x.note !== 'no_text' ? `<button class="small" data-retry="${x.id}">${h(t('retry'))}</button>` : ''}
        <button class="small danger" data-del="${x.id}">${h(t('delete'))}</button></li>`).join('')}</ul>` : `<p class="muted">${h(t('none'))}</p>`}</div>`;
    if ($('#up')) $('#up').onsubmit = async (e) => {
      e.preventDefault();
      const form = new FormData();
      form.append('subject_id', val('subject'));
      form.append('kind', val('kind'));
      form.append('file', $('#pdf').files[0]);
      try { await api('/api/parent/documents', { method: 'POST', form }); toast(t('uploaded')); load(); } catch (err) { fail(err); }
    };
    on('[data-restyle]', 'click', async (e) => { await api(`/api/parent/documents/${e.target.dataset.restyle}/restyle`, { method: 'POST' }); toast(t('restyling')); load(); });
    on('[data-retry]', 'click', async (e) => { await api(`/api/parent/documents/${e.target.dataset.retry}/retry`, { method: 'POST' }); load(); });
    on('[data-del]', 'click', async (e) => {
      if (!confirm(t('confirmDelete'))) return;
      await api(`/api/parent/documents/${e.target.dataset.del}`, { method: 'DELETE' });
      load();
    });
  };
  await load();
  every(5000, () => { if (!$('#pdf')?.files.length && quiet()) load(); });
}

// Goals, exams and rewards: everything Mom tunes about what he works towards.
async function parentPlan() {
  const [p, s] = await Promise.all([api('/api/parent/plan'), api('/api/parent/settings')]);
  let editing = null; // the exam being edited, or null for a new one
  const num = (key, label) => `<div><label>${h(t(label))}</label><input id="${key}" type="number" min="0" value="${h(s[key])}"></div>`;
  const rewardRow = (r = {}) => `<div class="row reward">
    <input class="grow" data-f="name" placeholder="${h(t('rewardName'))}" value="${h(r.name)}">
    <input data-f="cost" type="number" min="1" style="width:110px" placeholder="${h(t('cost'))}" value="${h(r.cost)}">
    <button type="button" class="ghost small rm">${h(t('remove'))}</button></div>`;
  const lessonsOf = (subjectId) => p.subjects.find((x) => x.id === Number(subjectId))?.lessons || [];

  function examForm() {
    const e = editing || { name: '', subject_id: p.subjects[0]?.id, date: '', questions: 8, bonus: 15, lesson_ids: [] };
    return `<form id="exam" class="stack">
      <div class="fields">
        <div><label>${h(t('examName'))}</label><input id="e_name" value="${h(e.name)}" required></div>
        <div><label>${h(t('subject'))}</label><select id="e_subject">${p.subjects.map((x) => `<option value="${x.id}" ${x.id === e.subject_id ? 'selected' : ''}>${h(x.name)}</option>`).join('')}</select></div>
        <div><label>${h(t('examDate'))}</label><input id="e_date" type="date" min="${p.today}" value="${h(e.date)}" required></div>
        <div><label>${h(t('examQuestions'))}</label><input id="e_questions" type="number" min="3" max="30" value="${e.questions}"></div>
        <div><label>${h(t('examBonus'))}</label><input id="e_bonus" type="number" min="0" value="${e.bonus}"></div>
      </div>
      <div><label>${h(t('examLessons'))}</label><div id="e_lessons"></div></div>
      <div class="row"><button>${h(t(editing ? 'saveExam' : 'addExam'))}</button>
        ${editing ? `<button type="button" class="ghost" id="e_cancel">${h(t('cancel'))}</button>` : ''}</div></form>`;
  }
  function drawLessons() {
    const picked = editing?.lesson_ids || [];
    $('#e_lessons').innerHTML = lessonsOf(val('e_subject')).map((l) => `<label class="check"><input type="checkbox" value="${l.id}" ${picked.includes(l.id) ? 'checked' : ''}> ${h(l.title)}</label>`).join('')
      || `<span class="muted">${h(t('none'))}</span>`;
  }

  function draw() {
    $app.innerHTML = `${tabs('/plan')}
    <form id="goals" class="card"><h2>${h(t('weeklyGoal'))} · ${h(t('streak'))}</h2><div class="fields">
      <div><label>${h(t('goalType'))}</label><select id="weekly_goal_type">${['quizzes', 'days', 'points'].map((k) => `<option value="${k}" ${s.weekly_goal_type === k ? 'selected' : ''}>${h(t(`goal_${k}`))}</option>`).join('')}</select></div>
      ${num('weekly_goal_target', 'goalTarget')}${num('weekly_goal_bonus', 'goalBonus')}
      <div><label>${h(t('weekStart'))}</label><select id="week_start">${dayNames().map((n, d) => `<option value="${d}" ${s.week_start === d ? 'selected' : ''}>${h(n)}</option>`).join('')}</select></div>
      ${num('streak_every', 'streakEvery')}${num('streak_bonus', 'streakBonus')}
    </div><p></p><button>${h(t('save'))}</button></form>
    <div class="card"><h2>${h(t('exams'))}</h2>
      ${p.exams.length ? `<ul class="list">${p.exams.map((e) => `<li><span style="flex:1"><b>${h(e.name)}</b>
          <span class="muted">${h(e.date)} · ${h(e.daysLeft < 0 ? t('examPast') : examWhen(e))}<br>${e.lessonsPassed}/${e.lessonsTotal} ${h(t('lessonsPassed'))} · ${e.practiceDays} ${h(t('practiceDays'))}</span></span>
        <span class="tag ${e.readiness >= 70 ? 'good' : 'gold'}">${e.readiness}% ${h(t('readiness'))}</span>
        <button class="small ghost" data-edit="${e.id}">${h(t('edit'))}</button>
        <button class="small danger" data-delexam="${e.id}">${h(t('delete'))}</button></li>`).join('')}</ul>` : `<p class="muted">${h(t('noExams'))}</p>`}
      <hr>${p.subjects.length ? examForm() : `<p class="muted">${h(t('needSubject'))}</p>`}</div>
    <form id="rewardsForm" class="card"><h2>${h(t('rewards'))}</h2><p class="muted">${h(t('rewardsHint'))}</p>
      <div id="rewardList" class="stack">${s.rewards.map(rewardRow).join('')}</div><p></p>
      <div class="row"><button type="button" class="ghost small" id="addReward">${h(t('addReward'))}</button><button>${h(t('save'))}</button></div></form>`;

    bindRows('#rewardList', '#addReward', rewardRow);
    const save = async (body) => {
      try { await api('/api/parent/settings', { method: 'POST', body }); toast(t('saved')); Object.assign(s, await api('/api/parent/settings')); Object.assign(p, await api('/api/parent/plan')); draw(); }
      catch (err) { fail(err); }
    };
    $('#goals').onsubmit = (e) => {
      e.preventDefault();
      save(Object.fromEntries(['weekly_goal_type', 'weekly_goal_target', 'weekly_goal_bonus', 'week_start', 'streak_every', 'streak_bonus'].map((k) => [k, val(k)])));
    };
    $('#rewardsForm').onsubmit = (e) => { e.preventDefault(); save({ rewards: readRows('.reward') }); };
    if ($('#exam')) {
      drawLessons();
      $('#e_subject').onchange = () => { if (editing) editing.lesson_ids = []; drawLessons(); };
      if ($('#e_cancel')) $('#e_cancel').onclick = () => { editing = null; draw(); };
      $('#exam').onsubmit = async (e) => {
        e.preventDefault();
        try {
          await api('/api/parent/exams', { method: 'POST', body: {
            id: editing?.id, name: val('e_name'), subject_id: val('e_subject'), date: val('e_date'), questions: val('e_questions'), bonus: val('e_bonus'),
            lesson_ids: [...$app.querySelectorAll('#e_lessons input:checked')].map((i) => Number(i.value)),
          } });
          editing = null; toast(t('saved')); Object.assign(p, await api('/api/parent/plan')); draw();
        } catch (err) { fail(err); }
      };
    }
    on('[data-edit]', 'click', (e) => { editing = { ...p.exams.find((x) => x.id === Number(e.target.dataset.edit)) }; draw(); $('#exam').scrollIntoView(); });
    on('[data-delexam]', 'click', async (e) => {
      if (!confirm(t('confirmDelete'))) return;
      await api(`/api/parent/exams/${e.target.dataset.delexam}`, { method: 'DELETE' });
      Object.assign(p, await api('/api/parent/plan')); draw();
    });
  }
  draw();
}

async function parentReport() {
  let weeks = 8;
  const load = async () => {
    const r = await api(`/api/parent/report?weeks=${weeks}`);
    const label = (w) => new Date(`${w.week}T12:00:00`).toLocaleDateString(lang === 'ar' ? 'ar' : 'en', { month: 'short', day: 'numeric' });
    const labels = r.weeks.map(label);
    const passMark = (await api('/api/parent/settings')).pass_score;
    $app.innerHTML = `${tabs('/report')}
    <div class="row" style="margin-bottom:12px"><h1 class="grow" style="margin:0">${h(t('reportTitle'))}</h1>
      <label style="margin:0">${h(t('weeksShown'))}</label><select id="weeks" style="width:auto">${[4, 8, 12, 26].map((n) => `<option ${n === weeks ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    <div class="viz-root">
      <div class="card"><h2>${h(t('chartScore'))}</h2>${lineChart(labels, r.weeks.map((w) => w.avgScore), { max: 100, unit: '%', ref: passMark, refLabel: t('passMark'), empty: t('noData') })}</div>
      <div class="card"><h2>${h(t('chartPoints'))}</h2>${barChart(labels, r.weeks.map((w) => w.points), { unit: ` ${t('points')}`, empty: t('noData') })}</div>
      <div class="card"><h2>${h(t('chartScreen'))}</h2>${barChart(labels, r.weeks.map((w) => w.screenMinutes), { unit: ` ${t('min')}`, empty: t('noData') })}</div>
      <div class="card"><h2>${h(t('byLevel'))}</h2>${levelBars(r.levels.map((l) => ({ name: t(`level${l.level}`), value: l.correct, note: `${Math.round(l.asked)} ${t('questionsAsked')}` })), t('noData'))}</div>
    </div>
    <div class="card"><h2>${h(t('bySubject'))}</h2><table class="table"><thead><tr><th>${h(t('subject'))}</th><th>${h(t('lessonsPassed'))}</th><th>${h(t('avgScore'))}</th></tr></thead><tbody>
      ${r.subjects.map((x) => `<tr><td>${h(x.name)}</td><td>${x.passed} / ${x.lessons}</td><td>${x.avgBest === null ? '–' : `${x.avgBest}%`}</td></tr>`).join('')}</tbody></table></div>
    <details class="card"><summary><b>${h(t('asTable'))}</b></summary><div style="overflow-x:auto"><table class="table"><thead><tr>
      <th>${h(t('week'))}</th><th>${h(t('quizzesTaken'))}</th><th>${h(t('passedCount'))}</th><th>${h(t('avgScore'))}</th><th>${h(t('studyDays'))}</th><th>${h(t('points'))}</th><th>${h(t('usedToday').replace(/ .*/, ''))} (${h(t('min'))})</th></tr></thead><tbody>
      ${r.weeks.map((w, i) => `<tr><td>${h(labels[i])}</td><td>${w.quizzes}</td><td>${w.passed}</td><td>${w.avgScore === null ? '–' : `${w.avgScore}%`}</td><td>${w.studyDays}</td><td>${w.points}</td><td>${w.screenMinutes}</td></tr>`).join('')}</tbody></table></div></details>`;
    wireTips($app);
    $('#weeks').onchange = (e) => { weeks = Number(e.target.value); load(); };
  };
  await load();
}

async function parentSettings(query) {
  if (query.get('error')) toast(query.get('error'));
  if (query.get('connected')) toast(t('connectedOk'));
  const [s, ai] = await Promise.all([api('/api/parent/settings'), api('/api/parent/chatgpt')]);
  const num = (key, label) => `<div><label>${h(t(label))}</label><input id="${key}" type="number" min="0" value="${h(s[key])}"></div>`;
  const local = location.host === ai.redirectHost;
  const names = dayNames();
  const scheduleRow = (x = { name: '', start: '21:00', end: '07:00', days: [0, 1, 2, 3, 4, 5, 6] }) => `<div class="schedule stack">
    <div class="row"><input class="grow" data-f="name" placeholder="${h(t('scheduleName'))}" value="${h(x.name)}">
      <button type="button" class="ghost small rm">${h(t('remove'))}</button></div>
    <div class="row"><label style="margin:0">${h(t('from'))}</label><input data-f="start" type="time" value="${h(x.start)}" style="width:auto">
      <label style="margin:0">${h(t('to'))}</label><input data-f="end" type="time" value="${h(x.end)}" style="width:auto"></div>
    <div class="row">${names.map((n, d) => `<label class="check"><input type="checkbox" data-day="${d}" ${x.days.includes(d) ? 'checked' : ''}> ${h(n)}</label>`).join('')}</div></div>`;

  $app.innerHTML = `${tabs('/settings')}
  <div class="card"><h2>${h(t('aiTitle'))}</h2>
    ${ai.connected ? `<p>${h(t('aiOn'))} <b dir="ltr">${h(ai.email || 'ChatGPT')}</b></p>
      ${ai.planUsage ? '' : `<div class="notice bad">${h(t('noPlanUsage'))}</div><p></p>`}
      <div class="row">${ai.models.length ? `<div class="grow"><label>${h(t('model'))}</label><select id="model">${ai.models.map((m) => `<option value="${h(m.id)}" ${m.id === ai.model ? 'selected' : ''}>${h(m.name)}</option>`).join('')}</select></div>` : ''}
      <button id="disconnect" class="ghost">${h(t('disconnect'))}</button></div>`
    : `<p class="muted">${h(t('aiOff'))}</p>
      ${local ? `<button id="connect">${h(t('connect'))}</button>` : `<div class="notice">${h(t('notLocal'))} <b dir="ltr">http://${h(ai.redirectHost)}</b></div>`}`}
  </div>
  <form id="f">
    <div class="card"><h2>${h(t('child'))}</h2><div class="fields">
      <div><label>${h(t('kidName'))}</label><input id="kid_name" value="${h(s.kid_name)}"></div>
      <div><label>${h(t('grade'))}</label><input id="grade" value="${h(s.grade)}"></div>
    </div></div>
    <div class="card"><h2>${h(t('rules'))}</h2><div class="fields">
      ${num('daily_free_minutes', 'dailyFree')}${num('minutes_per_point', 'minutesPerPoint')}${num('max_points', 'maxPoints')}${num('points_expire_days', 'expireDays')}
      ${num('points_pass', 'pointsPass')}${num('points_effort', 'pointsEffort')}${num('points_homework', 'pointsHomework')}
    </div></div>
    <div class="card"><h2>${h(t('quizSettings'))}</h2><p class="muted">${h(t('quizHint'))}</p><div class="fields">
      ${num('quiz_easy', 'quizEasy')}${num('quiz_medium', 'quizMedium')}${num('quiz_hard', 'quizHard')}${num('pass_score', 'passScore')}
    </div><p></p><label class="check"><input type="checkbox" id="open_questions" ${s.open_questions ? 'checked' : ''}> ${h(t('openQuestions'))}</label></div>
    <div class="card"><h2>${h(t('schedules'))}</h2><p class="muted">${h(t('schedulesHint'))}</p>
      <div id="scheduleList" class="stack">${s.schedules.map(scheduleRow).join('')}</div>
      <p></p><button type="button" class="ghost small" id="addSchedule">${h(t('addSchedule'))}</button></div>
    <div class="card"><h2>${h(t('subjects'))}</h2>
      <ul class="list">${s.subjects.map((x) => `<li><span style="flex:1">${h(x.name)}</span><button type="button" class="small danger" data-sub="${x.id}">${h(t('delete'))}</button></li>`).join('')}</ul>
      <label style="margin-top:10px">${h(t('addSubject'))}</label><input id="subjects"><p class="muted">${h(t('subjectsHint'))}</p></div>
    <div class="card"><h2>${h(t('devices'))}</h2>
      <div class="notice ${s.network.error ? 'bad' : ''}" style="margin-bottom:12px">${h(t('router'))}: <b>${h(s.network.adapter)}</b>.
        ${s.network.error ? `${h(t('routerErr'))}: ${h(s.network.error)}` : s.network.adapter === 'simulated' ? h(t('routerSim')) : ''}</div>
      <div id="devices" class="stack">${s.devices.map(deviceRow).join('')}</div>
      <p></p><div class="row"><button type="button" id="scan">${h(t('findDevices'))}</button>
        <button type="button" class="ghost small" id="addDevice">${h(t('addDevice'))}</button></div>
      <p class="muted" style="margin-top:8px">${h(t('findHint'))}</p>
      <div id="found"></div></div>
    <div class="card"><h2>${h(t('pinsChange'))}</h2><div class="fields">
      <div><label>${h(t('newParentPin'))}</label><input id="parent_pin" type="password" inputmode="numeric" autocomplete="new-password"></div>
      <div><label>${h(t('newKidPin'))}</label><input id="kid_pin" type="password" inputmode="numeric" autocomplete="new-password"></div>
    </div></div>
    <button>${h(t('save'))}</button>
  </form>`;

  const wireDevices = bindRows('#devices', '#addDevice', deviceRow);
  bindRows('#scheduleList', '#addSchedule', scheduleRow);
  const again = () => parentSettings(new URLSearchParams());

  // Find devices on the home network instead of typing MAC addresses.
  $('#scan').onclick = async () => {
    const btn = $('#scan');
    btn.disabled = true; btn.textContent = t('scanning');
    try {
      const { devices } = await api('/api/parent/network/scan');
      const have = () => readDevices().map((d) => d.mac.toLowerCase());
      $('#found').innerHTML = devices.length ? `<ul class="list">${devices.map((d, i) => `<li><span style="flex:1">
          <b>${h(d.name || d.vendor || d.ip)}</b> ${d.isNew ? `<span class="tag gold">${h(t('isNew'))}</span>` : ''} ${d.me ? `<span class="tag good">${h(t('thisDevice'))}</span>` : ''}
          <br><span class="muted" dir="ltr">${h([d.name && d.vendor, d.ip, d.mac].filter(Boolean).join(' · '))}</span>
          ${d.random ? `<br><span class="muted">${h(t('privateMac'))}</span>` : ''}</span>
        <button type="button" class="small" data-found="${i}" ${have().includes(d.mac) ? 'disabled' : ''}>${h(t(have().includes(d.mac) ? 'added' : 'add'))}</button></li>`).join('')}</ul>`
        : `<p class="muted">${h(t('noDevices'))}</p>`;
      on('[data-found]', 'click', (e) => {
        const d = devices[e.target.dataset.found];
        $('#devices').insertAdjacentHTML('beforeend', deviceRow({ name: d.name || d.vendor.split(/[ ,]/)[0] || d.ip, mac: d.mac }));
        wireDevices();
        e.target.disabled = true; e.target.textContent = t('added');
      });
    } catch (err) { fail(err); }
    btn.disabled = false; btn.textContent = t('findDevices');
  };

  if ($('#connect')) $('#connect').onclick = async () => {
    try { location.href = (await api('/api/parent/chatgpt/connect', { method: 'POST' })).url; } catch (err) { fail(err); }
  };
  if ($('#disconnect')) $('#disconnect').onclick = async () => { await api('/api/parent/chatgpt/disconnect', { method: 'POST' }); again(); };
  if ($('#model')) $('#model').onchange = async (e) => { await api('/api/parent/chatgpt/model', { method: 'POST', body: { model: e.target.value } }); toast(t('saved')); };
  on('[data-sub]', 'click', async (e) => {
    if (!confirm(t('confirmDelete'))) return;
    await api(`/api/parent/subjects/${e.target.dataset.sub}`, { method: 'DELETE' });
    again();
  });
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const body = {
      devices: readDevices(), subjects: val('subjects').split(/[,،]/), parent_pin: val('parent_pin'), kid_pin: val('kid_pin'),
      open_questions: $('#open_questions').checked,
      schedules: [...$app.querySelectorAll('.schedule')].map((el) => ({
        name: el.querySelector('[data-f=name]').value, start: el.querySelector('[data-f=start]').value, end: el.querySelector('[data-f=end]').value,
        days: [...el.querySelectorAll('[data-day]:checked')].map((c) => Number(c.dataset.day)),
      })),
    };
    for (const k of ['kid_name', 'grade', 'daily_free_minutes', 'minutes_per_point', 'max_points', 'points_expire_days', 'pass_score',
      'points_pass', 'points_effort', 'points_homework', 'quiz_easy', 'quiz_medium', 'quiz_hard']) body[k] = val(k);
    try { await api('/api/parent/settings', { method: 'POST', body }); toast(t('saved')); again(); }
    catch (err) { toast(err.code === 'bad_input' ? t('pinsBad') : t('error')); }
  };
}

boot().catch(() => { $app.innerHTML = `<div class="card">${h(t('error'))}</div>`; });
