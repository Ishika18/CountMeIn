// Count Me In: scheduling rules and API actions (a port of the Python server.py).
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { DateTime } from 'luxon';
import type { Db } from './db';
import { sendLockedInEmails, emailConfigured } from './email';

export const SLOT_MIN = 30; // grid granularity
export const SLOT_SEC = SLOT_MIN * 60;
export const MAX_DAYS = 31;
export const MAX_SUGGESTIONS = 5;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface EventRow {
  id: string;
  admin_token: string;
  title: string;
  organizer: string;
  organizer_email: string;
  notes: string;
  duration_min: number;
  start_date: string;
  end_date: string;
  day_start: number;
  day_end: number;
  tz: string;
  final_start: number | null;
  respond_by: number | null;
  notified_start: number | null;
  notify_count: number;
  min_stay_min: number;
}
type GridSource = Pick<EventRow, 'tz' | 'start_date' | 'end_date' | 'day_start' | 'day_end'>;
export interface Grid { minutes: number[]; days: { date: string; slots: (number | null)[] }[] }
interface Person { name: string; slots: number[] }

export const nowTs = () => Math.floor(Date.now() / 1000);
const num = (v: unknown) => (v == null ? null : Number(v));

function rowToEvent(r: Record<string, any>): EventRow {
  return {
    ...(r as EventRow),
    duration_min: Number(r.duration_min),
    day_start: Number(r.day_start),
    day_end: Number(r.day_end),
    final_start: num(r.final_start),
    respond_by: num(r.respond_by),
    notified_start: num(r.notified_start),
    notify_count: Number(r.notify_count || 0),
    min_stay_min: Number(r.min_stay_min || 0),
  };
}

export async function getEvent(db: Db, id: string): Promise<EventRow> {
  const { rows } = await db.query('SELECT * FROM events WHERE id = $1', [id]);
  if (!rows.length) throw new ApiError(404, "This event doesn't exist (check the link).");
  return rowToEvent(rows[0]);
}

async function getResponses(db: Db, id: string): Promise<Person[]> {
  const { rows } = await db.query('SELECT name, slots FROM responses WHERE event_id = $1 ORDER BY updated_at', [id]);
  return rows.map((r) => ({ name: r.name, slots: (typeof r.slots === 'string' ? JSON.parse(r.slots) : r.slots).map(Number) }));
}

// ---------------------------------------------------------------- scheduling logic

/** Rows = 30-min times of day, columns = days. Each cell is a unix timestamp
 *  (or null when that local time doesn't exist, e.g. a daylight-saving jump). */
export function buildGrid(ev: GridSource): Grid {
  const minutes: number[] = [];
  for (let m = ev.day_start * 60; m < ev.day_end * 60; m += SLOT_MIN) minutes.push(m);
  const days: Grid['days'] = [];
  let d = DateTime.fromISO(ev.start_date, { zone: ev.tz });
  const last = DateTime.fromISO(ev.end_date, { zone: ev.tz });
  while (d.toISODate()! <= last.toISODate()!) {
    const slots = minutes.map((m) => {
      const hour = Math.floor(m / 60), minute = m % 60;
      const local = DateTime.fromObject({ year: d.year, month: d.month, day: d.day, hour, minute }, { zone: ev.tz });
      const exists = local.isValid && local.hour === hour && local.minute === minute && local.day === d.day;
      return exists ? Math.round(local.toSeconds()) : null;
    });
    days.push({ date: d.toISODate()!, slots });
    d = d.plus({ days: 1 });
  }
  return { minutes, days };
}

const validSlots = (grid: Grid) => new Set(grid.days.flatMap((d) => d.slots).filter((s): s is number => s != null));
const blockFor = (start: number, durationMin: number) =>
  Array.from({ length: Math.floor(durationMin / SLOT_MIN) }, (_, i) => start + i * SLOT_SEC);

export interface PartStay { name: string; start: number; end: number }
export interface Attendance { count: number; full: number; total: number; free: string[]; busy: string[]; part: PartStay[] }
export interface Suggestion extends Attendance { start: number; end: number }

/** [start, end) of the longest stretch of `block` that someone is free for, or null. */
function longestRun(block: number[], slots: Set<number>): [number, number] | null {
  let best: [number, number] | null = null;
  let runStart: number | null = null;
  for (const s of block) {
    if (!slots.has(s)) { runStart = null; continue; }
    if (runStart == null) runStart = s;
    if (!best || s + SLOT_SEC - runStart > best[1] - best[0]) best = [runStart, s + SLOT_SEC];
  }
  return best;
}

