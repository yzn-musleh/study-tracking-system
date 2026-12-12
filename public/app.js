import { t, lang, setLang, hasLang } from './i18n.js';

const $app = document.getElementById('app');
const $top = document.getElementById('top');
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel) => $app.querySelector(sel);
const on = (sel, ev, fn) => $app.querySelectorAll(sel).forEach((el) => el.addEventListener(ev, fn));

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
    if (parts[1] === 'settings') return parentSettings(new URLSearchParams(query));
    return parentToday();
  }
  if (parts[0] === 'lesson') return lessonPage(parts[1]);
  if (parts[0] === 'quiz') return quizPage(parts[1]);
  if (parts[0] === 'revision') return revisionPage(parts[1]);
  return kidHome();
}
window.addEventListener('hashchange', route);

// ---------- setup & login ----------
const deviceRow = (d = {}) => `<div class="row device">
  <input class="grow" data-f="name" placeholder="${h(t('deviceName'))}" value="${h(d.name)}">
  <input class="grow" data-f="mac" placeholder="AA:BB:CC:DD:EE:FF" value="${h(d.mac)}" dir="ltr">
  <button type="button" class="ghost small rm">${h(t('remove'))}</button></div>`;

function bindDevices() {
  const wire = () => on('.device .rm', 'click', (e) => e.target.closest('.device').remove());
  wire();
  $('#addDevice').onclick = () => { $('#devices').insertAdjacentHTML('beforeend', deviceRow()); wire(); };
}
const readDevices = () => [...$app.querySelectorAll('.device')].map((el) => ({
  name: el.querySelector('[data-f=name]').value, mac: el.querySelector('[data-f=mac]').value,
}));
const val = (id) => $(`#${id}`).value.trim();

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
    <div class="card"><h2>${h(t('devices'))}</h2><p class="muted">${h(t('devicesHint'))}</p>
      <div id="devices" class="stack">${deviceRow({ name: 'TV' })}${deviceRow({ name: 'PlayStation' })}${deviceRow({ name: 'Phone' })}${deviceRow({ name: 'Laptop' })}</div>
      <p></p><button type="button" class="ghost small" id="addDevice">${h(t('addDevice'))}</button></div>
    <div class="card"><h2>${h(t('rules'))}</h2><div class="fields">
      <div><label>${h(t('dailyFree'))}</label><input id="daily_free_minutes" type="number" value="30" min="0"></div>
      <div><label>${h(t('minutesPerPoint'))}</label><input id="minutes_per_point" type="number" value="1" min="1"></div>
      <div><label>${h(t('maxPoints'))}</label><input id="max_points" type="number" value="180" min="10"></div>
    </div></div>
    <button>${h(t('start'))}</button>
  </form>`;
  bindDevices();
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/setup', { method: 'POST', body: {
        kid_name: val('kid_name'), grade: val('grade'), lang: val('lang'), parent_pin: val('parent_pin'), kid_pin: val('kid_pin'),
        subjects: val('subjects').split(/[,،]/), devices: readDevices(),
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
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const statusTag = (s) => `<span class="tag ${s === 'passed' ? 'good' : s === 'retry' ? 'bad' : 'gold'}">${h(t(s === 'passed' ? 'statusPassed' : s === 'retry' ? 'statusRetry' : 'statusNew'))}</span>`;

async function kidHome() {
  let d;
  const load = async () => { d = await api('/api/kid/home'); draw(); };
  const act = async (path, body) => {
    try { await api(path, { method: 'POST', body }); }
    catch (err) { toast(t(err.code === 'not_enough' ? 'notEnough' : err.code === 'locked' ? 'locked' : 'error')); }
    load();
  };
  function draw() {
    const s = d.screen;
    const amounts = [15, 30, 60];
    $app.innerHTML = `<h1>${h(t('hi'))} ${h(d.kidName)}</h1>
    <div class="card bank">
      ${s.state === 'idle'
        ? `<div class="points">${d.balance}</div><div>${h(t('points'))} ${h(t('inBank'))}</div>`
        : `<div class="clock" id="clock">${clock(s.remaining)}</div><div>${h(t(s.state === 'paused' ? 'paused' : 'timeLeft'))} · ${d.balance} ${h(t('points'))}</div>`}
      <div class="muted">${d.freeLeft} ${h(t('freeToday'))}</div>
      ${s.locked ? `<p></p><div class="notice">${h(t('locked'))}</div>` : `<div class="row">
        ${s.state === 'running' ? `<button id="pause">${h(t('pause'))}</button>` : ''}
        ${s.state === 'paused' ? `<button id="resume" class="gold">${h(t('resume'))}</button>` : ''}
        ${amounts.map((m) => `<button data-min="${m}">${s.state === 'idle' ? h(t('redeem')) : '+'} ${m} ${h(t('min'))}</button>`).join('')}
      </div>`}
    </div>
    <div class="card"><h2>${h(t('lessons'))}</h2>
      ${d.subjects.length ? d.subjects.map((sub) => `<p class="muted"><b>${h(sub.name)}</b></p><ul class="list">
        ${sub.lessons.map((l) => `<li><a href="#/lesson/${l.id}">${h(l.title)}</a>${statusTag(l.status)}</li>`).join('')}</ul>`).join('')
        : `<p class="muted">${h(t('noLessons'))}</p>`}
    </div>
    <div class="card"><h2>${h(t('homework'))}</h2><p class="muted">${h(t('homeworkHint'))}</p>
      <form id="hw" class="stack">
        <input id="note" placeholder="${h(t('note'))}" maxlength="200">
        <input id="photo" type="file" accept="image/*" capture="environment" required>
        <button>${h(t('sendPhoto'))}</button>
      </form>
      ${d.homework.length ? `<ul class="list" style="margin-top:12px">${d.homework.map((x) => `<li><span class="grow" style="flex:1">${h(x.note || t('homework'))}</span>
        <span class="tag ${x.status === 'approved' ? 'good' : x.status === 'rejected' ? 'bad' : ''}">${h(t(x.status))}${x.points ? ` +${x.points}` : ''}</span></li>`).join('')}</ul>` : ''}
    </div>`;
    on('[data-min]', 'click', (e) => act('/api/screen/redeem', { minutes: Number(e.target.dataset.min) }));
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
  every(15000, () => { if (document.activeElement?.tagName !== 'INPUT') load(); });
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
const paragraphs = (text) => text.split(/\n+/).filter((p) => p.trim()).map((p) => `<p>${h(p)}</p>`).join('');
const dirOf = (l) => `dir="${l === 'ar' ? 'rtl' : 'ltr'}" lang="${l}"`;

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

const shuffle = (arr) => arr.map((v) => [Math.random(), v]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);

async function quizPage(id) {
  const l = await api(`/api/lessons/${id}`);
  const questions = shuffle(l.questions);
  $app.innerHTML = `<p><a href="#/lesson/${l.id}">← ${h(t('back'))}</a></p>
  <form id="quiz" class="card" ${dirOf(l.lang)}><h1>${h(t('quiz'))}: ${h(l.title)}</h1>
    ${questions.map((q, n) => `<div class="question"><div class="q">${n + 1}. ${h(q.q)}</div>
      ${shuffle(q.options.map((o, i) => [o, i])).map(([o, i]) => `<label class="option"><input type="radio" name="q${q.id}" value="${i}"> ${h(o)}</label>`).join('')}</div>`).join('')}
    <button>${h(t('submit'))}</button></form>`;
  $('#quiz').onsubmit = async (e) => {
    e.preventDefault();
    const answers = {};
    for (const q of questions) {
      const picked = $(`input[name=q${q.id}]:checked`);
      if (!picked) return toast(t('answerAll'));
      answers[q.id] = Number(picked.value);
    }
    try { resultPage(l, await api(`/api/lessons/${id}/attempt`, { method: 'POST', body: { answers } })); } catch (err) { fail(err); }
  };
}

function resultPage(l, r) {
  window.scrollTo(0, 0);
  $app.innerHTML = `<div class="card center">
    <h1>${h(t(r.passed ? 'passedTitle' : 'failedTitle'))}</h1>
    <div class="big">${r.score} / ${r.total}</div>
    ${r.points ? `<p><span class="tag gold">${h(t('earned'))} +${r.points} ${h(t('points'))}</span></p>` : ''}
    <div class="row" style="justify-content:center;margin-top:12px">
      ${r.passed ? `<a class="btn" href="#/">${h(t('home'))}</a>` : `<button id="revise">${h(t('revise'))}</button>`}
    </div></div>
  <div class="card review" ${dirOf(l.lang)}>${r.review.map((x) => `<div class="question">
      <div class="q ${x.right ? 'right' : 'wrong'}">${x.right ? '✓' : '✗'} ${h(x.q)}</div>
      <div class="muted">${h(t('yourAnswer'))}: ${h(x.given)}</div>
      ${x.correct && !x.right ? `<div class="muted">${h(t('correctAnswer'))}: ${h(x.correct)}</div>` : ''}
      ${x.explanation ? `<div class="muted">${h(x.explanation)}</div>` : ''}</div>`).join('')}</div>`;
  if ($('#revise')) $('#revise').onclick = () => { location.hash = `#/revision/${r.attemptId}`; };
}

