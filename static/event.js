// GroupScheduler — event page
const $ = (id) => document.getElementById(id);
const eventId = location.pathname.split('/').filter(Boolean)[1];

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

// The organizer arrives with #admin=<token>; keep it locally and tidy the URL.
const hashToken = new URLSearchParams(location.hash.slice(1)).get('admin');
if (hashToken) {
  store.set(`gs:admin:${eventId}`, hashToken);
  history.replaceState(null, '', location.pathname);
}
const adminToken = store.get(`gs:admin:${eventId}`);

let ev = null;          // event data from the server
let mine = new Set();   // my selected slots (unix seconds)
let dirty = false;      // unsaved changes?
let savedOnce = false;  // has this browser saved a response for this event?

// ------------------------------------------------------------------ helpers

const fmt = (opts) => new Intl.DateTimeFormat(undefined, { timeZone: ev.tz, ...opts });
// "6 PM", "6:30 PM": no ":00" noise.
const hasMinutes = (s) => +fmt({ minute: 'numeric' }).format(new Date(s * 1000)) !== 0;
const timeOpts = (...ts) => (ts.some(hasMinutes) ? { hour: 'numeric', minute: '2-digit' } : { hour: 'numeric' });
const fmtTime = (s) => fmt(timeOpts(s)).format(new Date(s * 1000));
// "6 – 8 PM" (shares the AM/PM where the locale does), "11 AM – 1 PM".
function fmtHours(a, b) {
  const f = fmt(timeOpts(a, b));
  try { if (f.formatRange) return f.formatRange(new Date(a * 1000), new Date(b * 1000)); } catch {}
  return `${f.format(new Date(a * 1000))} – ${f.format(new Date(b * 1000))}`;
}
const fmtDayLong = (s) => fmt({ weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(s * 1000));
const fmtDayShort = (s) => fmt({ weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(s * 1000));
const fmtPart = (s, opts) => fmt(opts).format(new Date(s * 1000));
const fmtRange = (a, b, long) => `${long ? fmtDayLong(a) : fmtDayShort(a)} · ${fmtHours(a, b)}`;
const nowSec = () => Math.floor(Date.now() / 1000);

function durationLabel(m) {
  const h = Math.floor(m / 60), r = m % 60;
  return [h && `${h} h`, r && `${r} min`].filter(Boolean).join(' ');
}

function hoursLabel(slots) {
  const h = slots / 2;
  return h === 1 ? '1 hour' : `${h} hours`;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2400);
}

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (adminToken) headers['X-Admin-Token'] = adminToken;
  const res = await fetch(path, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const findResponse = (name) =>
  ev.responses.find((r) => r.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase());

// --- avatars: colored initials, stable per name
function hue(name) {
  let h = 7;
  for (const ch of name.toLocaleLowerCase()) h = (h * 31 + ch.codePointAt(0)) % 360;
  return h;
}
function initials(name) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const s = parts.length > 1 ? parts[0][0] + parts[1][0] : [...parts[0] || '?'].slice(0, 2).join('');
  return s.toLocaleUpperCase();
}
function avatar(name) {
  const a = document.createElement('span');
  a.className = 'av';
  a.style.setProperty('--h', hue(name));
  a.textContent = initials(name);
  a.title = name;
  return a;
}
function avatarStack(names, max = 5) {
  const wrap = document.createElement('span');
  wrap.className = 'avs';
  names.slice(0, max).forEach((n) => wrap.appendChild(avatar(n)));
  if (names.length > max) {
    const more = document.createElement('span');
    more.className = 'av more';
    more.textContent = `+${names.length - max}`;
    wrap.appendChild(more);
  }
  return wrap;
}

// ------------------------------------------------------------------ calendar links

const utcStamp = (s) => new Date(s * 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const eventLink = () => `${location.origin}/e/${ev.id}`;
const details = () => (ev.notes ? `${ev.notes}\n\n` : '') + `Scheduled with GroupScheduler: ${eventLink()}`;

function calendarLinks(start, end) {
  const q = (o) => new URLSearchParams(o).toString();
  return {
    google: 'https://calendar.google.com/calendar/render?' + q({
      action: 'TEMPLATE', text: ev.title, dates: `${utcStamp(start)}/${utcStamp(end)}`, details: details(),
    }),
    outlook: 'https://outlook.live.com/calendar/0/deeplink/compose?' + q({
      path: '/calendar/action/compose', rru: 'addevent', subject: ev.title,
      startdt: new Date(start * 1000).toISOString(), enddt: new Date(end * 1000).toISOString(), body: details(),
    }),
    ics: `/api/events/${ev.id}/invite.ics?start=${start}`,
  };
}

// ------------------------------------------------------------------ grids

function buildTable(table) {
  const { minutes, days } = ev.grid;
  const now = nowSec();
  const head = document.createElement('thead');
  const hr = head.insertRow();
  hr.appendChild(document.createElement('th'));
  days.forEach((d, c) => {
    const th = document.createElement('th');
    const dt = new Date(`${d.date}T12:00:00Z`);
    const dow = dt.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' });
    const mon = dt.toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' });
    th.innerHTML = `<span class="dow">${esc(dow)}</span><span class="dnum">${dt.getUTCDate()}</span>${esc(mon)}`;
    th.dataset.c = c;
    th.title = 'Select / clear this whole day';
    hr.appendChild(th);
  });
  const body = document.createElement('tbody');
  minutes.forEach((m, r) => {
    const tr = body.insertRow();
    if (m % 60 === 0) tr.className = 'hour';
    const th = document.createElement('th');
    if (m % 60 === 0) {
      th.textContent = new Date(Date.UTC(2000, 0, 1, m / 60)).toLocaleTimeString(undefined, { hour: 'numeric', timeZone: 'UTC' });
    }
    tr.appendChild(th);
    days.forEach((d, c) => {
      const td = tr.insertCell();
      const s = d.slots[r];
      if (s == null) { td.className = 'na'; return; }
      td.dataset.s = s; td.dataset.r = r; td.dataset.c = c;
      if (s + ev.slot_min * 60 <= now) td.classList.add('past');
    });
  });
  table.replaceChildren(head, body);
}

const selectable = (s) => s != null && s + ev.slot_min * 60 > nowSec();

// --- my grid: drag a rectangle to add/remove a block of times
function setupMyGrid() {
  const table = $('my-grid');
  buildTable(table);
  const cells = [...table.querySelectorAll('td[data-s]')];
  let drag = null;

  const cellAt = (x, y) => {
    const el = document.elementFromPoint(x, y);
    const td = el && el.closest && el.closest('td[data-s]');
    return td && table.contains(td) ? td : null;
  };
  const paint = () => {
    cells.forEach((td) => td.classList.toggle('on', mine.has(+td.dataset.s)));
    renderQuickPreview();
    renderPoll();
  };

  function update(td) {
    const r1 = +td.dataset.r, c1 = +td.dataset.c;
    const [rA, rB] = [Math.min(drag.r, r1), Math.max(drag.r, r1)];
    const [cA, cB] = [Math.min(drag.c, c1), Math.max(drag.c, c1)];
    mine = new Set(drag.base);
    for (let c = cA; c <= cB; c++) {
      for (let r = rA; r <= rB; r++) {
        const s = ev.grid.days[c].slots[r];
        if (!selectable(s)) continue;
        drag.add ? mine.add(s) : mine.delete(s);
      }
    }
    paint();
  }

  table.addEventListener('pointerdown', (e) => {
    const td = e.target.closest('td[data-s]');
    if (!td || td.classList.contains('past')) return;
    e.preventDefault();
    drag = { r: +td.dataset.r, c: +td.dataset.c, add: !mine.has(+td.dataset.s), base: new Set(mine) };
    update(td);
  });
  table.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const td = cellAt(e.clientX, e.clientY);
    if (td) update(td);
  });
  const end = () => {
    if (!drag) return;
    drag = null;
    setDirty(true);
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);

  // Click a day header to select / clear the whole day.
  table.querySelector('thead').addEventListener('click', (e) => {
    const th = e.target.closest('th[data-c]');
    if (!th || table.classList.contains('locked')) return;
    const slots = ev.grid.days[+th.dataset.c].slots.filter(selectable);
    if (!slots.length) return toast('That day has already passed');
    const allOn = slots.every((s) => mine.has(s));
    slots.forEach((s) => (allOn ? mine.delete(s) : mine.add(s)));
    paint();
    setDirty(true);
  });

  setupMyGrid.paint = paint;
  paint();
}

