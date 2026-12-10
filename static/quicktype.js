// GroupScheduler — turn typed availability into grid slots.
// "Thursday evenings, every other Monday after 6, not next week" → the matching 30-minute slots.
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
    dinnertime: [18 * 60, 21 * 60], workhours: [9 * 60, 17 * 60], schoolhours: [8 * 60, 15 * 60],
  };
  const PART_NAME = { workhours: 'work hours', schoolhours: 'school hours', lunchtime: 'lunch', dinnertime: 'dinner' };
  const PART_AFTER_ONLY = { work: [9 * 60, 17 * 60], school: [8 * 60, 15 * 60] };  // "after work"
  // "7 in the evening", "10 in the morning": the part of the day says am or pm.
  const PART_MER = { morning: 'am', afternoon: 'pm', evening: 'pm', night: 'pm' };
  const WORK = { a: PART.workhours[0], b: PART.workhours[1], label: 'work hours (9 AM – 5 PM)' };

  const ALIAS = {
    eve: 'evening', evenings: 'evening', eves: 'evening', nite: 'night', nites: 'night', tonite: 'tonight', tn: 'tonight',
    morn: 'morning', mornings: 'morning', aft: 'afternoon', arvo: 'afternoon', arvos: 'afternoon', avo: 'afternoon',
    tmrw: 'tomorrow', tmr: 'tomorrow', tmrow: 'tomorrow', tomo: 'tomorrow', tmw: 'tomorrow',
    wknd: 'weekend', wkend: 'weekend', wkday: 'weekday', wkdays: 'weekday',
    thr: 'thu', th: 'thu', tu: 'tue', fr: 'fri', sa: 'sat', su: 'sun',
    everyday: 'daily', anytime: 'allday', allday: 'allday', fullday: 'allday', anyday: 'daily',
    anything: 'allday', everything: 'allday', whenever: 'allday', whenevs: 'allday',
    xmas: 'christmas', wk: 'week', wks: 'week', nxt: 'next', mo: 'mon', mth: 'month',
    // Typos of "this"/"next": too short for fuzzy matching, and missing them turns "ths Friday" into every Friday.
    ths: 'this', thsi: 'this', tihs: 'this', htis: 'this', tis: 'this', thiis: 'this', thiss: 'this',
    nex: 'next', enxt: 'next', nexy: 'next', nextt: 'next', nect: 'next',
  };
  // "M/W/F", "T-Th": single letters are days only inside a list.
  const LETTER = { m: 1, t: 2, w: 3, r: 4, f: 5 };
  const COMPACT = {
    mwf: [1, 3, 5], mw: [1, 3], wf: [3, 5], tth: [2, 4], tuth: [2, 4], tr: [2, 4],
    mtwtf: [1, 2, 3, 4, 5], mtwthf: [1, 2, 3, 4, 5], mtwrf: [1, 2, 3, 4, 5],
  };
  const WORDS = {
    weekday: { t: 'day', days: [1, 2, 3, 4, 5], label: 'Weekdays' },
    weekend: { t: 'day', days: [0, 6], label: 'Weekends', weekend: true },
    midweek: { t: 'day', days: [2, 3, 4], label: 'Midweek' },
    weeknight: { t: 'weeknight' },
    daily: { t: 'alldays' },
    allday: { t: 'allday' },
    today: { t: 'rel', add: 0 }, tomorrow: { t: 'rel', add: 1 }, tonight: { t: 'tonight' },
    noon: { t: 'num', h: 12, m: 0, mer: 'pm' }, midday: { t: 'num', h: 12, m: 0, mer: 'pm' },
    midnight: { t: 'num', h: 12, m: 0, mer: 'am' },
    after: { t: 'after' }, from: { t: 'after' }, since: { t: 'after' }, starting: { t: 'after' }, past: { t: 'after' },
    beginning: { t: 'edge', which: 'early' }, start: { t: 'edge', which: 'early' }, end: { t: 'edge', which: 'late' },
    before: { t: 'before' }, by: { t: 'before' },
    until: { t: 'until' }, till: { t: 'until' }, til: { t: 'until' }, untill: { t: 'until' },
    to: { t: 'to' }, through: { t: 'to' }, thru: { t: 'to' },
    at: { t: 'at' }, around: { t: 'at' }, about: { t: 'at' },
    between: { t: 'between' }, and: { t: 'and' },
    onwards: { t: 'onwards' }, onward: { t: 'onwards' }, later: { t: 'onwards' },
    early: { t: 'early' }, late: { t: 'late' },
    // Not free. `pre`: only before what it negates ("except Friday", never "Friday except").
    not: { t: 'neg' }, except: { t: 'neg', pre: true }, excluding: { t: 'neg', pre: true }, busy: { t: 'neg' },
    "can't": { t: 'neg' }, cant: { t: 'neg' }, cannot: { t: 'neg' }, never: { t: 'neg' }, unavailable: { t: 'neg' },
    no: { t: 'neg' }, "won't": { t: 'neg' }, apart: { t: 'neg', pre: true }, without: { t: 'neg', pre: true },
    booked: { t: 'neg' }, taken: { t: 'neg' }, bad: { t: 'neg' }, swamped: { t: 'neg' }, slammed: { t: 'neg' },
    blocked: { t: 'neg' }, tricky: { t: 'neg' }, tough: { t: 'neg' }, difficult: { t: 'neg' },
    away: { t: 'neg' }, traveling: { t: 'neg' }, travelling: { t: 'neg' }, unfree: { t: 'neg' },
    but: { t: 'reset' }, also: { t: 'reset' }, plus: { t: 'reset' }, then: { t: 'reset' },
    free: { t: 'reset', soft: true }, available: { t: 'reset', soft: true },
    or: { t: 'or' },
    this: { t: 'this' }, coming: { t: 'this' }, upcoming: { t: 'this' }, next: { t: 'next' }, following: { t: 'next' },
    week: { t: 'weekword' }, month: { t: 'monthword' }, day: { t: 'dayword' }, rest: { t: 'rest' },
    first: { t: 'nth', n: 1 }, second: { t: 'nth', n: 2 }, third: { t: 'nth', n: 3 }, fourth: { t: 'nth', n: 4 },
    fifth: { t: 'nth', n: 5 }, last: { t: 'nth', n: -1 }, final: { t: 'nth', n: -1 },
    same: { t: 'same' }, half: { t: 'minadj', d: 30 }, "o'clock": { t: 'oclock' }, oclock: { t: 'oclock' },
    christmas: { t: 'hol', mo: 12, d: 25, name: 'Christmas' }, halloween: { t: 'hol', mo: 10, d: 31, name: 'Halloween' },
    nye: { t: 'hol', mo: 12, d: 31, name: "New Year's Eve" }, thanksgiving: { t: 'hol', key: 'thanksgiving', name: 'Thanksgiving' },
    one: { t: 'wnum', h: 1 }, two: { t: 'wnum', h: 2 }, three: { t: 'wnum', h: 3 }, four: { t: 'wnum', h: 4 },
    five: { t: 'wnum', h: 5 }, six: { t: 'wnum', h: 6 }, seven: { t: 'wnum', h: 7 }, eight: { t: 'wnum', h: 8 },
    nine: { t: 'wnum', h: 9 }, ten: { t: 'wnum', h: 10 }, eleven: { t: 'wnum', h: 11 }, twelve: { t: 'wnum', h: 12 },
  };
  // Small words people write that carry no meaning here.
  const FILLER = new Set(`i im i'm i've ive am is are was be been on in the a an of for me my we us it its it's
    i'll ill will would could can do does doing usually mostly generally normally typically basically probably
    maybe likely pretty much only just every each any all whole entire full time times these those that thats
    that's ish roughly approx approximately okay ok fine good great works working best prefer preferably ideally
    open really too as well so hi hey hello please thanks sometime sometimes either both other and or on
    hrs hr hours hour avail with like probs prob definitely def totally when there here also else get got have
    has had any most mainly generally ideally say let's lets you your our make meet join come go hang out up
    otherwise else around either way might should think guess hopefully during over within throughout guys
    folks everyone actually honestly kinda sorta perhaps possibly super very especially great cool sounds
    could also time slot slots schedule`.split(/\s+/));

  // Several words that mean one thing. Matched on the raw words, longest first.
  const PHRASES = [
    ['all|whole|entire|full day', { t: 'allday' }],
    ['any time', { t: 'allday' }],
    ['every|each|any day', { t: 'alldays' }],
    ['all|whole|entire|any week', { t: 'alldays' }],
    ['every|each week', null],
    ['every other|second|2nd|alternate|alternating', { t: 'every', n: 2 }],
    ['every third|3rd|3|three', { t: 'every', n: 3 }],
    ['every fourth|4th|4|four', { t: 'every', n: 4 }],
    ['every 2|two', { t: 'every', n: 2 }],
    ['alternate|alternating', { t: 'every', n: 2 }],
    ['every|once|a fortnight', { t: 'every', n: 2, unit: 'week' }],
    ['once a fortnight', { t: 'every', n: 2, unit: 'week' }],
    ['biweekly|fortnightly|fortnight', { t: 'every', n: 2, unit: 'week' }],
    ['bi - weekly', { t: 'every', n: 2, unit: 'week' }],
    ['day after tomorrow', { t: 'rel', add: 2 }],
    ['week after next', { t: 'weekrel', add: 2 }],
    ['and|or the week after', [{ t: 'and' }, { t: 'weekrel', add: 2 }]],  // not "end of the week after 5"
    ['christmas|xmas eve', { t: 'hol', mo: 12, d: 24, name: 'Christmas Eve' }],
    ['christmas|xmas day', { t: 'hol', mo: 12, d: 25, name: 'Christmas' }],
    ['boxing day', { t: 'hol', mo: 12, d: 26, name: 'Boxing Day' }],
    ["new year's|years|year eve", { t: 'hol', mo: 12, d: 31, name: "New Year's Eve" }],
    ["new year's|years|year day", { t: 'hol', mo: 1, d: 1, name: "New Year's Day" }],
    ["new year's|years", { t: 'hol', mo: 1, d: 1, name: "New Year's Day" }],
    ["valentine's|valentines day", { t: 'hol', mo: 2, d: 14, name: "Valentine's Day" }],
    ["valentine's|valentines", { t: 'hol', mo: 2, d: 14, name: "Valentine's Day" }],
    ['independence day', { t: 'hol', mo: 7, d: 4, name: 'July 4' }],
    ['first thing', [{ t: 'early' }, { t: 'part', name: 'morning' }]],
    ['first thing in the morning', [{ t: 'early' }, { t: 'part', name: 'morning' }]],
    ['work|working|business|office hours', { t: 'part', name: 'workhours' }],
    ['school hours', { t: 'part', name: 'schoolhours' }],
    ['no|not earlier than', { t: 'after' }],
    ['no|not later than', { t: 'before', raw: 'by' }],
    ['or so', null],
    ['till|until|til|to late', { t: 'onwards' }],
    ['half past|after', { t: 'minadj', d: 30 }],
    ['quarter past|after', { t: 'minadj', d: 15 }],
    ['quarter to|till|til|before|of', { t: 'minadj', d: -15 }],
    ["doesn't|doesnt|don't|dont|won't|wont work", { t: 'neg', post: true }],
    ['does|do|will|would not work', { t: 'neg', post: true }],
    ['no|not good|great|ideal|possible', { t: 'neg', post: true }],
    ["isn't|isnt|aren't|arent good|great|ideal|possible|free|available|great", { t: 'neg', post: true }],
    ["is|are|am|im|i'm out", { t: 'neg', post: true }],
    ['not bad', null],
    ['apart|aside from', { t: 'neg', pre: true }],
    ['other than', { t: 'neg', pre: true }],
    ['except for', { t: 'neg', pre: true }],
    ['out of town|office', { t: 'neg' }],
    ['out of the country', { t: 'neg' }],
    ['on vacation|holiday|leave|call', { t: 'neg' }],
    ['on a trip', { t: 'neg' }],
    ["i|im|i'm work|working", { t: 'neg', work: true }],
    ["i'll|ill be working", { t: 'neg', work: true }],
    ['at work', { t: 'neg', work: true }],
    ['all but', [{ t: 'alldays' }, { t: 'neg', pre: true }]],
    ['but only|just', null],
    ['mid - week', { t: 'day', days: [2, 3, 4], label: 'Midweek' }],
    ['mid week', { t: 'day', days: [2, 3, 4], label: 'Midweek' }],
    ['middle of the week', { t: 'day', days: [2, 3, 4], label: 'Midweek' }],
    ['later this week', [{ t: 'rest', skipToday: true }, { t: 'weekword' }]],
    ['later in the week', [{ t: 'rest', skipToday: true }, { t: 'weekword' }]],
  ].map(([p, out]) => ({ p: p.split(' ').map((w) => w.split('|')), out }))
    .sort((a, b) => b.p.length - a.p.length);

  // Words fuzzy matching may correct to (typos like "eveing", "thurday", "wendsday").
  const FUZZY = [
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
    'morning', 'afternoon', 'evening', 'night', 'lunch', 'dinner', 'breakfast', 'tonight',
    'weekday', 'weekend', 'weeknight', 'tomorrow', 'between', 'midnight', 'available',
    'christmas', 'thanksgiving', 'alternate', 'unavailable',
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

  const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const WEEKDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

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
    if (w in LETTER) return { t: 'letter', d: LETTER[w] };
    if (w in COMPACT) return { t: 'day', days: COMPACT[w], label: COMPACT[w].map((d) => WEEKDAY_SHORT[d]).join(', ') };
    if (w.endsWith("'s")) w = w.slice(0, -2);
    if (w.length > 3 && w.endsWith('s') && (hit = tryWord(w.slice(0, -1)))) return hit;
    if (FILLER.has(w)) return { t: 'filler' };
    for (const base of [w, w.replace(/s$/, '')]) {
      // Short words are left alone: "might" is not "night", "expect" is not "except".
      let best = null, bestD = 99;
      for (const f of FUZZY) {
        const max = base.length >= 9 || (base.length >= 7 && WEEKDAY_WORDS.has(f)) ? 2
          : base.length >= 6 || (base.length === 5 && WEEKDAY_WORDS.has(f)) ? 1 : 0;  // "frday", "mnday"
        const dd = distance(base, f);
        if (dd <= max && dd < bestD) { best = f; bestD = dd; }
      }
      if (best) return { ...tryWord(best), fixed: best };
    }
    return { t: 'unknown', w };
  }

  function tokenize(text) {
    let s = text.toLowerCase().replace(/[–—]/g, '-').replace(/[’‘]/g, "'");
    s = s.replace(/(\d|[ap]\.?m\.?)\s*-?\s*ish\b/g, '$1')  // "9ish", "6pm-ish"
      .replace(/'s\s+(?=(?:out|bad|booked|taken|no good|not good|tricky|tough|difficult|busy)\b)/g, ' is ');
    const re = /(\d{1,2})(st|nd|rd|th)\b|\b(\d{1,2})h(\d{2})?\b|\b(\d{3,4})\s*(a\.?m\.?|p\.?m\.?|a|p)?(?![a-z\d])|\b(\d{1,2})(?:[:.](\d{2}))?(?!\d)\s*(a\.?m\.?|p\.?m\.?|a|p)?(?![a-z\d])|[a-z]+(?:'[a-z]+)?|[-,;.\/+&!?]/g;
    const items = [];
    let m;
    while ((m = re.exec(s))) {
      const raw = m[0].trim();
      const mer = (x) => (x ? x[0] + 'm' : null);
      if (m[1]) items.push({ k: 'ord', d: +m[1], raw });
      else if (m[3]) items.push({ k: 'num', h: +m[3], m: m[4] ? +m[4] : 0, mer: null, h24: true, raw });  // 18h30
      else if (m[5]) {
        // 1830, 830pm; a year (2026) next to a date means nothing here
        const v = +m[5], h = Math.floor(v / 100), mi = v % 100;
        if (!m[6] && m[5].length === 4 && v >= 1900 && v <= 2100) items.push({ k: 'skip', raw });
        else if (mi < 60 && h < 24) items.push({ k: 'num', h, m: mi, mer: mer(m[6]), h24: m[5].length === 4 && !m[6] && (m[5][0] === '0' || h >= 13), raw });
        else items.push({ k: 'junk', raw });
      } else if (m[7]) items.push({ k: 'num', h: +m[7], m: m[8] ? +m[8] : 0, mer: mer(m[9]), h24: m[7].length === 2 && m[7][0] === '0', raw });
      else if (/^[a-z]/.test(raw)) items.push({ k: 'w', raw });
      else items.push({ k: 'p', raw });
    }

    const toToken = (it) => {
      switch (it.k) {
        case 'ord': return { t: 'ord', d: it.d, raw: it.raw };
        case 'num': return { t: 'num', h: it.h, m: it.m, mer: it.mer, h24: it.h24, raw: it.raw };
        case 'skip': return { t: 'filler' };
        case 'junk': return { t: 'unknown', w: it.raw, raw: it.raw };
        case 'p':
          if (it.raw === '-') return { t: 'to', dash: true, raw: '-' };
          if (it.raw === ',') return { t: 'comma', raw: ',' };
          if (it.raw === '/') return { t: 'slash', raw: '/' };
          if (it.raw === '+') return { t: 'onwards', raw: '+' };
          if (it.raw === '&') return { t: 'and', raw: '&' };
          return { t: 'reset', raw: it.raw };
        default: {
          const lex = lookup(it.raw);
          if (lex.t === 'num') lex.h24 = false;
          return { ...lex, raw: lex.raw || it.raw };
        }
      }
    };
    const out = [];
    for (let i = 0; i < items.length;) {
      const ph = PHRASES.find(({ p }) => p.every((alts, k) => items[i + k] && alts.includes(items[i + k].raw)));
      if (ph) {
        const raw = items.slice(i, i + ph.p.length).map((x) => x.raw).join(' ');
        [].concat(ph.out || []).forEach((tk) => out.push({ raw, ...tk }));
        i += ph.p.length;
      } else out.push(toToken(items[i++]));
    }

    // Single letters are days only in a list: "M/W/F", "T-Th", "m, w and f".
    const LISTY = new Set(['slash', 'to', 'comma', 'and', 'day', 'letter']);
    out.forEach((x, k) => {
      if (x.t !== 'letter') return;
      const p = out[k - 1], n = out[k + 1];
      if ((p && LISTY.has(p.t)) || (n && LISTY.has(n.t))) Object.assign(x, { t: 'day', days: [x.d], label: WEEKDAY_LONG[x.d] });
      else x.t = 'filler';
    });
    // Number words are times only where a time is expected: "after six", "seven to nine", "eight o'clock".
    const TIMEY = new Set(['after', 'before', 'until', 'at', 'between', 'to', 'minadj']);
    out.forEach((x, k) => {
      if (x.t !== 'wnum') return;
      const p = out[k - 1], n = out[k + 1];
      const ok = (p && (TIMEY.has(p.t) || (p.t === 'and' && out[k - 3] && out[k - 3].t === 'between'))) ||
        (n && (['to', 'until', 'oclock', 'onwards'].includes(n.t) || (n.t === 'part' && PART_MER[n.name])));
      if (ok) Object.assign(x, { t: 'num', m: 0, mer: null, h24: false });
      else x.t = 'filler';
    });
    // "half past 6", "quarter to 7", "half 6"
    out.forEach((x, k) => {
      if (x.t !== 'minadj') return;
      const n = out[k + 1];
      if (n && n.t === 'num' && !n.m) {
        if (x.d > 0) n.m = x.d;
        else {
          if (n.h === 12) { n.h = 11; n.mer = n.mer === 'am' ? 'pm' : 'am'; } else n.h = n.h === 0 ? 23 : n.h - 1;
          n.m = 60 + x.d;
        }
      }
      x.t = 'filler';
    });
    return out.filter((x) => x.t !== 'filler' && x.t !== 'oclock');
  }

  // --- calendar arithmetic on 'YYYY-MM-DD' strings
  const DN = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 864e5);
  const ISO = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
  const WD = (iso) => ((DN(iso) % 7) + 11) % 7;  // 1970-01-01 was a Thursday
  const addDays = (iso, n) => ISO(DN(iso) + n);
  const weekMon = (iso) => addDays(iso, -((WD(iso) + 6) % 7));  // weeks run Monday–Sunday
  const weekIdx = (iso) => Math.floor((DN(iso) + 3) / 7);
  const ymd = (y, mo, d) => {
    const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return mo >= 1 && mo <= 12 && d >= 1 && ISO(DN(iso)) === iso ? iso : null;
  };
  const monthEnd = (y, mo) => addDays(mo === 12 ? ymd(y + 1, 1, 1) : ymd(y, mo + 1, 1), -1);
  function nthWeekday(y, mo, wd, n) {
    const first = ymd(y, mo, 1), last = monthEnd(y, mo);
    if (n < 0) return addDays(last, -((WD(last) - wd + 7) % 7));
    const iso = addDays(first, (wd - WD(first) + 7) % 7 + 7 * (n - 1));
    return iso <= last ? iso : null;
  }
  const EVERY_WORD = { 2: 'other', 3: '3rd', 4: '4th' };
  const ORD_WORD = { 1: 'First', 2: 'Second', 3: 'Third', 4: 'Fourth', 5: 'Fifth', '-1': 'Last' };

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
    const first = dates[0], last = dates[dates.length - 1];
    const today = ctx.today || first;
    const inside = (m) => m >= gridStart && m < gridEnd;
    const dateLabel = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    const shortDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const spanLabel = (a, b) => (a === b ? shortDate(a) : `${shortDate(a)} – ${shortDate(b)}`);
    const monthName = (mo) => new Date(Date.UTC(2000, mo - 1, 1)).toLocaleDateString(undefined, { month: 'long', timeZone: 'UTC' });

    // The year a month/day most likely means: the one in or nearest to the event's dates.
    const y0 = +first.slice(0, 4);
    function nearest(fn) {
      let best = null, bestD = Infinity;
      for (const y of [y0 - 1, y0, y0 + 1]) {
        const iso = fn(y);
        if (!iso) continue;
        const dist = iso < first ? DN(first) - DN(iso) : iso > last ? DN(iso) - DN(last) : 0;
        if (dist < bestD) { best = iso; bestD = dist; }
      }
      return best;
    }
    const nearDate = (mo, d) => nearest((y) => ymd(y, mo, d));
    // "the 18th": the event's 18th, else the next 18th after it starts
    function dayInMonth(d) {
      const hit = dates.find((iso) => +iso.slice(8) === d);
      if (hit) return hit;
      for (let k = 0; k < 62; k++) if (+addDays(first, k).slice(8) === d) return addDays(first, k);
      return null;
    }
    const eventMonths = () => [...new Set(dates.map((iso) => iso.slice(0, 7)))].map((s) => [+s.slice(0, 4), +s.slice(5, 7)]);

    const toks = tokenize(text);
    const warnings = [], unknown = [];
    const fixes = toks.filter((x) => x.fixed).map((x) => [x.raw, x.fixed]);
    const clauses = [];

    // A clause: which dates (weekdays/specific dates, narrowed by date ranges and "every other"),
    // which times, and whether it's free or not free.
    const newClause = (neg) => ({
      neg, days: new Set(), dates: new Set(), ranges: [], every: null, everyLabel: null,
      dayLabels: [], rangeLabels: [], times: [], defaultTime: null, timeFirst: null, first: null, last: null, show: false,
    });
    let cur = newClause(false);
    const hasD = (c) => c.days.size > 0 || c.dates.size > 0;
    const hasWhen = (c) => hasD(c) || c.ranges.length > 0 || !!c.every;
    const hasAny = (c) => hasWhen(c) || c.times.length > 0 || !!c.defaultTime;
    const mark = (kind) => { if (!cur.first) cur.first = kind; cur.last = kind; };
    const flush = () => { if (hasAny(cur)) clauses.push(cur); };
    function startClause(neg, inherit = false) {
      const prev = cur;
      flush();
      cur = newClause(neg);
      // "next week: Monday evening, Tuesday morning" — the week carries over
      if (inherit && prev.first === 'R') {
        cur.ranges = prev.ranges.map((r) => r.slice());
        cur.rangeLabels = prev.rangeLabels.slice();
        cur.every = prev.every && prev.every.unit === 'week' ? prev.every : null;
        cur.everyLabel = cur.every ? prev.everyLabel : null;
        cur.first = cur.last = 'R';
      }
    }

    let pendingEvery = null;  // "every other" waiting for its day
    let pendingMod = null;    // early / late
    let dateList = null;      // last single date, so "Dec 14, 15 and 16" continues it
    let timeAt = 0, lastTimeEnd = -9, pushedTime = false;

    const singular = (label) => (/^(Weekends|Weekdays)$/.test(label) ? label.slice(0, -1).toLowerCase() : label);
    function pushDays({ days = [], dates: ds = [], label, show = false }) {
      const ev = pendingEvery;
      pendingEvery = null;
      if ((cur.times.length && cur.timeFirst === false) || (hasD(cur) && cur.last === 'R') || (ev && hasD(cur))) startClause(cur.neg, true);
      if (cur.timeFirst === null) cur.timeFirst = false;
      days.forEach((d) => cur.days.add(d));
      ds.forEach((d) => cur.dates.add(d));
      if (ev) {
        cur.every = { n: ev.n, unit: 'week' };
        cur.dayLabels.push(`Every ${EVERY_WORD[ev.n]} ${singular(label)}`);
      } else cur.dayLabels.push(label);
      if (ev || show || cur.ranges.length) cur.show = true;
      mark('D');
    }
    function pushRange(from, to, label) {
      if (cur.ranges.length && cur.last !== 'R') startClause(cur.neg);
      label = label.replace(/^(This|Next|Rest|Early|Late|Later|Start|End|Week|First|Second|Third|Fourth|Fifth|Last)\b/, (w) => w.toLowerCase());
      cur.ranges.push([from, to]);
      cur.rangeLabels.push(label);
      if (hasD(cur)) cur.show = true;
      mark('R');
    }
    // "from Dec 14", "until the 20th" — joins an open range when it can ("from the 14th until the 20th")
    function pushBound(a, b) {
      const k = cur.ranges.length - 1, r = cur.ranges[k];
      if (r && a == null && r[1] == null && r[0] != null && r[0] <= b) { r[1] = b; cur.rangeLabels[k] = spanLabel(r[0], b); return; }
      if (r && b == null && r[0] == null && r[1] != null && a <= r[1]) { r[0] = a; cur.rangeLabels[k] = spanLabel(a, r[1]); return; }
      pushRange(a, b, a == null ? `until ${shortDate(b)}` : `from ${shortDate(a)}`);
    }
    function setEvery(e, label) {
      if (cur.every) startClause(cur.neg);
      cur.every = e;
      cur.everyLabel = label;
      cur.show = true;
      mark('R');
    }

    // --- times
    const span = (a, b) => ({ a, b, label: `${fmtMin(a)} – ${fmtMin(b)}` });
    // Two times in one clause that are really one: "after 6 and before 9", "evenings after 7".
    function merge(p, t, adj) {
      const open = (x) => (x.a == null) !== (x.b == null);
      const closed = (x) => x.a != null && x.b != null;
      if (open(p) && open(t) && (p.a == null) !== (t.a == null)) {
        const a = p.a ?? t.a, b = p.b ?? t.b;
        if (a < b) return span(a, b);  // "before 9am or after 5pm" stays two
      }
      if (adj) {
        const [c, o] = closed(p) && open(t) ? [p, t] : closed(t) && open(p) ? [t, p] : [];
        if (c) {
          const v = o.a ?? o.b;
          if (v > c.a && v < c.b) return o.a != null ? span(v, c.b) : span(c.a, v);
        }
      }
      return null;
    }
    function pushTime(t) {
      if (hasD(cur) && cur.timeFirst === true) startClause(cur.neg, true);
      if (cur.timeFirst === null) cur.timeFirst = true;
      const prev = cur.times[cur.times.length - 1];
      const merged = prev && merge(prev, t, timeAt === lastTimeEnd + 1);
      if (merged) cur.times[cur.times.length - 1] = merged;
      else cur.times.push(t);
      pushedTime = true;
      mark('T');
    }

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
    const isPlainNum = (x) => isNum(x) && !x.mer && !x.h24 && x.m === 0 && x.h >= 1 && x.h <= 31;
    const isRangeSep = (x) => x && (x.t === 'to' || x.t === 'until');
    const merPart = (k) => { const p = toks[k]; return p && p.t === 'part' && PART_MER[p.name] ? p : null; };
    function withMer(n, part) {
      if (!part || n.mer || n.h24 || n.h >= 13) return n;
      const mer = part.name === 'night' && (n.h === 12 || n.h <= 4) ? 'am' : PART_MER[part.name];
      return { ...n, mer };
    }

    // Read a time expression at i (the number), with an optional prefix word. Returns tokens consumed.
    function readTime(i, prefix) {
      const a = toks[i], nx = toks[i + 1], nx2 = toks[i + 2];
      if ((isRangeSep(nx) || (prefix === 'between' && nx && nx.t === 'and')) && isNum(nx2)) {
        const p = merPart(i + 3);  // "2-4 in the afternoon"
        const r = rangeOf(a, withMer(nx2, p));
        pushTime({ ...r, label: `${fmtMin(r.a)} – ${fmtMin(r.b)}` });
        return 3 + (p ? 1 : 0);
      }
      if (isRangeSep(nx) && nx2 && ['late', 'allday', 'onwards'].includes(nx2.t)) {  // "6 till late", "6 - whenever"
        const s = resolve(a, { prefix: 'after' });
        pushTime({ a: s, b: null, label: `after ${fmtMin(s)}` });
        return 3;
      }
      const p = merPart(i + 1);  // "7 in the evening", "after 9 in the morning"
      const n = withMer(a, p), used = p ? 1 : 0, after = toks[i + 1 + used], after2 = toks[i + 2 + used];
      if ((after && after.t === 'onwards') || prefix === 'after') {
        const s = resolve(n, { prefix: 'after' });
        pushTime({ a: s, b: null, label: `after ${fmtMin(s)}` });
        return 1 + used + (after && after.t === 'onwards' ? 1 : 0);
      }
      if (after && after.t === 'or' && after2 && after2.t === 'onwards') {  // "6 or later"
        const s = resolve(n, { prefix: 'after' });
        pushTime({ a: s, b: null, label: `after ${fmtMin(s)}` });
        return 3 + used;
      }
      if (prefix === 'before' || prefix === 'until') {
        const lastT = cur.times[cur.times.length - 1];
        const e = resolve(n, { isEnd: true, after: lastT && lastT.a != null && lastT.b == null ? lastT.a : null });
        pushTime({ a: null, b: e, label: `before ${fmtMin(e)}` });
        return 1 + used;
      }
      const s = resolve(n);
      const e = Math.min(1440, s + Math.max(ctx.durationMin || 60, slotMin));
      pushTime({ a: s, b: e, label: `${fmtMin(s)} – ${fmtMin(e)}` });
      return 1 + used;
    }

    function partRange(name) {
      let [a, b] = (PART[name] || PART_AFTER_ONLY[name]);
      if (pendingMod === 'early') b = a + (b - a) / 2;
      if (pendingMod === 'late') a = a + (b - a) / 2;
      return [a, b];
    }
    const partLabel = (name) => (pendingMod ? `${pendingMod} ` : '') + (PART_NAME[name] || name);

    // --- dates
    // One date or span starting at token i. Returns {iso, label, n} for a date, {from, to, label, n} for a span.
    function readOneDate(i, opt = {}) {
      const x = toks[i], nx = toks[i + 1], nx2 = toks[i + 2];
      if (!x) return null;
      const one = (iso, n, label) => iso && { iso, n, label: label || shortDate(iso), mo: +iso.slice(5, 7) };
      const spanOf = (from, to, n, label) => from && to && { from, to, n, label: `${label} (${spanLabel(from, to)})` };
      const dayNum = (t) => t && (t.t === 'ord' ? t.d : isPlainNum(t) ? t.h : null);
      const thisNext = x.t === 'next' ? 'Next' : 'This';
      switch (x.t) {
        case 'month': {
          const d = dayNum(nx);
          if (d) return one(nearDate(x.mo, d), 2);
          if (x.raw === 'may' || x.raw === 'march') return null;  // probably the verb
          const iso = nearest((y) => ymd(y, x.mo, 1));
          const end = monthEnd(+iso.slice(0, 4), x.mo);
          if (end < first || iso > last) return null;  // a month the event doesn't touch: ignore it
          return { from: iso, to: end, n: 1, label: monthName(x.mo) };
        }
        case 'ord': case 'num': {
          if (x.t === 'num' && !isPlainNum(x)) return null;
          const d = x.t === 'ord' ? x.d : x.h;
          if (nx && nx.t === 'month') return one(nearDate(nx.mo, d), 2);
          if (x.t === 'num' && nx && nx.t === 'slash' && isPlainNum(nx2)) {
            // 12/18 — month/day or day/month, whichever is one of the event's dates
            const md = x.h <= 12 ? nearDate(x.h, nx2.h) : null, dm = nx2.h <= 12 ? nearDate(nx2.h, x.h) : null;
            const inGrid = (iso) => !!iso && dates.includes(iso);
            const usFirst = /^en-US|^en-CA|^fil/.test(typeof navigator !== 'undefined' ? navigator.language : 'en-US');
            const iso = inGrid(md) && !inGrid(dm) ? md : inGrid(dm) && !inGrid(md) ? dm : usFirst ? md || dm : dm || md;
            return one(iso, 3);
          }
          if (opt.mo) return one(nearDate(opt.mo, d), 1);  // the end of "Dec 18-22"
          if (x.t === 'ord') return one(dayInMonth(d), 1);
          return null;
        }
        case 'hol': {
          const iso = x.key === 'thanksgiving' ? nearest((y) => nthWeekday(y, 11, 4, 4)) : nearDate(x.mo, x.d);
          return one(iso, 1, `${x.name} (${shortDate(iso)})`);
        }
        case 'rel': {
          const iso = addDays(today, x.add);
          return one(iso, 1, `${['Today', 'Tomorrow', 'Day after tomorrow'][x.add]} (${shortDate(iso)})`);
        }
        case 'this': case 'next': {
          if (nx && (nx.t === 'this' || nx.t === 'next')) {  // "this coming Saturday"
            const r = readOneDate(i + 1, opt);
            return r && { ...r, n: r.n + 1 };
          }
          const base = addDays(weekMon(today), x.t === 'next' ? 7 : 0);
          if (nx && nx.t === 'day' && nx.weekend) return spanOf(addDays(base, 5), addDays(base, 6), 2, `${thisNext} weekend`);
          if (nx && nx.t === 'day' && nx.days.length === 1) {
            const from = x.t === 'next' ? base : today;
            const iso = addDays(from, (nx.days[0] - WD(from) + 7) % 7);
            // "this Friday and Saturday", "this Fri/Sat", "next Fri-Sun": the word covers every day in the list,
            // each the first one on or after the day before it (a plural, "and Saturdays", means every Saturday).
            const list = [iso];
            let j = i + 2;
            const nextDay = (t) => t && t.t === 'day' && t.days.length === 1 && !t.weekend && !/days$/.test(t.raw);
            for (;;) {
              const sep = toks[j], d = toks[j + 1];
              if (!sep || !['and', 'or', 'comma', 'slash', 'to'].includes(sep.t) || !nextDay(d)) break;
              const prev = list[list.length - 1];
              const to = addDays(prev, ((d.days[0] - WD(prev) + 6) % 7) + 1);
              if (sep.t === 'to') for (let k = addDays(prev, 1); k <= to; k = addDays(k, 1)) list.push(k);
              else list.push(to);
              j += 2;
            }
            if (list.length > 1) return { list, n: j - i, label: list.map(dateLabel).join(', ') };
            return one(iso, 2, dateLabel(iso));
          }
          if (nx && nx.t === 'weekword') return spanOf(base, addDays(base, 6), 2, `${thisNext} week`);
          if (nx && nx.t === 'monthword') {
            let y = +today.slice(0, 4), mo = +today.slice(5, 7) + (x.t === 'next' ? 1 : 0);
            if (mo > 12) { mo = 1; y++; }
            return spanOf(ymd(y, mo, 1), monthEnd(y, mo), 2, `${thisNext} month`);
          }
          return null;
        }
        case 'weekrel': {
          const base = addDays(weekMon(today), 7 * x.add);
          return spanOf(base, addDays(base, 6), 1, 'Week after next');
        }
        case 'rest': {  // "rest of the week", "later this week", "rest of the month"
          let j = i + 1;
          if (toks[j] && toks[j].t === 'this') j++;
          const u = toks[j], from = addDays(today, x.skipToday ? 1 : 0);
          if (u && u.t === 'weekword') return spanOf(from, addDays(weekMon(today), 6), j - i + 1, x.skipToday ? 'Later this week' : 'Rest of the week');
          if (u && u.t === 'monthword') return spanOf(from, monthEnd(+today.slice(0, 4), +today.slice(5, 7)), j - i + 1, 'Rest of the month');
          return null;
        }
        case 'early': case 'late': case 'edge': {  // "early next week", "end of the week", "start of next month"
          const which = x.t === 'edge' ? x.which : x.t;
          let j = i + 1, add = 0;
          if (toks[j] && toks[j].t === 'this') j++;
          else if (toks[j] && toks[j].t === 'next') { add = 1; j++; }
          const u = toks[j], n = j - i + 1;
          const word = `${which === 'early' ? (x.t === 'edge' ? 'Start of' : 'Early') : (x.t === 'edge' ? 'End of' : 'Late')} ${add ? 'next' : 'this'}`;
          if (u && u.t === 'weekword') {
            const base = addDays(weekMon(today), 7 * add);
            return which === 'early' ? spanOf(base, addDays(base, 2), n, `${word} week`) : spanOf(addDays(base, 3), addDays(base, 6), n, `${word} week`);
          }
          if (u && u.t === 'monthword') {
            let y = +today.slice(0, 4), mo = +today.slice(5, 7) + add;
            if (mo > 12) { mo = 1; y++; }
            const end = monthEnd(y, mo);
            return which === 'early' ? spanOf(ymd(y, mo, 1), ymd(y, mo, 7), n, `${word} month`) : spanOf(addDays(end, -6), end, n, `${word} month`);
          }
          return null;
        }
        case 'weekword': {  // "the week of Dec 14", "week 2"
          const r = readOneDate(i + 1);
          if (r && r.iso) { const mon = weekMon(r.iso); return { from: mon, to: addDays(mon, 6), n: 1 + r.n, label: `Week of ${spanLabel(mon, addDays(mon, 6))}` }; }
          if (isPlainNum(nx) && nx.h <= 8) return eventWeek(nx.h, 2, `Week ${nx.h}`);
          return null;
        }
        default:
          return null;
      }
    }
    // The event's own weeks: week 1 is its first 7 days.
    function eventWeek(n, used, word) {
      let from, to;
      if (n < 0) { to = last; from = addDays(last, -6) < first ? first : addDays(last, -6); }
      else { from = addDays(first, 7 * (n - 1)); to = addDays(from, 6) > last ? last : addDays(from, 6); }
      if (from > last) return { from, to: addDays(from, 6), n: used, label: word };
      return { from, to, n: used, label: `${word} (${spanLabel(from, to)})` };
    }

    // A date, span ("Dec 18-22", "next week") or list ("first Monday of the month") at token i.
    function readDateAt(i, opt = {}) {
      const x = toks[i], nx = toks[i + 1];
      if (!x) return null;
      // "first Monday", "2nd Tuesday of the month", "last Friday", "second week"
      if ((x.t === 'nth' || (x.t === 'ord' && x.d <= 5)) && nx && (nx.t === 'weekword' || (nx.t === 'day' && nx.days.length === 1 && !nx.weekend))) {
        const n = x.t === 'nth' ? x.n : x.d, ordWord = ORD_WORD[n];
        let j = i + 2, scope = null;
        const sc = toks[j];
        if (sc && sc.t === 'monthword') { scope = eventMonths(); j++; }
        else if (sc && sc.t === 'month' && !(toks[j + 1] && (toks[j + 1].t === 'ord' || isPlainNum(toks[j + 1])))) {
          const iso = nearest((y) => ymd(y, sc.mo, 1));
          scope = [[+iso.slice(0, 4), sc.mo]];
          j++;
        }
        if (nx.t === 'weekword') {
          if (!scope) return { kind: 'span', ...eventWeek(n, 2, `${ordWord} week`) };
          const [y, mo] = scope[0], end = monthEnd(y, mo);
          const from = n < 0 ? addDays(end, -6) : ymd(y, mo, 1 + 7 * (n - 1)) || end;
          const to = n < 0 ? end : addDays(from, 6) > end ? end : addDays(from, 6);
          return { kind: 'span', from, to, n: j - i, label: `${ordWord} week of ${monthName(mo)} (${spanLabel(from, to)})` };
        }
        const wd = nx.days[0];
        let list;
        if (scope) list = scope.map(([y, mo]) => nthWeekday(y, mo, wd, n)).filter(Boolean);
        else {
          const all = dates.filter((iso) => WD(iso) === wd);
          list = [n < 0 ? all[all.length - 1] : all[n - 1]].filter(Boolean);
        }
        const label = `${ordWord} ${WEEKDAY_LONG[wd]}${scope ? ' of the month' : ''}`;
        return { kind: 'list', list, n: j - i, label: list.length === 1 && !scope ? `${label} (${shortDate(list[0])})` : label, show: !!scope };
      }
      const one = readOneDate(i);
      if (!one) return null;
      if (one.list) return { kind: 'list', ...one };
      if (!one.iso) return { kind: 'span', ...one };
      // "Dec 18-22", "Dec 28 - Jan 3", "the 18th to the 22nd", "between the 18th and 20th"
      const sep = toks[i + one.n];
      if (sep && (isRangeSep(sep) || (opt.between && sep.t === 'and'))) {
        const two = readOneDate(i + one.n + 1, { mo: one.mo });
        if (two && two.iso && two.iso > one.iso && DN(two.iso) - DN(one.iso) < 120) {
          return { kind: 'span', from: one.iso, to: two.iso, n: one.n + 1 + two.n, label: spanLabel(one.iso, two.iso), explicit: true };
        }
      }
      // "Dec 18 (Friday)": the weekday just confirms it
      const after = toks[i + one.n];
      if (after && after.t === 'day' && after.days.length === 1 && after.days[0] === WD(one.iso)) one.n += 1;
      return { kind: 'date', ...one };
    }

    // Use a date reading that starts at token `at`. Returns the index of its last token.
    function takeDate(dt, at) {
      if (dt.kind === 'span') pushRange(dt.from, dt.to, dt.label);
      else if (dt.kind === 'list') pushDays({ dates: dt.list, label: dt.label, show: dt.show });
      else pushDays({ dates: [dt.iso], label: dt.label });
      const end = at + dt.n - 1;
      dateList = dt.kind === 'date' ? { mo: dt.mo, d: +dt.iso.slice(8), idx: end, chain: false } : null;
      return end;
    }
    // "after Christmas", "from next week", "until the 20th", "before Dec 18"
    function takeBound(x, dt, at) {
      if (x.t === 'at' || x.t === 'between' || dt.explicit || dt.kind === 'list') return takeDate(dt, at);
      const from = dt.kind === 'date' ? dt.iso : dt.from, to = dt.kind === 'date' ? dt.iso : dt.to;
      if (x.t === 'after') pushBound(['after', 'past'].includes(x.raw) ? addDays(to, 1) : from, null);
      else {
        const exclusive = x.raw === 'before' || (x.t === 'until' && dt.kind === 'span');
        pushBound(null, exclusive ? addDays(from, -1) : to);
      }
      dateList = null;
      return at + dt.n - 1;
    }

    for (let i = 0; i < toks.length; i++) {
      const x = toks[i], nx = toks[i + 1], nx2 = toks[i + 2];
      if (x.t !== 'early' && x.t !== 'late' && x.t !== 'part') pendingMod = null;
      timeAt = i;
      switch (x.t) {
        case 'day': {
          // "Monday Dec 14", "Fri the 18th": the date says which one
          if (x.days.length === 1 && !x.weekend) {
            const comma = nx && nx.t === 'comma';
            const dt = readDateAt(i + (comma ? 2 : 1));
            if (dt && dt.kind === 'date' && (!comma || WD(dt.iso) === x.days[0])) {
              if (WD(dt.iso) !== x.days[0]) warnings.push(`${shortDate(dt.iso)} is a ${WEEKDAY_LONG[WD(dt.iso)]}`);
              i = takeDate({ ...dt, label: dateLabel(dt.iso) }, i + (comma ? 2 : 1));
              break;
            }
          }
          if (isRangeSep(nx) && nx2 && nx2.t === 'day' && nx2.days.length === 1 && x.days.length === 1) {
            const sp = [];
            for (let d = x.days[0]; ; d = (d + 1) % 7) { sp.push(d); if (d === nx2.days[0] || sp.length > 7) break; }
            pushDays({ days: sp, label: `${WEEKDAY_SHORT[sp[0]]}–${WEEKDAY_SHORT[sp[sp.length - 1]]}` });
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
        case 'tonight': {
          pushDays({ dates: [today], label: `Tonight (${shortDate(today)})` });
          pushTime({ a: PART.evening[0], b: PART.evening[1], label: `evening (${fmtMin(PART.evening[0])} – ${fmtMin(PART.evening[1])})` });
          break;
        }
        case 'rel': case 'month': case 'ord': case 'hol': case 'this': case 'next':
        case 'weekrel': case 'rest': case 'nth': case 'weekword': case 'edge': {
          const dt = readDateAt(i);
          if (dt) i = takeDate(dt, i);
          break;
        }
        case 'early': case 'late': {
          const dt = readDateAt(i);
          if (dt) i = takeDate(dt, i);
          else pendingMod = x.t;
          break;
        }
        case 'num': {
          const dt = readDateAt(i);
          if (dt) { i = takeDate(dt, i); break; }
          // "Dec 14, 15 and 16": a bare number continuing a list of dates
          let k = i - 1;
          while (k >= 0 && (toks[k].t === 'comma' || toks[k].t === 'and')) k--;
          if (dateList && k === dateList.idx && k < i - 1 && isPlainNum(x) && x.h > dateList.d && !isRangeSep(nx) && !merPart(i + 1) &&
            (dateList.chain || x.h > 12 || (nx && ['ord', 'comma', 'and'].includes(nx.t)))) {
            const iso = nearDate(dateList.mo, x.h);
            if (iso) {
              pushDays({ dates: [iso], label: shortDate(iso) });
              dateList = { mo: dateList.mo, d: x.h, idx: i, chain: true };
              break;
            }
          }
          i += readTime(i, null) - 1;
          break;
        }
        case 'every': {
          if (x.unit === 'week' || (nx && nx.t === 'weekword')) {
            setEvery({ n: x.n, unit: 'week' }, `every ${EVERY_WORD[x.n]} week`);
            if (nx && nx.t === 'weekword') i++;
          } else if (nx && nx.t === 'dayword') {
            setEvery({ n: x.n, unit: 'day' }, `every ${EVERY_WORD[x.n]} day`);
            i++;
          } else pendingEvery = { n: x.n };
          break;
        }
        case 'same': {  // "Monday 6-9, same Tuesday"
          const src = cur.times.length ? cur : [...clauses].reverse().find((c) => c.times.length);
          if (src) {
            const times = src.times.map((t) => ({ ...t }));
            startClause(src.neg);
            cur.times = times;
            cur.timeFirst = true;
            cur.first = cur.last = 'T';
          }
          break;
        }
        case 'after': case 'before': case 'until': case 'at': case 'between': case 'to': {
          if (x.t === 'to' && x.dash) break;
          let j = i + 1;
          if (x.t === 'after' && toks[j] && toks[j].t === 'at') j++;  // "starting at 6"
          const dt = readDateAt(j, { between: x.t === 'between' });
          if (dt) {
            // a bare "to" ("happy to do Dec 18") only ends a range that "from" started
            const openRange = cur.ranges.length && cur.ranges[cur.ranges.length - 1][1] == null;
            if (x.t !== 'to' || x.raw !== 'to' || openRange) { i = takeBound(x, dt, j); break; }
            break;
          }
          if (x.t === 'to') break;
          if (isNum(toks[j])) { i = j + readTime(j, x.t) - 1; break; }
          // "between Monday and Thursday"
          if (x.t === 'between' && nx && nx.t === 'day' && nx2 && nx2.t === 'and' && toks[i + 3] && toks[i + 3].t === 'day') {
            const sp = [];
            for (let d = nx.days[0]; ; d = (d + 1) % 7) { sp.push(d); if (d === toks[i + 3].days[0] || sp.length > 7) break; }
            pushDays({ days: sp, label: `${WEEKDAY_SHORT[sp[0]]}–${WEEKDAY_SHORT[sp[sp.length - 1]]}` });
            i += 3;
            break;
          }
          const p = toks[j];
          if (p && p.t === 'part') {
            const [a, b] = partRange(p.name), name = PART_NAME[p.name] || p.name;
            if (x.t === 'after') pushTime({ a: b, b: null, label: `after ${name}` });
            else if (x.t === 'before' || x.t === 'until') pushTime({ a: null, b: a, label: `before ${name}` });
            else pushTime({ a, b, label: name });
            i = j;
          }
          break;
        }
        case 'part':
          if (x.afterOnly) break;  // "work" on its own is not a time
          {
            const [a, b] = partRange(x.name);
            pushTime({ a, b, label: `${partLabel(x.name)} (${fmtMin(a)} – ${fmtMin(b)})` });
          }
          pendingMod = null;
          break;
        case 'neg': {
          // After what it negates ("Monday is out", "Tuesdays I can't", "weekends don't work")…
          let j = i + 1;
          while (toks[j] && toks[j].t === 'reset' && toks[j].soft) j++;
          const nt = toks[j];
          const endish = !nt || ['comma', 'reset', 'and', 'or', 'neg'].includes(nt.t);
          if (!x.pre && (x.post || endish) && !cur.neg && hasAny(cur)) {
            cur.neg = true;
            if (x.work && !cur.times.length) cur.defaultTime = WORK;
            startClause(false);
            i = j - 1;
            break;
          }
          // …or before it ("not Monday", "except Friday", "I work Mondays")
          if (!cur.neg || hasAny(cur)) startClause(true);
          if (x.work) cur.defaultTime = WORK;
          break;
        }
        case 'reset': {
          const pv = toks[i - 1];
          if (x.raw === 'but' && pv && (pv.t === 'allday' || pv.t === 'alldays')) { startClause(true); break; }  // "any day but Sunday"
          if (x.soft && pv && pv.t === 'neg') break;  // "not free Monday"
          if (cur.neg || hasAny(cur)) startClause(false);
          break;
        }
        case 'comma': {
          // "not next week, Friday's out": a part with its own "is out" stands alone
          for (let j = i + 1; j < toks.length && toks[j].t !== 'comma' && toks[j].t !== 'reset'; j++) {
            const t = toks[j];
            if (t.t !== 'neg' || t.pre) continue;
            const after = toks[j + 1];
            if (t.post || !after || ['comma', 'reset', 'and', 'or'].includes(after.t)) { if (hasAny(cur)) startClause(false); }
            break;
          }
          break;
        }
        case 'unknown':
          unknown.push(x.raw);
          break;
        default:
          break;  // and, or, to, comma, onwards, slash, a lone "this"/"week"/"last"…
      }
      if (pushedTime) { lastTimeEnd = i; pushedTime = false; }
    }
    flush();

    // --- turn clauses into grid slots
    function matchCols(c) {
      let cols = grid.days.filter(({ date }) => {
        if (hasD(c) && !c.days.has(WD(date)) && !c.dates.has(date)) return false;
        if (c.ranges.length && !c.ranges.some(([a, b]) => (a == null || date >= a) && (b == null || date <= b))) return false;
        return true;
      });
      if (c.every && cols.length) {
        // "every other Monday": count from the first one still to come
        const anchor = (cols.find((d) => d.date >= today) || cols[0]).date, n = c.every.n;
        const step = (date) => (c.every.unit === 'day' ? DN(date) - DN(anchor) : weekIdx(date) - weekIdx(anchor));
        cols = cols.filter(({ date }) => ((step(date) % n) + n) % n === 0);
      }
      return cols;
    }
    function timesOf(c) {
      let ts = c.times.length ? c.times : c.defaultTime ? [c.defaultTime] : [];
      if (ts.length > 1 && ts.some((t) => t.a != null || t.b != null)) ts = ts.filter((t) => t.a != null || t.b != null);  // "anytime after 6"
      return ts;
    }
    const slotsFor = (c) => {
      const ranges = timesOf(c).length ? timesOf(c) : [{ a: null, b: null }];
      const out = [];
      for (const d of matchCols(c)) {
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

    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
    const whenRaw = (c) => [...c.dayLabels, ...c.rangeLabels, c.everyLabel].filter(Boolean).join(', ');
    const whenOf = (c) => cap(whenRaw(c));
    // Dates no event day matches ("Sunday" when the event is Mon–Fri, "next week" after it ends).
    clauses.forEach((c) => {
      if (hasWhen(c) && !matchCols(c).length) {
        const many = c.days.size > 1 || c.dates.size > 1;
        warnings.push(`${whenOf(c)} ${many ? "aren't" : "isn't"} in this event's dates`);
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
      const ts = timesOf(c);
      const times = ts.length ? ts.map((t) => (t.a == null && t.b == null ? 'all day' : t.label)).join(', ') : 'all day';
      let when = c.neg ? whenRaw(c) : whenOf(c);  // the page shows "Not next week"
      if (c.show && when) {
        // spell out which dates "every other Monday" / "Mondays next week" picked
        const ds = matchCols(c).map((d) => d.date);
        if (ds.length) when = when.replace(/ \([^)]*\)/g, '');
        if (ds.length) when += ` (${ds.length <= 5 ? ds.map(shortDate).join(', ') : `${ds.slice(0, 4).map(shortDate).join(', ')} +${ds.length - 4} more`})`;
      }
      if (!when) return { neg: c.neg, text: c.neg ? times : `Every day · ${times}` };
      return { neg: c.neg, text: ts.length ? `${when} · ${times}` : when + (c.neg ? '' : ' · all day') };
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