/** Who can come to the option starting at `start`. Everyone free for the whole time can come.
 *  In a drop-in event (min_stay_min > 0), so can anyone free for at least min_stay_min in one
 *  stretch. `part` lists everyone free for only part of it (counted or not), with their longest stretch. */
export function attendance(ev: Pick<EventRow, 'duration_min' | 'min_stay_min'>, start: number, people: (readonly [string, Set<number>])[]): Attendance {
  const block = blockFor(start, ev.duration_min);
  const minStay = ev.min_stay_min || 0;
  const free: string[] = [], busy: string[] = [], part: PartStay[] = [];
  let full = 0;
  for (const [name, slots] of people) {
    const run = longestRun(block, slots);
    const whole = !!run && run[0] === block[0] && run[1] === block[block.length - 1] + SLOT_SEC;
    if (run && !whole) part.push({ name, start: run[0], end: run[1] });
    if (whole) full++;
    if (whole || (minStay && run && run[1] - run[0] >= minStay * 60)) free.push(name);
    else busy.push(name);
  }
  return { count: free.length, full, total: people.length, free, busy, part };
}

/** Rank every possible start time by how many people can come (free for the whole duration, or in
 *  a drop-in event for at least the minimum stay). Ties go to the option more people can stay the
 *  whole time for, then the one more people can come to part of, then the earliest.
 *  Return the top non-overlapping options. */
export function findBestTimes(ev: EventRow, grid: Grid, responses: Person[], limit = MAX_SUGGESTIONS): Suggestion[] {
  const valid = validSlots(grid);
  const people = responses.map((r) => [r.name, new Set(r.slots)] as const);
  if (!people.length) return [];
  const now = nowTs();
  const candidates: { key: number[]; start: number; a: Attendance }[] = [];
  for (const start of [...valid].sort((a, b) => a - b)) {
    if (start <= now) continue; // already started or passed: not a usable option
    if (!blockFor(start, ev.duration_min).every((s) => valid.has(s))) continue; // would run past the end of the day's window
    const a = attendance(ev, start, people);
    if (!a.count) continue;
    const partSec = a.part.reduce((sum, p) => sum + p.end - p.start, 0);
    candidates.push({ key: [-a.count, -a.full, -a.part.length, -partSec, start], start, a });
  }
  candidates.sort((x, y) => {
    for (let i = 0; i < x.key.length; i++) if (x.key[i] !== y.key[i]) return x.key[i] - y.key[i];
    return 0;
  });
  const picked: Suggestion[] = [];
  const durationSec = ev.duration_min * 60;
  for (const { start, a } of candidates) {
    if (picked.some((p) => Math.abs(start - p.start) < durationSec)) continue; // overlaps one already picked
    picked.push({ start, end: start + durationSec, ...a });
    if (picked.length >= limit) break;
  }
  return picked;
}

function parseTs(value: unknown, what = 'time'): number {
  const n = toInt(value);
  if (n == null) throw new ApiError(400, `Invalid ${what}.`);
  return n;
}

/** Python-style int(): whole numbers, numeric strings and floats (truncated); anything else → null. */
function toInt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && /^\s*[-+]?\d+\s*$/.test(v)) return parseInt(v, 10);
  return null;
}

function checkBlock(ev: EventRow, start: number, allowPast = false) {
  if (!allowPast && start <= nowTs()) throw new ApiError(400, 'That time has already passed.');
  const valid = validSlots(buildGrid(ev));
  if (!blockFor(start, ev.duration_min).every((s) => valid.has(s))) {
    throw new ApiError(400, "That time isn't inside the event's window.");
  }
}

function eventLastEnd(ev: GridSource): number {
  const all = [...validSlots(buildGrid(ev))];
  return Math.max(...all) + SLOT_SEC;
}

/** Why new/edited responses aren't accepted right now, or null if they are. */
function responsesClosedReason(ev: EventRow): string | null {
  if (ev.final_start != null) return 'The organizer has locked in the time, so responses are closed.';
  if (ev.respond_by != null && nowTs() >= ev.respond_by) return 'Responses closed — the deadline has passed.';
  if (nowTs() >= eventLastEnd(ev)) return "This event's dates have passed.";
  return null;
}

/** Optional respond-by timestamp: must be in the future and before the event's last possible time. */
function parseDeadline(ev: GridSource, value: unknown): number | null {
  if (value == null || value === '') return null;
  const ts = parseTs(value, 'deadline');
  if (ts <= nowTs()) throw new ApiError(400, 'The response deadline must be in the future.');
  if (ts > eventLastEnd(ev)) throw new ApiError(400, "The response deadline must be before the event's last day ends.");
  return ts;
}