// --- type it instead: "Thursday evenings, Monday after 6" → grid times
let quick = null;  // { slots: Set of selectable times, ... } from the last parse
let quickUndo = null;

function todayInEventTz() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ev.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function parseQuick() {
  const text = $('quick-text').value;
  $('quick-undo').hidden = true;
  if (!text.trim()) {
    quick = null;
    $('quick-out').hidden = true;
    $('quick-hint').hidden = false;
    return renderQuickPreview();
  }
  const res = QuickType.parse(text, {
    grid: ev.grid, slotMin: ev.slot_min, durationMin: ev.duration_min, today: todayInEventTz(),
  });
  const usable = new Set([...res.slots].filter(selectable));
  quick = { ...res, usable };  // usable = the typed times on their own (what "Replace" sets)
  $('quick-out').hidden = false;
  $('quick-hint').hidden = true;

  $('quick-chips').innerHTML = res.understood.map((u) =>
    `<span class="qchip ${u.neg ? 'neg' : ''}"><span aria-hidden="true">${u.neg ? '✕' : '✓'}</span>${u.neg ? 'Not ' : ''}${esc(u.text)}</span>`).join('');
  const notes = [
    ...res.warnings.map((w) => `<span class="warn">${esc(w)}</span>`),
    ...res.fixes.map(([from, to]) => `Read “${esc(from)}” as “${esc(to)}”`),
  ];
  if (res.unknown.length) notes.push(`Skipped: ${res.unknown.map((w) => `“${esc(w)}”`).join(', ')}`);
  if (res.slots.size && !usable.size) notes.push(`<span class="warn">Those times have already passed</span>`);
  if (!res.understood.length && !res.warnings.length) {
    notes.push('Not sure what you mean yet. Try a day and a time, like “Monday evening” or “Sat after 2pm”.');
  }
  $('quick-note').innerHTML = notes.map((n) => `<div>${n}</div>`).join('');
  renderQuickPreview();
}