async function revisionPage(attemptId) {
  $app.innerHTML = `<div class="card center"><p>${h(t('preparing'))}</p></div>`;
  try {
    const r = await api(`/api/attempts/${attemptId}/revision`, { method: 'POST' });
    $app.innerHTML = `<div class="card lesson" ${dirOf(r.lang)}><h1>${h(t('revision'))}: ${h(r.title)}</h1>
      <div class="row" style="margin-bottom:14px">${speakButton(r.revision, r.lang)}</div>${paragraphs(r.revision)}</div>
      <div class="row"><a class="btn" href="#/quiz/${r.lessonId}">${h(t('retake'))}</a><a class="btn" style="background:#ece7db;color:inherit" href="#/lesson/${r.lessonId}">${h(t('lessons'))}</a></div>`;
  } catch (err) {
    fail(err);
    $app.innerHTML = `<div class="card center"><p>${h(err.code === 'ai' ? err.message : t('error'))}</p><a class="btn" href="#/">${h(t('home'))}</a></div>`;
  }
}

// ---------- parent ----------
const tabs = (cur) => `<nav class="tabs">${[['', 'tabToday'], ['/material', 'tabMaterial'], ['/settings', 'tabSettings']]
  .map(([p, k]) => `<a class="${cur === p ? 'on' : ''}" href="#/parent${p}">${h(t(k))}</a>`).join('')}</nav>`;