// ---------------------------------------------------------------- input helpers

type Body = Record<string, unknown>;

function str(body: Body, key: string, maxLen: number, required = true): string {
  const raw = body[key];
  const val = (raw == null || raw === false || raw === '' || raw === 0 ? '' : String(raw))
    .replace(/\r\n?/g, '\n')
    // Control characters (other than newline and tab) have no business in names or notes.
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim();
  if (required && !val) throw new ApiError(400, `'${key}' is required.`);
  if (val.length > maxLen) throw new ApiError(400, `'${key}' is too long (max ${maxLen} characters).`);
  return val;
}

function email(body: Body, key: string): string {
  const val = str(body, key, 254, false);
  if (val && !EMAIL_RE.test(val)) throw new ApiError(400, "That email address doesn't look right.");
  return val;
}

function int(body: Body, key: string): number {
  const n = toInt(body[key]);
  if (n == null) throw new ApiError(400, `'${key}' must be a number.`);
  return n;
}

/** Drop-in minimum in minutes: 0 (everyone stays the whole time) or 30 min up to the event's
 *  length, in 30-min steps. Equal to the length means the same as 0. */
function minStay(body: Body, duration: number): number {
  if (!body.min_stay_min) return 0;
  const val = int(body, 'min_stay_min');
  if (val < SLOT_MIN || val % SLOT_MIN || val > duration) {
    throw new ApiError(400, "The drop-in minimum must be 30 min up to the event's length, in 30-min steps.");
  }
  return val === duration ? 0 : val;
}

function isoDate(v: unknown): string | null {
  const s = String(v ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  return DateTime.fromISO(s).isValid ? s : null;
}

function validZone(tz: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return DateTime.now().setZone(tz).isValid;
  } catch {
    return false;
  }
}

const token = (bytes: number) => randomBytes(bytes).toString('base64url');

// ---------------------------------------------------------------- API actions