// What applying the typed text gives. With nothing picked yet it just fills the grid; once
// there are times (hand-picked or typed earlier) it ADDS to them, and "not …" parts take
// times away. Replacing everything is a separate, smaller button so picks aren't lost.
function quickResult(mode) {
  if (!quick) return null;
  if (mode === 'replace' || !mine.size) return quick.usable;
  const out = new Set(mine);
  quick.on.forEach((s) => selectable(s) && out.add(s));
  quick.off.forEach((s) => out.delete(s));
  return out;
}
const sameSet = (a, b) => a.size === b.size && [...a].every((s) => b.has(s));

// Show on the grid what the main button would change, and label the buttons to match.
function renderQuickPreview() {
  const table = $('my-grid');
  const want = quickResult('add');
  for (const td of table.querySelectorAll('td[data-s]')) {
    const s = +td.dataset.s;
    td.classList.toggle('ghost', !!want && want.has(s) && !mine.has(s));
    td.classList.toggle('ghost-off', !!want && !want.has(s) && mine.has(s));
  }
  const rep = $('quick-replace');
  if (!want) return (rep.hidden = true);
  const adding = mine.size > 0;
  const same = sameSet(want, mine);
  const added = [...want].filter((s) => !mine.has(s)).length;
  const removed = [...mine].filter((s) => !want.has(s)).length;
  const gridShown = !pollCollapsed();
  const onGrid = gridShown ? ' · dashed on the grid' : '';
  const btn = $('quick-apply');
  btn.disabled = !quick.usable.size && !removed || same;
  btn.textContent = same && want.size ? (gridShown ? '✓ On the grid' : '✓ Added')
    : !adding ? (gridShown ? 'Fill in grid' : 'Use these times')
    : added && !removed ? 'Add to my times'
    : !added && removed ? 'Remove from my times'
    : 'Update my times';
  const parts = [];
  if (added) parts.push(`+${hoursLabel(added)}`);
  if (removed) parts.push(`−${hoursLabel(removed)}`);
  $('quick-count').textContent = same ? (want.size ? hoursLabel(want.size) : '')
    : !adding ? (want.size ? `${hoursLabel(want.size)}${onGrid}` : '')
    : `${parts.join(' ')}${onGrid}`;
  // Offer "replace" only when it would do something different from adding.
  rep.hidden = !adding || !quick.usable.size || sameSet(quick.usable, want);
}