const time = (ms) => new Date(ms).toLocaleTimeString(lang === 'ar' ? 'ar' : 'en', { hour: 'numeric', minute: '2-digit' });

async function parentToday() {
  const load = async () => {
    const d = await api('/api/parent/summary');
    const s = d.screen;
    const openNow = s.state === 'running' && !s.locked;
    $app.innerHTML = `${tabs('')}
    ${d.ai.connected ? '' : `<div class="notice bad" style="margin-bottom:14px">${h(t('aiOff'))} <a href="#/parent/settings">${h(t('tabSettings'))}</a></div>`}
    ${d.network.error ? `<div class="notice bad" style="margin-bottom:14px">${h(t('routerErr'))}: ${h(d.network.error)}</div>` : ''}
    <div class="card"><h2>${h(d.kidName)}</h2><div class="stats">
      <div class="stat"><b>${d.balance}</b>${h(t('bank'))} (${h(t('points'))})</div>
      <div class="stat"><b>${d.today.earned}</b>${h(t('earnedToday'))}</div>
      <div class="stat"><b>${d.today.usedMinutes}</b>${h(t('usedToday'))}</div>
      <div class="stat"><b>${d.freeLeft}</b>${h(t('freeLeft'))}</div>
    </div></div>
    <div class="card"><div class="row"><h2 class="grow" style="margin:0">${h(t('screens'))}
        <span class="tag ${openNow ? 'gold' : 'good'}">${h(t(openNow ? 'open' : 'blocked'))}${s.remaining ? ` · ${clock(s.remaining)}` : ''}</span></h2>
      <button id="lock" class="${s.locked ? 'gold' : 'danger'}">${h(t(s.locked ? 'unlock' : 'lockNow'))}</button></div>
      ${s.locked ? `<p class="muted" style="margin-top:8px">${h(t('lockedByYou'))}</p>` : ''}</div>
    ${d.homework.length ? `<div class="card"><h2>${h(t('approvals'))}</h2>${d.homework.map((x) => `<div class="stack" style="margin-bottom:16px">
        <img class="photo" src="/uploads/${h(x.photo)}" alt="">
        <div class="row"><span class="grow">${h(x.note)} <span class="muted">${time(x.created_at)}</span></span>
        <button class="small" data-hw="${x.id}" data-d="approve">${h(t('approve'))}</button>
        <button class="small danger" data-hw="${x.id}" data-d="reject">${h(t('reject'))}</button></div></div>`).join('')}</div>` : ''}
    <div class="card"><h2>${h(t('studiedToday'))}</h2>
      ${d.today.attempts.length ? `<ul class="list">${d.today.attempts.map((a) => `<li><span style="flex:1"><b>${h(a.title)}</b> <span class="muted">${h(a.subject)} · ${time(a.created_at)}</span></span>
        <span class="tag ${a.passed ? 'good' : 'bad'}">${a.score}/${a.total}</span></li>`).join('')}</ul>` : `<p class="muted">${h(t('nothingToday'))}</p>`}</div>
    <div class="card"><h2>${h(t('weakSpots'))}</h2>
      ${d.weak.length ? `<ul class="list">${d.weak.map((w) => `<li><span style="flex:1"><b>${h(w.title)}</b> <span class="muted">${h(w.subject)}</span></span>
        <span class="tag bad">${w.tries} ${h(t('tries'))} · ${h(t('best'))} ${w.best}%</span></li>`).join('')}</ul>` : `<p class="muted">${h(t('weakNone'))}</p>`}</div>
    <div class="card"><h2>${h(t('bonus'))}</h2><form id="bonus" class="row">
      <input class="grow" id="bp" type="number" min="1" value="15" aria-label="${h(t('bonusPoints'))}">
      <button class="gold">${h(t('bonusBtn'))}</button></form></div>`;
    $('#lock').onclick = async () => { await api('/api/parent/lock', { method: 'POST', body: { locked: !s.locked } }); load(); };
    on('[data-hw]', 'click', async (e) => {
      await api(`/api/parent/homework/${e.target.dataset.hw}`, { method: 'POST', body: { decision: e.target.dataset.d } });
      load();
    });
    $('#bonus').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/api/parent/bonus', { method: 'POST', body: { points: val('bp') } }); toast(t('bonusGiven')); load(); } catch (err) { fail(err); }
    };
  };
  await load();
  every(20000, () => { if (document.activeElement?.tagName !== 'INPUT') load(); });
}