export async function createEvent(db: Db, body: Body) {
  const title = str(body, 'title', 120);
  const organizer = str(body, 'organizer', 60);
  const organizerEmail = email(body, 'organizer_email');
  const notes = str(body, 'notes', 1000, false);
  const duration = int(body, 'duration_min');
  const dayStart = int(body, 'day_start');
  const dayEnd = int(body, 'day_end');
  const startDate = isoDate(body.start_date);
  const endDate = isoDate(body.end_date);
  if (!startDate || !endDate) throw new ApiError(400, 'Pick valid start and end dates.');
  let tz = String(body.tz || 'UTC');
  if (!validZone(tz)) tz = 'UTC';

  if (endDate < startDate) throw new ApiError(400, 'The end date is before the start date.');
  const days = DateTime.fromISO(endDate).diff(DateTime.fromISO(startDate), 'days').days + 1;
  if (days > MAX_DAYS) throw new ApiError(400, `Pick at most ${MAX_DAYS} days.`);
  if (!(dayStart >= 0 && dayStart <= 23 && dayEnd >= 1 && dayEnd <= 24 && dayEnd > dayStart)) {
    throw new ApiError(400, "The 'latest' hour must be after the 'earliest' hour.");
  }
  if (duration < SLOT_MIN || duration % SLOT_MIN || duration > 12 * 60) {
    throw new ApiError(400, 'Duration must be 30 min to 12 h, in 30-min steps.');
  }
  if (duration > (dayEnd - dayStart) * 60) throw new ApiError(400, 'The event is longer than the daily time window.');
  if (endDate < DateTime.now().setZone(tz).toISODate()!) throw new ApiError(400, 'Those dates are in the past.');
  const draft: GridSource = { tz, start_date: startDate, end_date: endDate, day_start: dayStart, day_end: dayEnd };
  if (eventLastEnd(draft) <= nowTs()) {
    throw new ApiError(400, "All of those times have already passed. Pick later dates or a later 'Latest end'.");
  }
  const respondBy = parseDeadline(draft, body.respond_by);
  const stay = minStay(body, duration);

  const id = token(6);
  const adminToken = token(18);
  await db.query(
    `INSERT INTO events (id, admin_token, title, organizer, organizer_email, notes, duration_min,
       start_date, end_date, day_start, day_end, tz, respond_by, min_stay_min)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [id, adminToken, title, organizer, organizerEmail, notes, duration, startDate, endDate, dayStart, dayEnd, tz, respondBy, stay],
  );
  return { id, admin_token: adminToken };
}

function isAdmin(ev: EventRow, tokenValue: string | null | undefined) {
  if (!tokenValue) return false;
  const a = Buffer.from(String(tokenValue));
  const b = Buffer.from(ev.admin_token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The event, if `tokenValue` is its organizer's; otherwise a 403 saying only the organizer can `what`. */
async function adminEvent(db: Db, id: string, tokenValue: string | null, what: string) {
  const ev = await getEvent(db, id);
  if (!isAdmin(ev, tokenValue)) throw new ApiError(403, `Only the organizer can ${what}.`);
  return ev;
}

export async function eventPayload(db: Db, id: string, adminToken: string | null) {
  const ev = await getEvent(db, id);
  const grid = buildGrid(ev);
  const responses = await getResponses(db, id);
  const admin = isAdmin(ev, adminToken);
  return {
    id: ev.id,
    title: ev.title,
    organizer: ev.organizer,
    notes: ev.notes,
    duration_min: ev.duration_min,
    min_stay_min: ev.min_stay_min,
    tz: ev.tz,
    slot_min: SLOT_MIN,
    grid,
    responses,
    suggestions: findBestTimes(ev, grid, responses),
    final: ev.final_start != null
      ? {
          start: ev.final_start, end: ev.final_start + ev.duration_min * 60,
          ...attendance(ev, ev.final_start, responses.map((r) => [r.name, new Set(r.slots)] as const)),
        }
      : null,
    respond_by: ev.respond_by,
    closed_reason: responsesClosedReason(ev),
    now: nowTs(),
    is_admin: admin,
    // Emails stay private: only the organizer sees how many people will get the email alert.
    email_alerts: admin ? { count: Math.min((await recipients(db, ev)).length, MAX_EMAIL_RECIPIENTS), sending: emailConfigured(), limit_reached: ev.notify_count >= MAX_EMAIL_ROUNDS && ev.final_start !== ev.notified_start } : null,
  };
}

export async function saveAvailability(db: Db, id: string, body: Body) {
  const ev = await getEvent(db, id);
  const closed = responsesClosedReason(ev);
  if (closed) throw new ApiError(409, closed);
  const name = str(body, 'name', 60);
  const mail = email(body, 'email');
  const raw = body.slots;
  if (!Array.isArray(raw)) throw new ApiError(400, "'slots' must be a list.");
  const valid = validSlots(buildGrid(ev));
  const slots = [...new Set(raw.filter((s) => typeof s === 'number' && Number.isFinite(s)).map((s) => Math.trunc(s as number)))]
    .filter((s) => valid.has(s))
    .sort((a, b) => a - b);
  const key = nameKey(name);
  const { rows: cnt } = await db.query(
    'SELECT count(*)::int AS n, bool_or(name_key = $2) AS mine FROM responses WHERE event_id = $1', [id, key]);
  if (!cnt[0]?.mine && Number(cnt[0]?.n || 0) >= MAX_REPLIES) {
    throw new ApiError(409, `This event already has ${MAX_REPLIES} replies, the most it can hold.`);
  }
  await db.query(
    `INSERT INTO responses (event_id, name_key, name, slots, email, updated_at)
     VALUES ($1,$2,$3,$4::jsonb,$5,clock_timestamp())
     ON CONFLICT (event_id, name_key)
     DO UPDATE SET name = excluded.name, slots = excluded.slots, email = excluded.email, updated_at = excluded.updated_at`,
    [id, key, name, JSON.stringify(slots), mail],
  );
  return { ok: true, saved: slots.length };
}

const nameKey = (name: string) => name.toLocaleLowerCase();

// Abuse limits: an event is for a group of friends, not a mailing list.
export const MAX_REPLIES = 200;
export const MAX_EMAIL_RECIPIENTS = 40; // per lock-in
export const MAX_EMAIL_ROUNDS = 5; // lock-in emails per event (each new time is one round)

export async function finalize(db: Db, id: string, body: Body, adminToken: string | null, baseUrl: string) {
  const ev = await adminEvent(db, id, adminToken, 'lock in the time');
  let start: number | null = null;
  if (body.start != null) {
    start = parseTs(body.start);
    checkBlock(ev, start);
  }
  // Email everyone once per new time (re-locking the same time after an unlock doesn't re-send).
  // After MAX_EMAIL_ROUNDS different times, stop emailing (the page still shows the new time).
  const notify = start != null && start !== ev.notified_start && ev.notify_count < MAX_EMAIL_ROUNDS;
  await db.query(
    notify ? 'UPDATE events SET final_start = $1, notified_start = $1, notify_count = notify_count + 1 WHERE id = $2'
      : 'UPDATE events SET final_start = $1 WHERE id = $2',
    [start, id],
  );
  let emailed = 0;
  if (notify) {
    const to = (await recipients(db, ev)).slice(0, MAX_EMAIL_RECIPIENTS);
    emailed = to.length;
    if (to.length) sendLockedInEmails({ ...ev, final_start: start }, start!, baseUrl, to, ev.notified_start != null);
  }
  return { ok: true, emailed };
}

export async function setDeadline(db: Db, id: string, body: Body, adminToken: string | null) {
  const ev = await adminEvent(db, id, adminToken, 'change the deadline');
  const respondBy = body.respond_by === 'now' ? nowTs() : parseDeadline(ev, body.respond_by);
  await db.query('UPDATE events SET respond_by = $1 WHERE id = $2', [respondBy, id]);
  return { ok: true, respond_by: respondBy };
}

export async function updateDetails(db: Db, id: string, body: Body, adminToken: string | null) {
  const ev = await adminEvent(db, id, adminToken, 'edit the event');
  const title = str(body, 'title', 120);
  const notes = str(body, 'notes', 1000, false);
  // Leaving out min_stay_min keeps it as it is.
  const stay = 'min_stay_min' in body ? minStay(body, ev.duration_min) : ev.min_stay_min;
  await db.query('UPDATE events SET title = $1, notes = $2, min_stay_min = $3 WHERE id = $4', [title, notes, stay, id]);
  return { ok: true };
}

export async function removeResponse(db: Db, id: string, body: Body, adminToken: string | null) {
  await adminEvent(db, id, adminToken, 'remove replies');
  const name = str(body, 'name', 60);
  const { rowCount } = await db.query('DELETE FROM responses WHERE event_id = $1 AND name_key = $2', [id, nameKey(name)]);
  if (!rowCount) throw new ApiError(404, 'Nobody by that name has replied.');
  return { ok: true };
}

// ---------------------------------------------------------------- calendar file

const icsEscape = (t: string) =>
  t.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
/** RFC 5545: lines over 75 octets continue on the next line after a space (never splitting a character). */
function fold(line: string) {
  const out: string[] = [];
  let cur = '', bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}
export const utcStamp = (s: number) => DateTime.fromSeconds(s, { zone: 'utc' }).toFormat("yyyyLLdd'T'HHmmss'Z'");

export function icsText(ev: EventRow, start: number, baseUrl: string): string {
  const end = start + ev.duration_min * 60;
  const link = `${baseUrl}/e/${ev.id}`;
  const desc = (ev.notes ? `${ev.notes}\n\n` : '') + `Scheduled with Count Me In: ${link}`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CountMeIn//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    // The locked-in time keeps one UID, so a "new time" invite replaces the old calendar entry.
    `UID:${ev.id}${start === ev.final_start ? '-final' : `-${start}`}@countmein`,
    `SEQUENCE:${Math.floor(nowTs() / 60)}`,
    `DTSTAMP:${utcStamp(nowTs())}`,
    `DTSTART:${utcStamp(start)}`,
    `DTEND:${utcStamp(end)}`,
    `SUMMARY:${icsEscape(ev.title)}`,
    `DESCRIPTION:${icsEscape(desc)}`,
    `URL:${link}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}

export async function buildIcs(db: Db, id: string, startParam: string | null, baseUrl: string) {
  const ev = await getEvent(db, id);
  let start: number;
  if (startParam) {
    start = parseTs(startParam);
    checkBlock(ev, start, true);
  } else if (ev.final_start != null) {
    start = ev.final_start;
  } else {
    throw new ApiError(404, 'No time has been locked in yet.');
  }
  const filename = ev.title.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'event';
  return { body: icsText(ev, start, baseUrl), filename };
}

// ---------------------------------------------------------------- email recipients

/** Everyone who left an email for this event: organizer + people who replied (deduped). */
async function recipients(db: Db, ev: EventRow): Promise<[string, string][]> {
  const { rows } = await db.query(
    "SELECT name, email FROM responses WHERE event_id = $1 AND email != '' ORDER BY updated_at", [ev.id]);
  const out: [string, string][] = [];
  const seen = new Set<string>();
  for (const [name, mail] of [[ev.organizer, ev.organizer_email], ...rows.map((r) => [r.name, r.email])] as [string, string][]) {
    if (mail && !seen.has(mail.toLowerCase())) {
      seen.add(mail.toLowerCase());
      out.push([name, mail]);
    }
  }
  return out;
}

/** Short summary for link previews (Open Graph tags on the event page). */
export async function previewOf(db: Db, id: string) {
  try {
    const ev = await getEvent(db, id);
    return { title: ev.title, organizer: ev.organizer, locked: ev.final_start != null };
  } catch {
    return null;
  }
}