function applyQuick(mode) {
  const next = quickResult(mode);
  if (!next || sameSet(next, mine) || $('my-grid').classList.contains('locked')) return;
  quickUndo = new Set(mine);
  const before = mine.size;
  mine = new Set(next);
  setupMyGrid.paint();
  setDirty(true);
  $('quick-undo').hidden = false;
  const nextStep = pollCollapsed() ? "Save when you're ready." : 'Adjust on the grid if needed, then save.';
  toast(mode === 'replace' ? `Replaced your times with ${hoursLabel(mine.size)}. Undo if that wasn't what you meant.`
    : before ? `Now ${hoursLabel(mine.size)} picked. ${nextStep}`
    : `Filled in ${hoursLabel(mine.size)}. ${nextStep}`);
  if (!pollCollapsed() && matchMedia('(max-width: 900px)').matches) $('my-grid').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function undoQuick() {
  if (!quickUndo) return;
  mine = quickUndo;
  quickUndo = null;
  setupMyGrid.paint();
  setDirty(true);
  $('quick-undo').hidden = true;
}

// --- group grid: heatmap of how many people are free
function renderGroupGrid() {
  const table = $('group-grid');
  if (!table.dataset.built) {
    buildTable(table);
    table.dataset.built = '1';
    const show = (e) => {
      const td = e.target.closest && e.target.closest('td[data-s]');
      if (!td) return;
      table.querySelectorAll('td.hover').forEach((x) => x.classList.remove('hover'));
      td.classList.add('hover');
      showCellInfo(+td.dataset.s);
    };
    table.addEventListener('pointerover', show);
    table.addEventListener('click', show);
  }
  const total = ev.responses.length;
  const counts = new Map();
  for (const r of ev.responses) for (const s of r.slots) counts.set(s, (counts.get(s) || 0) + 1);
  for (const td of table.querySelectorAll('td[data-s]')) {
    const n = counts.get(+td.dataset.s) || 0;
    td.style.setProperty('--a', total ? (0.15 + 0.65 * (n / total)) * (n > 0) : 0);
    td.classList.toggle('all', total > 1 && n === total);
  }
}

function showCellInfo(s) {
  const when = `<b>${esc(fmtDayShort(s))}, ${esc(fmtTime(s))}</b>`;
  if (!ev.responses.length) return ($('cell-info').innerHTML = `${when} — no responses yet.`);
  const free = ev.responses.filter((r) => r.slots.includes(s)).map((r) => r.name);
  const busy = ev.responses.filter((r) => !r.slots.includes(s)).map((r) => r.name);
  showCellInfo.last = s;
  $('cell-info').innerHTML =
    `${when} · <b>${free.length} of ${ev.responses.length}</b> free` +
    (free.length ? `<br>✅ ${esc(free.join(', '))}` : '') +
    (busy.length ? `<br>❌ ${esc(busy.join(', '))}` : '');
}

// --- quick answers: once a few people have replied, offer yes/no on the best options under
// the type-it box, and keep the full grid behind "Show the grid".
const POLL_MIN_RESPONSES = 2;
const POLL_MAX_OPTIONS = 4;
let pollOpts = [];        // options on screen: suggestions {start, end, count, total, free}
let pollNo = new Set();   // option starts this person tapped "No" on
// Grid shown? Remembered per event once the person chooses; otherwise decided once at load
// (see init) so the grid doesn't vanish under someone who's using it when the poll appears.
const storedShowAll = store.get(`gs:showall:${eventId}`);
let showAll = storedShowAll === '1' ? true : storedShowAll === '0' ? false : null;

function blockSlots(start) {
  const out = [];
  for (let s = start; s < start + ev.duration_min * 60; s += ev.slot_min * 60) out.push(s);
  return out;
}

const pollOn = () => !ev.closed_reason && ev.responses.length >= POLL_MIN_RESPONSES && ev.suggestions.length > 0;
const pollCollapsed = () => pollOn() && !showAll;

// 'yes' = free for the whole option, 'no' = said no (or saved without it), 'part', or null.
function answerOf(start) {
  const block = blockSlots(start);
  const n = block.filter((s) => mine.has(s)).length;
  if (n === block.length) return 'yes';
  if (n) return 'part';
  return pollNo.has(start) || savedOnce ? 'no' : null;
}

function answerPoll(start, ans) {
  if ($('my-grid').classList.contains('locked')) return;
  const was = answerOf(start);
  const block = blockSlots(start).filter(selectable);
  if (ans === 'yes' && was !== 'yes') {
    block.forEach((s) => mine.add(s));
    pollNo.delete(start);
  } else if (ans === 'no' && was !== 'no') {
    block.forEach((s) => mine.delete(s));
    pollNo.add(start);
  } else {
    // Tapping the pressed button again clears the answer.
    if (ans === 'yes') block.forEach((s) => mine.delete(s));
    pollNo.delete(start);
  }
  setupMyGrid.paint();
  setDirty(true);
}

function pollSummary() {
  const answers = pollOpts.map((o) => answerOf(o.start));
  const yes = answers.filter((a) => a === 'yes').length;
  const no = answers.filter((a) => a === 'no').length;
  const left = answers.length - yes - no;
  return [yes && `${yes} yes`, no && `${no} no`, left && `${left} to go`].filter(Boolean).join(' · ');
}

function renderPoll() {
  const on = pollOn();
  const collapsed = on && !showAll;
  $('poll').hidden = !on;
  $('my-grid-wrap').hidden = collapsed;
  $('quick-lead').textContent = collapsed
    ? "Type when you're free, in your own words:"
    : "Type when you're free, or drag over the times on the grid (tap a day for all of it):";
  $('poll-toggle').textContent = collapsed ? 'Show the grid' : 'Hide the grid';
  $('poll-toggle').setAttribute('aria-expanded', String(!collapsed));
  if (!on) return;
  $('poll-lead').textContent = savedOnce
    ? 'The times that work best for the group so far — your answers:'
    : 'Or just answer these — the times that work best for the group so far:';

  // Keep the same rows while someone is answering; refresh the counts only.
  const fresh = ev.suggestions.slice(0, POLL_MAX_OPTIONS);
  pollOpts = dirty && pollOpts.length
    ? pollOpts.map((o) => ev.suggestions.find((s) => s.start === o.start) || o)
    : fresh;

  const list = $('poll-list');
  // Rebuilding the rows drops keyboard focus; put it back on the same button afterwards.
  const act = document.activeElement;
  const refocus = act && list.contains(act) && act.dataset.ans ? [act.closest('li').dataset.start, act.dataset.ans] : null;
  list.replaceChildren(...pollOpts.map((o) => {
    const ans = answerOf(o.start);
    const when = fmtRange(o.start, o.end);
    const li = document.createElement('li');
    li.className = ans || '';
    li.dataset.start = o.start;
    li.setAttribute('role', 'group');
    li.setAttribute('aria-label', when);
    li.innerHTML = `
      <div class="p-main">
        <div class="p-when">${esc(when)}</div>
        <div class="p-who"></div>
      </div>
      <div class="p-btns">
        <button class="btn small yn y" data-ans="yes" aria-pressed="${ans === 'yes'}">✓ Yes</button>
        <button class="btn small yn n" data-ans="no" aria-pressed="${ans === 'no'}">✕ No</button>
      </div>`;
    const who = li.querySelector('.p-who');
    who.appendChild(avatarStack(o.free, 4));
    who.append(o.count === o.total ? `Everyone so far` : `${o.count} of ${o.total} can make it`);
    if (ans === 'part') who.append(' · you marked part of it');
    return li;
  }));
  if (refocus) {
    const b = list.querySelector(`li[data-start="${refocus[0]}"] button[data-ans="${refocus[1]}"]`);
    if (b) b.focus();
  }

  // Times marked outside these options (on the grid, typed, or saved earlier).
  const other = otherSlots();
  $('poll-other').textContent = other ? `+ ${hoursLabel(other)} at other times` : '';
}

// How many picked times fall outside the poll options (on the grid, typed, or saved earlier).
function otherSlots() {
  const inPoll = new Set(pollOpts.flatMap((o) => blockSlots(o.start)));
  return [...mine].filter((s) => !inPoll.has(s)).length;
}

function setShowAll(v) {
  showAll = v;
  store.set(`gs:showall:${eventId}`, v ? '1' : '0');
  renderPoll();
  renderQuickPreview();  // button wording depends on whether the grid is showing
  if (dirty) setDirty(true);  // the save bar wording depends on which view is showing
  if (v) $('my-grid-wrap').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ------------------------------------------------------------------ rendering

function renderHeader() {
  document.title = `${ev.title} · GroupScheduler`;
  $('kicker').textContent = ev.is_admin ? 'Your event' : `${ev.organizer} invited you`;
  $('title').textContent = ev.title;
  const pill = (el, icon, text) => { el.innerHTML = `<span aria-hidden="true">${icon}</span>`; el.append(text); };
  pill($('m-organizer'), '👤', ev.organizer);
  pill($('m-duration'), '⏱', durationLabel(ev.duration_min));
  const viewerTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const city = (z) => z.split('/').pop().replace(/_/g, ' ');
  pill($('m-tz'), '🌐', `${city(ev.tz)} time`);
  $('m-tz').title = ev.tz + (viewerTz && viewerTz !== ev.tz ? ` — you're in ${viewerTz}` : '');
  $('tz-short').textContent = `${city(ev.tz)} time` + (viewerTz && viewerTz !== ev.tz ? ` (you're in ${city(viewerTz)})` : '');
  if (ev.notes) { $('notes').hidden = false; $('notes').textContent = ev.notes; }
  $('share-link').value = eventLink();
  if (ev.is_admin) {
    $('admin-box').hidden = false;
    $('admin-link').value = `${eventLink()}#admin=${encodeURIComponent(adminToken)}`;
  }
}

const toLocalInput = (s) => {
  const d = new Date(s * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

function relTime(sec) {
  const m = Math.round(sec / 60), h = Math.round(sec / 3600), d = Math.round(sec / 86400);
  if (m < 60) return `${m} min`;
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'}`;
  return `${d} days`;
}

function renderDeadline() {
  const el = $('deadline');
  const closed = ev.closed_reason;
  if (ev.respond_by && !ev.final) {
    el.hidden = false;
    const when = `${fmtDayShort(ev.respond_by)}, ${fmtTime(ev.respond_by)}`;
    const left = ev.respond_by - ev.now;
    el.className = `deadline ${left <= 0 ? 'closed' : ''}`;
    el.innerHTML = left > 0 ? `<span aria-hidden="true">⏳</span>Reply by ${esc(when)} · ${relTime(left)} left` : `<span aria-hidden="true">🔒</span>Replies closed ${esc(when)}`;
  } else {
    el.hidden = true;
  }
  // Editing card: lock it when responses are closed.
  $('closed-note').hidden = !closed;
  $('closed-note').innerHTML = closed
    ? `<span>🔒</span><span>${esc(closed)}${ev.is_admin && !ev.final ? ' You can extend the deadline in <b>Organizer settings</b> above.' : ''}</span>`
    : '';
  $('edit-area').hidden = !!closed;
  $('clear').hidden = !!closed;
  $('my-grid').classList.toggle('locked', !!closed);
  if (closed) showSavebar(false);
  if (ev.is_admin && document.activeElement !== $('deadline-input')) {
    $('deadline-input').value = ev.respond_by ? toLocalInput(ev.respond_by) : '';
  }
}

async function setDeadline(value) {
  try {
    await api(`/api/events/${ev.id}/deadline`, { method: 'POST', body: JSON.stringify({ respond_by: value }) });
    await refresh({ force: true });
    toast(value === 'now' ? 'Replies closed' : value ? 'Deadline updated' : 'Deadline removed');
  } catch (err) {
    toast(err.message);
  }
}

function renderFinal() {
  const f = ev.final;
  $('final').hidden = !f;
  if (!f) return;
  $('final-when').textContent = fmtRange(f.start, f.end, true);
  const free = ev.responses.filter((r) => {
    for (let s = f.start; s < f.end; s += ev.slot_min * 60) if (!r.slots.includes(s)) return false;
    return true;
  }).map((r) => r.name);
  const busy = ev.responses.map((r) => r.name).filter((n) => !free.includes(n));
  $('final-who').textContent = !ev.responses.length ? ''
    : busy.length ? `Works for ${free.join(', ') || 'nobody yet'} · Can't make it: ${busy.join(', ')}`
    : `Works for everyone: ${free.join(', ')}`;
  const links = calendarLinks(f.start, f.end);
  $('cal-google').href = links.google;
  $('cal-outlook').href = links.outlook;
  $('cal-ics').href = `/api/events/${ev.id}/invite.ics`;
  $('unlock').hidden = !ev.is_admin;
}

function renderPeople() {
  const n = ev.responses.length;
  $('resp-count').textContent = n ? `${n} ${n === 1 ? 'person has' : 'people have'} replied` : 'Nobody has replied yet — share the link!';
  $('people').replaceChildren(...ev.responses.map((r) => {
    const c = document.createElement('span');
    c.className = 'person';
    c.appendChild(avatar(r.name));
    c.appendChild(document.createTextNode(r.name));
    if (!r.slots.length) c.title = `${r.name} isn't free at any of these times`;
    return c;
  }));
  $('people').hidden = !n;
}

function renderSuggestions() {
  const list = $('suggestions');
  list.replaceChildren();
  const total = ev.responses.length;
  const dur = durationLabel(ev.duration_min);
  if (!ev.suggestions.length) {
    $('best-hint').textContent = '';
    list.innerHTML = total
      ? `<li class="empty-state"><span class="icon">🧩</span>Nobody has a free stretch of the full ${esc(dur)} yet.<br>Ask people to add more times, or make the event shorter.</li>`
      : `<li class="empty-state"><span class="icon">📬</span>Best times show up here once people add their availability.<br>Copy the invite link above and send it to the group.</li>`;
    return;
  }
  $('best-hint').textContent = ev.is_admin
    ? `Ranked by how many people can make the full ${dur}. Lock one in to tell everyone.`
    : `Ranked by how many people can make the full ${dur}. ${ev.organizer} will pick the final time.`;

  if (ev.suggestions[0].count < total) {
    const note = document.createElement('li');
    note.className = 'sugg-note';
    note.innerHTML = `<i class="e">🤔</i>No time works for everyone yet — here are the closest options.`;
    list.appendChild(note);
  }
  ev.suggestions.forEach((s, i) => {
    const li = document.createElement('li');
    const everyone = s.count === s.total;
    const isFinal = ev.final && ev.final.start === s.start;
    li.className = `opt ${isFinal ? 'is-final' : i === 0 && !ev.final ? 'top' : ''}`;
    li.innerHTML = `
      <div class="datebox">
        <span class="mon">${esc(fmtPart(s.start, { month: 'short' }))}</span>
        <span class="day">${esc(fmtPart(s.start, { day: 'numeric' }))}</span>
        <span class="dow">${esc(fmtPart(s.start, { weekday: 'short' }))}</span>
      </div>
      <div class="opt-main">
        <div class="when">${esc(fmtHours(s.start, s.end))}${
          isFinal ? ' <span class="tag" style="background:var(--good-soft);color:var(--good)">Final</span>'
          : i === 0 && !ev.final ? ' <span class="tag">Top pick</span>' : ''}</div>
        <div class="who"></div>
      </div>`;
    const who = li.querySelector('.who');
    who.appendChild(avatarStack(s.free));
    const label = document.createElement('span');
    label.innerHTML = everyone
      ? `<span class="badge all">Everyone</span>`
      : `<span class="badge">${s.count} of ${s.total}</span>Can't make it: ${esc(s.busy.join(', '))}`;
    who.appendChild(label);

    const actions = document.createElement('div');
    if (ev.is_admin) {
      const b = document.createElement('button');
      b.className = `btn small ${isFinal ? '' : 'primary'}`;
      b.textContent = isFinal ? '✓ Locked in' : 'Lock in';
      b.disabled = isFinal;
      b.onclick = () => lockIn(s.start);
      actions.appendChild(b);
    } else if (!ev.final) {
      const a = document.createElement('a');
      a.className = 'btn small';
      a.textContent = 'Hold in calendar';
      a.target = '_blank';
      a.rel = 'noopener';
      a.href = calendarLinks(s.start, s.end).google;
      a.title = 'Not final yet — the organizer may pick a different time';
      actions.appendChild(a);
    }
    li.appendChild(actions);
    list.appendChild(li);
  });
}

function renderSteps() {
  const hasName = !!$('name').value.trim();
  $('step-name').classList.toggle('done', hasName);
  $('step-drag').classList.toggle('done', mine.size > 0 || pollOpts.some((o) => answerOf(o.start) === 'no'));
  $('step-save').classList.toggle('done', savedOnce && !dirty);
}

function renderGroup() {
  renderDeadline();
  renderPoll();
  renderFinal();
  renderPeople();
  renderGroupGrid();
  renderSuggestions();
  if (showCellInfo.last != null) showCellInfo(showCellInfo.last);
}

// ------------------------------------------------------------------ actions

// The floating save bar is only for when the in-page Save button is scrolled out of view;
// showing both at once just doubles the buttons and covers the poll rows.
let saveBtnVisible = false;
let savebarWanted = false;
function showSavebar(on) {
  savebarWanted = on;
  $('savebar').hidden = !on || saveBtnVisible;
}
if ('IntersectionObserver' in window) {
  new IntersectionObserver(([e]) => {
    saveBtnVisible = e.isIntersecting;
    showSavebar(savebarWanted);
  }).observe($('save'));
}

function setDirty(v) {
  dirty = v;
  const st = $('save-status');
  if (v) {
    st.className = 'status status-line warn';
    if (pollCollapsed() && !otherSlots()) {
      st.textContent = `${pollSummary()} — not saved yet.`;
      $('savebar-text').textContent = pollSummary();
    } else {
      st.textContent = mine.size ? `${hoursLabel(mine.size)} selected — not saved yet.` : 'No times selected — not saved yet.';
      $('savebar-text').textContent = mine.size ? `${hoursLabel(mine.size)} selected` : 'All times cleared';
    }
  }
  showSavebar(v && !ev.closed_reason);
  renderSteps();
}

async function save() {
  const name = $('name').value.trim();
  if (!name) {
    $('name').focus();
    $('name').scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('Add your name first so people know who you are');
    return;
  }
  const existing = findResponse(name);
  const myName = store.get(`gs:name:${ev.id}`);
  const isMe = myName && myName.trim().toLocaleLowerCase() === name.toLocaleLowerCase();
  if (existing && !isMe && !confirm(`${existing.name} has already replied. Saving will replace their times.\n\nIs this you? If not, press Cancel and add your last initial (e.g. "${existing.name} K.").`)) {
    $('name').focus();
    return;
  }
  $('save').disabled = $('savebar-save').disabled = true;
  try {
    await api(`/api/events/${ev.id}/availability`, {
      method: 'POST', body: JSON.stringify({ name, slots: [...mine] }),
    });
    store.set(`gs:name:${ev.id}`, name);
    store.set('gs:lastName', name);
    dirty = false;
    savedOnce = true;
    showSavebar(false);
    $('save-status').className = 'status status-line ok';
    $('save-status').textContent = `✓ Saved as ${name}. Come back to this link anytime to make changes.`;
    toast(mine.size ? '🎉 Your times are saved' : 'Saved — marked as not free');
    await refresh();
    renderSteps();
  } catch (err) {
    toast(err.message);
  } finally {
    $('save').disabled = $('savebar-save').disabled = false;
  }
}

async function lockIn(start) {
  try {
    await api(`/api/events/${ev.id}/finalize`, { method: 'POST', body: JSON.stringify({ start }) });
    await refresh();
    toast(start ? '🎉 Locked in! Everyone with the link will see it.' : 'Unlocked — pick another time');
    if (start) $('final').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (err) {
    toast(err.message);
  }
}

function loadMine(name) {
  const r = findResponse(name);
  mine = new Set(r ? r.slots : []);
  pollNo = new Set();
  savedOnce = !!r;
  setupMyGrid.paint();
  if (r) {
    $('save-status').className = 'status status-line ok';
    $('save-status').textContent = `Editing ${r.name}'s times.`;
  } else {
    $('save-status').className = 'status status-line';
    $('save-status').textContent = '';
  }
  renderSteps();
}

let lastSnapshot = '';
async function refresh({ force = false } = {}) {
  const next = await api(`/api/events/${eventId}`);
  const snapshot = JSON.stringify([next.responses, next.final, next.suggestions, next.is_admin, next.respond_by, next.closed_reason]);
  ev = next;
  if (!force && snapshot === lastSnapshot) return;  // nothing changed: don't disturb the page
  lastSnapshot = snapshot;
  renderGroup();
}

// ------------------------------------------------------------------ boot

async function init() {
  try {
    ev = await api(`/api/events/${eventId}`);
  } catch (err) {
    $('loading').hidden = true;
    $('load-error-box').hidden = false;
    $('load-error').textContent = err.message;
    return;
  }
  renderHeader();
  setupMyGrid();
  await refresh({ force: true });

  const saved = store.get(`gs:name:${eventId}`) || store.get('gs:lastName') || '';
  $('name').value = saved;
  if (saved) loadMine(saved);
  if (showAll === null) {
    // Quick yes/no view for people who haven't replied yet; the grid for everyone else.
    showAll = !(pollOn() && !savedOnce);
    renderPoll();
    renderQuickPreview();
  }
  renderSteps();
  $('loading').hidden = true;
  $('app').hidden = false;  // shown only now, so the page doesn't rearrange itself as it loads

  $('name').addEventListener('change', () => { if (!dirty) loadMine($('name').value); });
  $('name').addEventListener('input', renderSteps);
  $('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  $('save').addEventListener('click', save);
  $('savebar-save').addEventListener('click', save);
  $('clear').addEventListener('click', () => { mine = new Set(); pollNo = new Set(); setupMyGrid.paint(); setDirty(true); });
  $('poll-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-ans]');
    if (b) answerPoll(+b.closest('li').dataset.start, b.dataset.ans);
  });
  $('poll-toggle').addEventListener('click', () => setShowAll(!showAll));
  $('quick-text').addEventListener('input', parseQuick);
  $('quick-text').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); applyQuick('add'); }
  });
  $('quick-apply').addEventListener('click', () => applyQuick('add'));
  $('quick-replace').addEventListener('click', () => applyQuick('replace'));
  $('quick-undo').addEventListener('click', undoQuick);
  $('unlock').addEventListener('click', () => lockIn(null));
  $('deadline-save').addEventListener('click', () => {
    const v = $('deadline-input').value;
    if (!v) return toast('Pick a date and time first');
    setDeadline(Math.floor(new Date(v).getTime() / 1000));
  });
  $('deadline-now').addEventListener('click', () => setDeadline('now'));
  $('deadline-clear').addEventListener('click', () => setDeadline(null));
  $('copy-link').addEventListener('click', async () => {
    const url = $('share-link').value;
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share({ title: ev.title, text: `When are you free for "${ev.title}"?`, url }); return; } catch {}
    }
    try { await navigator.clipboard.writeText(url); toast('🔗 Link copied — send it to the group!'); }
    catch { $('share-link').select(); toast('Press ⌘C / Ctrl+C to copy'); }
  });
  window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  // Keep the group view fresh while the page is open.
  setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 15000);
}

init();