async function parentMaterial() {
  const load = async () => {
    const d = await api('/api/parent/summary');
    $app.innerHTML = `${tabs('/material')}
    ${d.ai.mock ? `<div class="notice" style="margin-bottom:14px">${h(t('aiMock'))}</div>` : d.ai.connected ? '' : `<div class="notice bad" style="margin-bottom:14px">${h(t('aiOff'))} <a href="#/parent/settings">${h(t('tabSettings'))}</a></div>`}
    <div class="card"><h2>${h(t('uploadPdf'))}</h2>
      ${d.subjects.length ? `<form id="up" class="stack">
        <div><label>${h(t('subject'))}</label><select id="subject">${d.subjects.map((s) => `<option value="${s.id}">${h(s.name)}</option>`).join('')}</select></div>
        <input id="pdf" type="file" accept="application/pdf" required>
        <p class="muted">${h(t('uploadHint'))}</p>
        <button>${h(t('upload'))}</button></form>` : `<p class="muted">${h(t('needSubject'))}</p>`}</div>
    <div class="card"><h2>${h(t('docs'))}</h2>
      ${d.documents.length ? `<ul class="list">${d.documents.map((x) => `<li><span style="flex:1"><b>${h(x.filename)}</b>
          <span class="muted">${h(x.subject)} · ${x.lessons} ${h(t('lessonsCount'))}</span>
          ${x.note ? `<br><span class="muted">${h(x.note === 'no_text' ? t('noText') : x.note === 'truncated' ? t('truncated') : x.note)}</span>` : ''}</span>
        <span class="tag ${x.status === 'ready' ? 'good' : x.status === 'error' ? 'bad' : 'gold'}">${h(t(`st_${x.status}`))}</span>
        ${x.status === 'error' && x.note !== 'no_text' ? `<button class="small" data-retry="${x.id}">${h(t('retry'))}</button>` : ''}
        <button class="small danger" data-del="${x.id}">${h(t('delete'))}</button></li>`).join('')}</ul>` : `<p class="muted">${h(t('none'))}</p>`}</div>`;
    if ($('#up')) $('#up').onsubmit = async (e) => {
      e.preventDefault();
      const form = new FormData();
      form.append('subject_id', val('subject'));
      form.append('file', $('#pdf').files[0]);
      try { await api('/api/parent/documents', { method: 'POST', form }); toast(t('uploaded')); load(); } catch (err) { fail(err); }
    };
    on('[data-retry]', 'click', async (e) => { await api(`/api/parent/documents/${e.target.dataset.retry}/retry`, { method: 'POST' }); load(); });
    on('[data-del]', 'click', async (e) => {
      if (!confirm(t('confirmDelete'))) return;
      await api(`/api/parent/documents/${e.target.dataset.del}`, { method: 'DELETE' });
      load();
    });
  };
  await load();
  every(5000, () => { if (!$('#pdf')?.files.length) load(); });
}

