// Date and time wording. Everything is shown in the event's time zone (plus "your time" when the
// viewer is somewhere else). Avoids Intl features Hermes lacks (formatRange).

export const viewerTz: string = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

const cache = new Map<string, Intl.DateTimeFormat>();
// Text people read uses their locale. Values the code parses back (hour, minute, today's date)
// use a fixed Latin-digit Gregorian locale, so Arabic/Persian digits or other calendars can't break them.
const MACHINE = 'en-US-u-nu-latn-ca-gregory';
function fmtIn(tz: string, opts: Intl.DateTimeFormatOptions, locale?: string) {
  const key = (locale || '') + tz + JSON.stringify(opts);
  let f = cache.get(key);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat(locale, { timeZone: tz, ...opts });
    } catch {
      f = new Intl.DateTimeFormat(locale ? 'en-US' : undefined, { timeZone: tz, ...opts });
    }
    cache.set(key, f);
  }
  return f;
}
const d = (s: number) => new Date(s * 1000);
export const fmtPart = (s: number, tz: string, opts: Intl.DateTimeFormatOptions) => fmtIn(tz, opts).format(d(s));

/** Hour and minute of a timestamp in a zone. */
function hm(s: number, tz: string) {
  const m = fmtIn(tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, MACHINE).format(d(s)).match(/(\d+)\D+(\d+)/);
  return m ? { h: Number(m[1]) % 24, m: Number(m[2]) } : { h: 0, m: 0 };
}

// "6 PM", "6:30 PM": no ":00" noise.
const hasMinutes = (s: number, tz: string) => hm(s, tz).m !== 0;
const timeOpts = (ts: number[], tz: string): Intl.DateTimeFormatOptions =>
  ts.some((t) => hasMinutes(t, tz)) ? { hour: 'numeric', minute: '2-digit' } : { hour: 'numeric' };

export const fmtTime = (s: number, tz: string) => fmtPart(s, tz, timeOpts([s], tz));

/** "6 – 8 PM", "6:30 – 8 PM", "11 AM – 1 PM", "10 PM – 12 AM". */
export function fmtHours(a: number, b: number, tz: string) {
  const f = fmtIn(tz, timeOpts([a, b], tz));
  const A = f.format(d(a));
  const B = f.format(d(b));
  // Share the AM/PM marker when both ends have the same one (English-style 12-hour clocks).
  const mer = /\s?([AaPp]\.?\s?[Mm]\.?)$/;
  const ma = A.match(mer), mb = B.match(mer);
  const out = ma && mb && ma[1].toUpperCase() === mb[1].toUpperCase() ? `${A.replace(mer, '')} – ${B}` : `${A} – ${B}`;
  // Keep a time range on one line: "7 – 9 PM", never "7 – 9 / PM".
  return out.replace(/[ \u2009\u202f]/g, '\u00a0');
}

export const fmtDayLong = (s: number, tz: string) => fmtPart(s, tz, { weekday: 'long', month: 'long', day: 'numeric' });
export const fmtDayShort = (s: number, tz: string) => fmtPart(s, tz, { weekday: 'short', month: 'short', day: 'numeric' });
export const fmtRange = (a: number, b: number, tz: string, long = false) =>
  `${long ? fmtDayLong(a, tz) : fmtDayShort(a, tz)} · ${fmtHours(a, b, tz)}`;

/** For friends in another time zone: "9 – 11 PM your time" ("Sat 1 – 3 AM your time" if the day differs). */
export function yourTime(a: number, b: number, tz: string): string {
  if (!viewerTz || viewerTz === tz) return '';
  const hours = fmtHours(a, b, viewerTz);
  if (hours === fmtHours(a, b, tz)) return '';
  const day = (z: string) => fmtPart(a, z, { weekday: 'short' });
  return `${day(viewerTz) !== day(tz) ? `${day(viewerTz)} ` : ''}${hours} your time`;
}

export const city = (z: string) => z.split('/').pop()!.replace(/_/g, ' ');

export function durationLabel(m: number) {
  const h = Math.floor(m / 60), r = m % 60;
  return [h && `${h} h`, r && `${r} min`].filter(Boolean).join(' ');
}
/** For chips: "1½ h" style is only on the create page; elsewhere "1 h 30 min". */
export const durLabel = (m: number) => {
  const h = Math.floor(m / 60), r = m % 60;
  return h ? `${h} h${r ? ' 30 min' : ''}` : '30 min';
};

export const hoursLabel = (slots: number) => {
  const h = slots / 2;
  return h === 1 ? '1 hour' : `${h} hours`;
};

export const hourLabel = (h: number) =>
  h === 0 || h === 24 ? 'Midnight' : h === 12 ? 'Noon' : `${h % 12} ${h < 12 ? 'AM' : 'PM'}`;

/** Row label for a minute-of-day ("6 PM"), in the viewer's locale style. */
export const minuteLabel = (min: number) => {
  const h = Math.floor(min / 60) % 24;
  return new Date(Date.UTC(2000, 0, 1, h)).toLocaleTimeString(undefined, { hour: 'numeric', timeZone: 'UTC' });
};

/** "Thu", "11", "Dec" for a YYYY-MM-DD date. */
export function dayParts(iso: string) {
  const dt = new Date(`${iso}T12:00:00Z`);
  return {
    dow: dt.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' }),
    num: dt.getUTCDate(),
    mon: dt.toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' }),
  };
}

export const fmtDateIso = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

export function relTime(sec: number) {
  const m = Math.round(sec / 60), h = Math.round(sec / 3600), dd = Math.round(sec / 86400);
  if (m < 60) return `${m} min`;
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'}`;
  return `${dd} days`;
}

/** Today's date (YYYY-MM-DD) in a time zone. */
export function todayIn(tz: string) {
  const m = fmtIn(tz, { year: 'numeric', month: '2-digit', day: '2-digit' }, MACHINE).format(new Date()).match(/(\d+)\D+(\d+)\D+(\d+)/);
  return m ? `${m[3]}-${m[1]}-${m[2]}` : iso(new Date());
}

export const nowSec = () => Math.floor(Date.now() / 1000);

// Local calendar dates (the organizer's device clock).
export const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
export const addDays = (x: Date, n: number) => new Date(x.getFullYear(), x.getMonth(), x.getDate() + n);
export const parseIso = (s: string) => {
  const [y, m, dd] = s.split('-').map(Number);
  return new Date(y, m - 1, dd);
};

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const s = parts.length > 1 ? parts[0][0] + parts[1][0] : [...(parts[0] || '?')].slice(0, 2).join('');
  return s.toLocaleUpperCase();
}

export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
