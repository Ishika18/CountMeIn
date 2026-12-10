// GroupScheduler — turn typed availability into grid slots.
// "Thursday evenings, Monday after 6" → the matching 30-minute slots.
// Pure functions, no dependencies. Exposes window.QuickType.parse(text, ctx).
(function (root) {
  'use strict';

  const DAY = {
    sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2,
    wednesday: 3, wed: 3, weds: 3, thursday: 4, thu: 4, thur: 4, thurs: 4,
    friday: 5, fri: 5, saturday: 6, sat: 6,
  };
  const MONTH = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5,
    jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
    oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  };
  // Parts of the day, in minutes after midnight.
  const PART = {
    morning: [8 * 60, 12 * 60], afternoon: [12 * 60, 17 * 60], evening: [17 * 60, 21 * 60],
    night: [19 * 60, 23 * 60], lunch: [12 * 60, 14 * 60], lunchtime: [12 * 60, 14 * 60],
    breakfast: [7 * 60, 10 * 60], brunch: [10 * 60, 14 * 60], dinner: [18 * 60, 21 * 60],
    dinnertime: [18 * 60, 21 * 60],
  };
  const PART_AFTER_ONLY = { work: [9 * 60, 17 * 60], school: [8 * 60, 15 * 60] };  // "after work"
  const ALIAS = {
    eve: 'evening', evenings: 'evening', eves: 'evening', nite: 'night', nites: 'night', tonite: 'tonight',
    morn: 'morning', mornings: 'morning', aft: 'afternoon', arvo: 'afternoon', arvos: 'afternoon',
    tmrw: 'tomorrow', tmr: 'tomorrow', tmrow: 'tomorrow', tomo: 'tomorrow',
    wknd: 'weekend', wkend: 'weekend', wkday: 'weekday', wkdays: 'weekday',
    thr: 'thu', tu: 'tue', fr: 'fri', sa: 'sat', su: 'sun',
    everyday: 'daily', anytime: 'allday', allday: 'allday', fullday: 'allday', anyday: 'daily',
  };
  const WORDS = {
    weekday: { t: 'day', days: [1, 2, 3, 4, 5], label: 'Weekdays' },
    weekend: { t: 'day', days: [0, 6], label: 'Weekends' },
    weeknight: { t: 'weeknight' },
    daily: { t: 'alldays' },
    allday: { t: 'allday' },
    today: { t: 'rel', add: 0 }, tomorrow: { t: 'rel', add: 1 }, tonight: { t: 'tonight' },
    noon: { t: 'num', h: 12, m: 0, mer: 'pm' }, midday: { t: 'num', h: 12, m: 0, mer: 'pm' },
    midnight: { t: 'num', h: 12, m: 0, mer: 'am' },
    after: { t: 'after' }, from: { t: 'after' }, since: { t: 'after' }, starting: { t: 'after' }, past: { t: 'after' },
    before: { t: 'before' }, by: { t: 'before' },
    until: { t: 'until' }, till: { t: 'until' }, til: { t: 'until' }, untill: { t: 'until' },
    to: { t: 'to' }, through: { t: 'to' }, thru: { t: 'to' },
    at: { t: 'at' }, around: { t: 'at' }, about: { t: 'at' },
    between: { t: 'between' }, and: { t: 'and' },
    onwards: { t: 'onwards' }, onward: { t: 'onwards' }, later: { t: 'onwards' },
    early: { t: 'early' }, late: { t: 'late' },
    not: { t: 'neg' }, except: { t: 'neg' }, excluding: { t: 'neg' }, busy: { t: 'neg' }, "can't": { t: 'neg' },
    cant: { t: 'neg' }, cannot: { t: 'neg' }, never: { t: 'neg' }, unavailable: { t: 'neg' }, no: { t: 'neg' },
    "won't": { t: 'neg' }, apart: { t: 'neg' }, without: { t: 'neg' },
    but: { t: 'reset' }, also: { t: 'reset' }, plus: { t: 'reset' }, free: { t: 'reset', soft: true }, available: { t: 'reset', soft: true },
    or: { t: 'or' },
  };
  // Small words people write that carry no meaning here.
  const FILLER = new Set(`i im i'm i've ive am is are was be been on in the a an of for me my we us it its it's
    i'll ill will would could can do does doing usually mostly generally normally typically basically probably
    maybe likely pretty much only just every each any all whole entire full day days time times week weeks this
    next coming upcoming these those that thats that's ish roughly approx approximately okay ok fine good great
    works work working best prefer preferably ideally open really too as well so then hi hey hello please thanks
    sometime sometimes either both other and or on onwards o'clock oclock hrs hr hours hour avail with like
    probs prob definitely def totally whenever when there here also else get got have has had any most mainly
    generally ideally say let's lets you your our make meet join come go hang out up otherwise rest else
    around either way might should think guess hopefully`.split(/\s+/));

  // Words fuzzy matching may correct to (typos like "eveing", "thurday", "wendsday").
  const FUZZY = [
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
    'morning', 'afternoon', 'evening', 'night', 'lunch', 'dinner', 'breakfast', 'tonight',
    'weekday', 'weekend', 'weeknight', 'tomorrow', 'between', 'midnight', 'available',
  ];
  const WEEKDAY_WORDS = new Set(FUZZY.slice(0, 7));

  // Optimal string alignment distance (Levenshtein + swapped neighbours).
  function distance(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
    return d[a.length][b.length];
  }

  // Map a word to its meaning (a lexeme), trying aliases, plurals and typo fixes.
  function lookup(w) {
    const tryWord = (x) => {
      if (ALIAS[x]) x = ALIAS[x];
      if (x in DAY) return { t: 'day', days: [DAY[x]] };
      if (x in MONTH) return { t: 'month', mo: MONTH[x] };
      if (x in PART) return { t: 'part', name: x };
      if (x in PART_AFTER_ONLY) return { t: 'part', name: x, afterOnly: true };
      if (x in WORDS) return { ...WORDS[x] };
      return null;
    };
    let hit = tryWord(w);
    if (hit) return hit;
    if (w.endsWith("'s")) w = w.slice(0, -2);
    if (w.length > 3 && w.endsWith('s') && (hit = tryWord(w.slice(0, -1)))) return hit;
    if (FILLER.has(w)) return { t: 'filler' };
    for (const base of [w, w.replace(/s$/, '')]) {
      // Short words are left alone: "might" is not "night", "expect" is not "except".
      let best = null, bestD = 99;
      for (const f of FUZZY) {
        const max = base.length >= 9 || (base.length >= 7 && WEEKDAY_WORDS.has(f)) ? 2 : base.length >= 6 ? 1 : 0;
        const dd = distance(base, f);
        if (dd <= max && dd < bestD) { best = f; bestD = dd; }
      }
      if (best) return { ...tryWord(best), fixed: best };
    }
    return { t: 'unknown', w };
  }

  function tokenize(text) {
    const s = text.toLowerCase().replace(/[–—]/g, '-').replace(/[’‘]/g, "'");
    const re = /(\d{1,2})(st|nd|rd|th)\b|\b(\d{1,2})(?:[:.](\d{2}))?(?!\d)\s*(a\.?m\.?|p\.?m\.?|a|p)?(?![a-z\d])|[a-z]+(?:'[a-z]+)?|[-,;.\/+&!?]/g;
    const out = [];
    let m;
    while ((m = re.exec(s))) {
      if (m[1]) out.push({ t: 'ord', d: +m[1] });
      else if (m[3]) out.push({ t: 'num', h: +m[3], m: m[4] ? +m[4] : 0, mer: m[5] ? m[5][0] + 'm' : null, h24: m[3].length === 2 && m[3][0] === '0' });
      else if (m[0] === '-') out.push({ t: 'to', dash: true });
      else if (m[0] === ',') out.push({ t: 'comma' });
      else if (m[0] === '/') out.push({ t: 'slash' });
      else if (m[0] === '+') out.push({ t: 'onwards' });
      else if (m[0] === '&') out.push({ t: 'and' });
      else if (/[;.!?]/.test(m[0])) out.push({ t: 'reset' });
      else {
        const lex = lookup(m[0]);
        if (lex.t === 'num') lex.h24 = false;
        out.push({ ...lex, raw: m[0] });
      }
    }
    // "all day", "whole day", "any time", "every day", "all week", "any day", "free" before nothing
    for (let i = 0; i < out.length - 1; i++) {
      const a = out[i].raw, b = out[i + 1].raw;
      let rep = null;
      if (['all', 'whole', 'entire', 'full'].includes(a) && b === 'day') rep = { t: 'allday' };
      else if (a === 'any' && b === 'time') rep = { t: 'allday' };
      else if (['every', 'any', 'each'].includes(a) && b === 'day') rep = { t: 'alldays' };
      else if (['all', 'whole', 'entire', 'any'].includes(a) && b === 'week') rep = { t: 'alldays' };
      if (rep) out.splice(i, 2, { ...rep, raw: `${a} ${b}` });
    }
    return out.filter((x) => x.t !== 'filler');
  }

  const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const WEEKDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  function fmtMin(min) {
    const d = new Date(Date.UTC(2000, 0, 1, 0, min % 1440));
    if (min === 1440) return 'midnight';
    const opts = { hour: 'numeric', timeZone: 'UTC' };
    if (min % 60) opts.minute = '2-digit';
    return d.toLocaleTimeString(undefined, opts);
  }

  function parse(text, ctx) {
    // ctx: { grid: {minutes, days:[{date, slots}]}, slotMin, durationMin, today: 'YYYY-MM-DD' }
    const { grid, slotMin } = ctx;
    const gridStart = grid.minutes[0];
    const gridEnd = grid.minutes[grid.minutes.length - 1] + slotMin;
    const dates = grid.days.map((d) => d.date);
    const weekdayOf = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();
    const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
    const dateLabel = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    const inside = (m) => m >= gridStart && m < gridEnd;

    const toks = tokenize(text);
    const warnings = [], unknown = [], fixes = [];
    const clauses = [];
    const newClause = (neg) => ({ neg, days: new Set(), dates: new Set(), dayLabels: [], times: [], timeFirst: null });
    let cur = newClause(false);
    const hasDays = (c) => c.days.size > 0 || c.dates.size > 0;
    const flush = () => { if (hasDays(cur) || cur.times.length) clauses.push(cur); };
    const startClause = (neg) => { flush(); cur = newClause(neg); };

    function pushDays({ days = [], dates: ds = [], label }) {
      if (cur.times.length && cur.timeFirst === false) startClause(cur.neg);
      if (cur.timeFirst === null) cur.timeFirst = false;
      days.forEach((d) => cur.days.add(d));
      ds.forEach((d) => cur.dates.add(d));
      cur.dayLabels.push(label);
    }
    function pushTime(t) {
      if (hasDays(cur) && cur.timeFirst === true) startClause(cur.neg);
      if (cur.timeFirst === null) cur.timeFirst = true;
      cur.times.push(t);
    }

    // --- times
    // Resolve an hour without am/pm: pick what fits the event's hours, else what people usually mean.
    // Times already mentioned nearby ("weeknights but not after 8" → 8 PM, inside the evening).
    const nearby = () => [...cur.times, ...(clauses.length ? clauses[clauses.length - 1].times : [])]
      .filter((t) => t.a != null && t.b != null);
    function resolve(n, { isEnd = false, after = null, prefix = null } = {}) {
      let h = n.h % 12, min;
      if (n.mer === 'pm') min = (h + 12) * 60 + n.m;
      else if (n.mer === 'am') min = h * 60 + n.m;
      else if (n.h24 || n.h >= 13 || n.h === 0) min = n.h * 60 + n.m;
      else if (after != null) {
        // end of a range: the first reading that comes after the start
        const am = h * 60 + n.m, pm = (h + 12) * 60 + n.m;
        min = am > after ? am : pm > after ? pm : 1440;
      } else {
        const am = h * 60 + n.m, pm = (h + 12) * 60 + n.m;
        if (n.h === 12) min = pm;  // "12" → noon
        else {
          // "after 8" → 8 PM, "before 10" → 10 AM
          let guess = n.h <= (prefix === 'after' ? 8 : 7) ? pm : am;
          const other = guess === am ? pm : am;
          const near = (v) => nearby().some((t) => v >= t.a && v <= t.b);
          if (near(other) && !near(guess)) guess = other;
          else if (!inside(guess) && inside(other)) guess = other;
          min = guess;
        }
      }
      if (isEnd && min === 0) min = 1440;
      return min;
    }
    function rangeOf(a, b) {
      // a, b: num lexemes. If only the end has am/pm, let the start follow it ("2-5pm", "11-2pm").
      let start;
      if (!a.mer && b.mer && !a.h24 && a.h < 13) {
        const same = resolve({ ...a, mer: b.mer });
        const end = resolve(b, { isEnd: true });
        start = same < end ? same : resolve({ ...a, mer: b.mer === 'am' ? 'pm' : 'am' });
      } else start = resolve(a);
      const end = resolve(b, { isEnd: true, after: start });
      return { a: start, b: end <= start ? 1440 : end };
    }

    const isNum = (x) => x && x.t === 'num';
    const isRangeSep = (x) => x && (x.t === 'to' || x.t === 'until');
    let pendingMod = null;  // early / late

    // Read a time expression at i (the number), with an optional prefix word. Returns tokens consumed.
    function readTime(i, prefix) {
      const a = toks[i], nx = toks[i + 1], nx2 = toks[i + 2];
      if ((isRangeSep(nx) || (prefix === 'between' && nx && nx.t === 'and')) && isNum(nx2)) {
        const r = rangeOf(a, nx2);
        pushTime({ ...r, label: `${fmtMin(r.a)} – ${fmtMin(r.b)}` });
        return 3;
      }
      if (nx && nx.t === 'onwards' || prefix === 'after') {
        const s = resolve(a, { prefix: 'after' });
        pushTime({ a: s, b: null, label: `after ${fmtMin(s)}` });
        return nx && nx.t === 'onwards' ? 2 : 1;
      }
      if (nx && nx.t === 'or' && nx2 && nx2.t === 'onwards') {  // "6 or later"
        const s = resolve(a, { prefix: 'after' });
        pushTime({ a: s, b: null, label: `after ${fmtMin(s)}` });
        return 3;
      }
      if (prefix === 'before' || prefix === 'until') {
        const e = resolve(a, { isEnd: true });
        pushTime({ a: null, b: e, label: `before ${fmtMin(e)}` });
        return 1;
      }
      const s = resolve(a);
      const e = Math.min(1440, s + Math.max(ctx.durationMin || 60, slotMin));
      pushTime({ a: s, b: e, label: `${fmtMin(s)} – ${fmtMin(e)}` });
      return 1;
    }

    function partRange(name) {
      let [a, b] = (PART[name] || PART_AFTER_ONLY[name]);
      if (pendingMod === 'early') b = a + (b - a) / 2;
      if (pendingMod === 'late') a = a + (b - a) / 2;
      return [a, b];
    }
    const partLabel = (name) => (pendingMod ? `${pendingMod} ` : '') + name;

    function datesFor(mo, d) {
      return dates.filter((iso) => +iso.slice(5, 7) === mo && +iso.slice(8, 10) === d);
    }
    function pushDate(mo, d, rawLabel) {
      const hits = mo ? datesFor(mo, d) : dates.filter((iso) => +iso.slice(8, 10) === d).slice(0, 1);
      if (!hits.length) warnings.push(`${rawLabel} isn't one of this event's dates`);
      else pushDays({ dates: hits, label: dateLabel(hits[0]) });
    }
    const monthName = (mo) => new Date(Date.UTC(2000, mo - 1, 1)).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' });

    for (let i = 0; i < toks.length; i++) {
      const x = toks[i], nx = toks[i + 1], nx2 = toks[i + 2];
      if (x.fixed) fixes.push([x.raw, x.fixed]);
      if (x.t !== 'early' && x.t !== 'late' && x.t !== 'part') pendingMod = null;
      switch (x.t) {
        case 'day': {
          if (isRangeSep(nx) && nx2 && nx2.t === 'day' && nx2.days.length === 1 && x.days.length === 1) {
            const span = [];
            for (let d = x.days[0]; ; d = (d + 1) % 7) { span.push(d); if (d === nx2.days[0] || span.length > 7) break; }
            if (nx2.fixed) fixes.push([nx2.raw, nx2.fixed]);
            pushDays({ days: span, label: `${WEEKDAY_SHORT[span[0]]}–${WEEKDAY_SHORT[span[span.length - 1]]}` });
            i += 2;
          } else {
            pushDays({ days: x.days, label: x.label || WEEKDAY_LONG[x.days[0]] });
          }
          break;
        }
        case 'weeknight':
          pushDays({ days: [1, 2, 3, 4, 5], label: 'Weeknights' });
          pushTime({ a: PART.evening[0], b: PART.evening[1], label: `evening (${fmtMin(PART.evening[0])} – ${fmtMin(PART.evening[1])})` });
          break;
        case 'alldays':
          pushDays({ days: [0, 1, 2, 3, 4, 5, 6], label: 'Every day' });
          break;
        case 'allday':
          pushTime({ a: null, b: null, label: 'all day' });
          break;
        case 'rel':
        case 'tonight': {
          const iso = addDays(ctx.today, x.add || 0);
          const word = x.t === 'tonight' ? 'Tonight' : x.add ? 'Tomorrow' : 'Today';
          if (!dates.includes(iso)) warnings.push(`${word} isn't one of this event's dates`);
          else pushDays({ dates: [iso], label: word });
          if (x.t === 'tonight') pushTime({ a: PART.evening[0], b: PART.evening[1], label: `evening (${fmtMin(PART.evening[0])} – ${fmtMin(PART.evening[1])})` });
          break;
        }
        case 'month': {
          const d = nx && (nx.t === 'ord' ? nx.d : isNum(nx) && !nx.mer && !nx.h24 ? nx.h : null);
          if (d) {
            // "Dec 12-14"
            const end = isRangeSep(nx2) && toks[i + 3] && (toks[i + 3].t === 'ord' ? toks[i + 3].d : isNum(toks[i + 3]) && !toks[i + 3].mer ? toks[i + 3].h : null);
            if (end && end > d && end - d < 32) {
              const ds = [];
              for (let k = d; k <= end; k++) ds.push(...datesFor(x.mo, k));
              if (!ds.length) warnings.push(`${monthName(x.mo)} ${d}–${end} aren't this event's dates`);
              else pushDays({ dates: ds, label: `${monthName(x.mo)} ${d}–${end}` });
              i += 3;
            } else {
              pushDate(x.mo, d, `${monthName(x.mo)} ${d}`);
              i += 1;
            }
          }  // a month on its own ("in December", or "may" the verb) adds nothing
          break;
        }
        case 'ord':
          if (nx && nx.t === 'month') { pushDate(nx.mo, x.d, `${monthName(nx.mo)} ${x.d}`); i += 1; }
          else pushDate(null, x.d, `The ${x.d}${['th', 'st', 'nd', 'rd'][x.d % 10 > 3 || [11, 12, 13].includes(x.d) ? 0 : x.d % 10]}`);
          break;
        case 'num':
          if (nx && nx.t === 'month' && !x.mer) { pushDate(nx.mo, x.h, `${monthName(nx.mo)} ${x.h}`); i += 1; break; }
          if (nx && nx.t === 'slash' && isNum(nx2)) {
            // 12/10 — month/day or day/month, whichever is one of the event's dates
            const md = datesFor(x.h, nx2.h), dm = datesFor(nx2.h, x.h);
            const usFirst = /^en-US|^en-CA|^fil/.test(typeof navigator !== 'undefined' ? navigator.language : 'en-US');
            const pick = (usFirst ? md.length ? md : dm : dm.length ? dm : md);
            if (pick.length) pushDays({ dates: pick, label: dateLabel(pick[0]) });
            else warnings.push(`${x.h}/${nx2.h} isn't one of this event's dates`);
            i += 2;
            break;
          }
          i += readTime(i, null) - 1;
          break;
        case 'after': case 'before': case 'until': case 'at': case 'between':
          if (isNum(nx)) { i += readTime(i + 1, x.t); break; }
          if (nx && nx.t === 'part') {
            const [a, b] = partRange(nx.name);
            if (x.t === 'after') pushTime({ a: b, b: null, label: `after ${nx.name}` });
            else if (x.t === 'before' || x.t === 'until') pushTime({ a: null, b: a, label: `before ${nx.name}` });
            else pushTime({ a, b, label: nx.name });
            i += 1;
          }
          break;
        case 'early': case 'late':
          pendingMod = x.t;
          break;
        case 'part':
          if (x.afterOnly) break;  // "I work Mondays": not a time on its own
          {
            const [a, b] = partRange(x.name);
            pushTime({ a, b, label: `${partLabel(x.name)} (${fmtMin(a)} – ${fmtMin(b)})` });
          }
          pendingMod = null;
          break;
        case 'neg':
          if (!cur.neg || hasDays(cur) || cur.times.length) startClause(true);
          break;
        case 'reset':
          if (x.soft && toks[i - 1] && toks[i - 1].t === 'neg') break;  // "not free Monday"
          if (cur.neg || hasDays(cur) || cur.times.length) startClause(false);
          break;
        case 'unknown':
          unknown.push(x.raw);
          break;
        default:
          break;  // and, or, to, comma, onwards, slash on their own
      }
    }
    flush();

    // --- turn clauses into grid slots
    const slotsFor = (c) => {
      const cols = grid.days
        .map((d, idx) => ({ d, idx }))
        .filter(({ d }) => !hasDays(c) || c.days.has(weekdayOf(d.date)) || c.dates.has(d.date));
      const ranges = c.times.length ? c.times : [{ a: null, b: null }];
      const out = [];
      for (const { d } of cols) {
        grid.minutes.forEach((m, r) => {
          const s = d.slots[r];
          if (s == null) return;
          if (ranges.some((t) => m >= (t.a ?? 0) && m + slotMin <= (t.b ?? 1440))) out.push(s);
        });
      }
      return out;
    };

    const result = new Set();
    const positive = clauses.filter((c) => !c.neg);
    if (!positive.length && clauses.length) grid.days.forEach((d) => d.slots.forEach((s) => s != null && result.add(s)));
    positive.forEach((c) => slotsFor(c).forEach((s) => result.add(s)));
    // What was said free / not free on its own, so callers can add to existing times
    // ("Wed all day" on top of hand-picked times) instead of replacing them.
    const on = new Set(), off = new Set();
    positive.forEach((c) => slotsFor(c).forEach((s) => on.add(s)));
    clauses.filter((c) => c.neg).forEach((c) => slotsFor(c).forEach((s) => { result.delete(s); off.add(s); }));

    // Days named that the event doesn't include ("Sunday" when the event is Mon–Fri).
    const gridWeekdays = new Set(dates.map(weekdayOf));
    const missing = new Set();
    clauses.forEach((c) => c.days.forEach((d) => { if (!gridWeekdays.has(d)) missing.add(d); }));
    clauses.forEach((c) => {
      if (c.days.size && [...c.days].every((d) => missing.has(d)) && !c.dates.size) {
        warnings.push(`${c.dayLabels.join(', ')} ${c.days.size > 1 ? "aren't" : "isn't"} in this event's dates`);
      }
    });
    // Times entirely outside the event's hours.
    clauses.forEach((c) => c.times.forEach((t) => {
      const a = t.a ?? 0, b = t.b ?? 1440;
      if (b <= gridStart || a >= gridEnd) {
        warnings.push(`“${t.label}” is outside this event's hours (${fmtMin(gridStart)} – ${fmtMin(gridEnd)})`);
      }
    }));

    const describe = (c) => {
      const times = c.times.length ? c.times.map((t) => t.a == null && t.b == null ? 'all day' : t.label).join(', ') : 'all day';
      if (!c.dayLabels.length) return { neg: c.neg, text: c.neg ? times : `Every day · ${times}` };
      return { neg: c.neg, text: c.times.length ? `${c.dayLabels.join(', ')} · ${times}` : c.dayLabels.join(', ') + (c.neg ? '' : ' · all day') };
    };

    return {
      slots: result,
      on,
      off,
      understood: clauses.map(describe),
      unknown: [...new Set(unknown)],
      fixes: fixes.filter(([a, b], k, arr) => arr.findIndex(([x]) => x === a) === k),
      warnings: [...new Set(warnings)],
      empty: !toks.length,
    };
  }

  root.QuickType = { parse, tokenize };
})(typeof window !== 'undefined' ? window : globalThis);