async function parentSettings(query) {
  if (query.get('error')) toast(query.get('error'));
  if (query.get('connected')) toast(t('connectedOk'));
  const [s, ai] = await Promise.all([api('/api/parent/settings'), api('/api/parent/chatgpt')]);
  const num = (key, label) => `<div><label>${h(t(label))}</label><input id="${key}" type="number" value="${h(s[key])}"></div>`;
  const local = location.host === ai.redirectHost;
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
      ${num('daily_free_minutes', 'dailyFree')}${num('minutes_per_point', 'minutesPerPoint')}${num('max_points', 'maxPoints')}
      ${num('pass_score', 'passScore')}${num('points_pass', 'pointsPass')}${num('points_effort', 'pointsEffort')}${num('points_homework', 'pointsHomework')}
    </div></div>
    <div class="card"><h2>${h(t('subjects'))}</h2>
      <ul class="list">${s.subjects.map((x) => `<li><span style="flex:1">${h(x.name)}</span><button type="button" class="small danger" data-sub="${x.id}">${h(t('delete'))}</button></li>`).join('')}</ul>
      <label style="margin-top:10px">${h(t('addSubject'))}</label><input id="subjects"><p class="muted">${h(t('subjectsHint'))}</p></div>
    <div class="card"><h2>${h(t('devices'))}</h2>
      <div class="notice ${s.network.error ? 'bad' : ''}" style="margin-bottom:12px">${h(t('router'))}: <b>${h(s.network.adapter)}</b>.
        ${s.network.error ? `${h(t('routerErr'))}: ${h(s.network.error)}` : s.network.adapter === 'simulated' ? h(t('routerSim')) : ''}</div>
      <div id="devices" class="stack">${s.devices.map(deviceRow).join('')}</div>
      <p></p><button type="button" class="ghost small" id="addDevice">${h(t('addDevice'))}</button></div>
    <div class="card"><h2>${h(t('pinsChange'))}</h2><div class="fields">
      <div><label>${h(t('newParentPin'))}</label><input id="parent_pin" type="password" inputmode="numeric" autocomplete="new-password"></div>
      <div><label>${h(t('newKidPin'))}</label><input id="kid_pin" type="password" inputmode="numeric" autocomplete="new-password"></div>
    </div></div>
    <button>${h(t('save'))}</button>
  </form>`;
  bindDevices();
  const again = () => parentSettings(new URLSearchParams());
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
    const body = { devices: readDevices(), subjects: val('subjects').split(/[,،]/), parent_pin: val('parent_pin'), kid_pin: val('kid_pin') };
    for (const k of ['kid_name', 'grade', 'daily_free_minutes', 'minutes_per_point', 'max_points', 'pass_score', 'points_pass', 'points_effort', 'points_homework']) body[k] = val(k);
    try { await api('/api/parent/settings', { method: 'POST', body }); toast(t('saved')); again(); }
    catch (err) { toast(err.code === 'bad_input' ? t('pinsBad') : t('error')); }
  };
}

boot().catch(() => { $app.innerHTML = `<div class="card">${h(t('error'))}</div>`; });
