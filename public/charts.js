// Small SVG charts for the progress report. One measure per chart, one axis each.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const W = 360, H = 190, L = 34, R = 10, T = 16, B = 26;
const PW = W - L - R, PH = H - T - B;

/** A round axis maximum a little above the data. */
function niceMax(v) {
  if (v <= 0) return 10;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v);
}

function frame(labels, max, body) {
  const y = (v) => T + PH - (v / max) * PH;
  const step = Math.ceil(labels.length / 6); // at most ~6 date labels, never crowded
  const grid = [0, max / 2, max].map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>
    <text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(v * 10) / 10}</text>`).join('');
  const slot = PW / labels.length;
  const xs = labels.map((l, i) => (i % step === (labels.length - 1) % step
    ? `<text class="axis" x="${L + slot * (i + 0.5)}" y="${H - 8}" text-anchor="middle">${esc(l)}</text>` : '')).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" direction="ltr">${grid}${xs}${body(y, slot)}</svg>`;
}

const hit = (x, slot, tip) => `<rect class="hit" x="${x}" y="${T}" width="${slot}" height="${PH}" tabindex="0" data-tip="${esc(tip)}"/>`;

export function barChart(labels, values, { unit = '', empty = '' } = {}) {
  if (!values.some((v) => v > 0)) return `<p class="muted">${esc(empty)}</p>`;
  const max = niceMax(Math.max(...values));
  const top = values.indexOf(Math.max(...values)), last = values.length - 1;
  return frame(labels, max, (y, slot) => values.map((v, i) => {
    const w = Math.min(26, slot - 2), x = L + slot * i + (slot - w) / 2, h = T + PH - y(v), r = Math.min(4, h);
    // Rounded at the data end only, square on the baseline.
    const bar = v > 0 ? `<path class="mark" d="M${x},${y(0)} V${y(v) + r} Q${x},${y(v)} ${x + r},${y(v)} H${x + w - r} Q${x + w},${y(v)} ${x + w},${y(v) + r} V${y(0)} Z"/>` : '';
    const label = v > 0 && (i === top || i === last) ? `<text class="value" x="${x + w / 2}" y="${y(v) - 5}" text-anchor="middle">${v}</text>` : '';
    return `<g>${bar}${label}${hit(L + slot * i, slot, `${labels[i]}: ${v}${unit}`)}</g>`;
  }).join(''));
}

export function lineChart(labels, values, { max = 100, unit = '', ref = null, refLabel = '', empty = '' } = {}) {
  if (!values.some((v) => v !== null)) return `<p class="muted">${esc(empty)}</p>`;
  const lastIdx = values.findLastIndex((v) => v !== null);
  return frame(labels, max, (y, slot) => {
    const x = (i) => L + slot * (i + 0.5);
    // Weeks with no quizzes leave a gap rather than a made-up point.
    let d = '', pen = false;
    values.forEach((v, i) => { if (v === null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i)},${y(v)} `; pen = true; });
    const refLine = ref === null ? '' : `<line class="ref" x1="${L}" x2="${W - R}" y1="${y(ref)}" y2="${y(ref)}"/>
      <text class="axis" x="${L + 4}" y="${y(ref) - 4}">${esc(refLabel)} ${ref}${unit}</text>`;
    const dots = values.map((v, i) => (v === null ? '' : `<circle class="dot" cx="${x(i)}" cy="${y(v)}" r="4"/>`)).join('');
    const label = `<text class="value" x="${x(lastIdx)}" y="${y(values[lastIdx]) - 9}" text-anchor="middle">${values[lastIdx]}${unit}</text>`;
    const hits = values.map((v, i) => hit(L + slot * i, slot, `${labels[i]}: ${v === null ? '–' : `${v}${unit}`}`)).join('');
    return `${refLine}<path class="line" d="${d}"/>${dots}${label}${hits}`;
  });
}

/** Three labelled horizontal bars (percent correct at each difficulty). */
export function levelBars(rows, empty) {
  if (!rows.some((r) => r.value !== null)) return `<p class="muted">${esc(empty)}</p>`;
  return `<div class="hbars">${rows.map((r) => `<div class="hbar" tabindex="0" data-tip="${esc(`${r.name}: ${r.value === null ? '–' : `${r.value}%`} (${r.note})`)}">
    <span>${esc(r.name)}</span><div class="track"><div class="fill" style="width:${r.value ?? 0}%"></div></div>
    <b>${r.value === null ? '–' : `${r.value}%`}</b></div>`).join('')}</div>`;
}

/** One floating tooltip for every mark that carries data-tip (hover, touch and keyboard focus). */
export function wireTips(root) {
  let tip = document.getElementById('tip');
  if (!tip) { tip = document.createElement('div'); tip.id = 'tip'; document.body.append(tip); }
  const show = (el) => {
    const r = el.getBoundingClientRect();
    tip.textContent = el.dataset.tip;
    tip.style.display = 'block';
    const w = tip.offsetWidth;
    tip.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
    tip.style.top = `${window.scrollY + r.top - tip.offsetHeight - 6}px`;
  };
  const hide = () => { tip.style.display = 'none'; };
  hide();
  root.querySelectorAll('[data-tip]').forEach((el) => {
    el.addEventListener('pointerenter', () => show(el));
    el.addEventListener('focus', () => show(el));
    el.addEventListener('pointerleave', hide);
    el.addEventListener('blur', hide);
  });
}
