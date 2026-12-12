#!/usr/bin/env python3
"""Count Me In — find a time that works for everyone.

Zero dependencies: Python 3.9+ standard library only (http.server + sqlite3).
Run:  python3 server.py        then open http://localhost:8765
"""
import json
import os
import re
import secrets
import smtplib
import sqlite3
import ssl
import threading
import traceback
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr, make_msgid
from html import escape as html_escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlencode, urlparse
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DB_PATH = os.environ.get("DB_PATH", str(ROOT / "data.db"))
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8765"))

# Email (optional). Without SMTP_HOST, emails are written to OUTBOX_DIR as .eml files instead of sent.
SMTP_HOST = os.environ.get("SMTP_HOST", "")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))
SMTP_USER = os.environ.get("SMTP_USER", "")
SMTP_PASSWORD = os.environ.get("SMTP_PASSWORD", "")
SMTP_FROM = os.environ.get("SMTP_FROM", "") or SMTP_USER or "countmein@localhost"
OUTBOX_DIR = Path(os.environ.get("OUTBOX_DIR", str(ROOT / "outbox")))
PUBLIC_URL = os.environ.get("PUBLIC_URL", "").rstrip("/")   # link base used in emails; defaults to the request's
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

SLOT_MIN = 30                 # grid granularity
SLOT_SEC = SLOT_MIN * 60
MAX_DAYS = 31
MAX_SUGGESTIONS = 5

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
}


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


# ---------------------------------------------------------------- storage

@contextmanager
def db():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db():
    with db() as c:
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS events (
                id           TEXT PRIMARY KEY,
                admin_token  TEXT NOT NULL,
                title        TEXT NOT NULL,
                organizer    TEXT NOT NULL,
                notes        TEXT NOT NULL DEFAULT '',
                duration_min INTEGER NOT NULL,
                start_date   TEXT NOT NULL,
                end_date     TEXT NOT NULL,
                day_start    INTEGER NOT NULL,   -- hour, 0-23
                day_end      INTEGER NOT NULL,   -- hour, 1-24
                tz           TEXT NOT NULL,
                final_start  INTEGER,            -- unix seconds, NULL until locked in
                respond_by   INTEGER,            -- unix seconds; responses close then (NULL = no deadline)
                min_stay_min INTEGER NOT NULL DEFAULT 0,  -- drop-in: free this long counts as coming (0 = whole time)
                created_at   TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS responses (
                event_id   TEXT NOT NULL,
                name_key   TEXT NOT NULL,        -- lower-cased name, one row per person
                name       TEXT NOT NULL,
                slots      TEXT NOT NULL,        -- JSON list of unix-second slot starts
                updated_at TEXT NOT NULL,
                PRIMARY KEY (event_id, name_key)
            );
            """
        )
        cols = {r["name"] for r in c.execute("PRAGMA table_info(events)")}
        if "respond_by" not in cols:  # upgrade databases created before deadlines existed
            c.execute("ALTER TABLE events ADD COLUMN respond_by INTEGER")
        if "organizer_email" not in cols:  # upgrade databases created before email alerts existed
            c.execute("ALTER TABLE events ADD COLUMN organizer_email TEXT NOT NULL DEFAULT ''")
        if "notified_start" not in cols:   # the time everyone was last emailed about
            c.execute("ALTER TABLE events ADD COLUMN notified_start INTEGER")
        if "min_stay_min" not in cols:     # upgrade databases created before drop-in events existed
            c.execute("ALTER TABLE events ADD COLUMN min_stay_min INTEGER NOT NULL DEFAULT 0")
        rcols = {r["name"] for r in c.execute("PRAGMA table_info(responses)")}
        if "email" not in rcols:
            c.execute("ALTER TABLE responses ADD COLUMN email TEXT NOT NULL DEFAULT ''")


def now_ts():
    return int(datetime.now(timezone.utc).timestamp())


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def get_event(event_id):
    with db() as c:
        row = c.execute("SELECT * FROM events WHERE id = ?", (event_id,)).fetchone()
    if not row:
        raise ApiError(404, "This event doesn't exist (check the link).")
    return dict(row)


def get_responses(event_id):
    with db() as c:
        rows = c.execute(
            "SELECT name, slots FROM responses WHERE event_id = ? ORDER BY updated_at",
            (event_id,),
        ).fetchall()
    return [{"name": r["name"], "slots": json.loads(r["slots"])} for r in rows]


# ---------------------------------------------------------------- scheduling logic

def build_grid(ev):
    """Rows = 30-min times of day, columns = days. Each cell is a unix timestamp
    (or None when that local time doesn't exist, e.g. a DST jump)."""
    tz = ZoneInfo(ev["tz"])
    minutes = list(range(ev["day_start"] * 60, ev["day_end"] * 60, SLOT_MIN))
    days = []
    d = date.fromisoformat(ev["start_date"])
    last = date.fromisoformat(ev["end_date"])
    while d <= last:
        slots = []
        for m in minutes:
            local = datetime(d.year, d.month, d.day, m // 60, m % 60, tzinfo=tz)
            utc = local.astimezone(timezone.utc)
            exists = utc.astimezone(tz).replace(tzinfo=None) == local.replace(tzinfo=None)
            slots.append(int(utc.timestamp()) if exists else None)
        days.append({"date": d.isoformat(), "slots": slots})
        d += timedelta(days=1)
    return {"minutes": minutes, "days": days}


def valid_slots(grid):
    return {s for day in grid["days"] for s in day["slots"] if s is not None}


def block_for(start, duration_min):
    return [start + i * SLOT_SEC for i in range(duration_min // SLOT_MIN)]


def longest_run(block, slots):
    """(start, end) of the longest stretch of `block` that someone is free for, or None."""
    best, run_start = None, None
    for s in block:
        if s not in slots:
            run_start = None
            continue
        if run_start is None:
            run_start = s
        if best is None or s + SLOT_SEC - run_start > best[1] - best[0]:
            best = (run_start, s + SLOT_SEC)
    return best


def attendance(ev, start, people):
    """Who can come to the option starting at `start`.

    Everyone free for the whole time can come. In a drop-in event (min_stay_min > 0),
    so can anyone free for at least min_stay_min in one stretch. `part` lists everyone
    free for only part of it (counted or not), with their longest free stretch."""
    block = block_for(start, ev["duration_min"])
    min_stay = ev.get("min_stay_min") or 0
    free, busy, part, full = [], [], [], 0
    for name, slots in people:
        run = longest_run(block, slots)
        whole = run is not None and run == (block[0], block[-1] + SLOT_SEC)
        if run and not whole:
            part.append({"name": name, "start": run[0], "end": run[1]})
        if whole:
            full += 1
        if whole or (min_stay and run and run[1] - run[0] >= min_stay * 60):
            free.append(name)
        else:
            busy.append(name)
    return {"count": len(free), "full": full, "total": len(people), "free": free, "busy": busy, "part": part}


def find_best_times(ev, grid, responses, limit=MAX_SUGGESTIONS):
    """Rank every possible start time by how many people can come (free for the whole
    duration, or in a drop-in event for at least the minimum stay). Ties go to the option
    more people can stay the whole time for, then the one more people can come to part of,
    then the earliest. Return the top non-overlapping options."""
    valid = valid_slots(grid)
    people = [(r["name"], set(r["slots"])) for r in responses]
    if not people:
        return []
    candidates = []
    now = now_ts()
    for start in sorted(valid):
        if start <= now:
            continue  # already started or passed: not a usable option
        if not all(s in valid for s in block_for(start, ev["duration_min"])):
            continue  # meeting would run past the end of the day's window
        a = attendance(ev, start, people)
        if a["count"]:
            part_sec = sum(p["end"] - p["start"] for p in a["part"])
            candidates.append(((-a["count"], -a["full"], -len(a["part"]), -part_sec, start), start, a))
    candidates.sort(key=lambda c: c[0])

    picked = []
    duration_sec = ev["duration_min"] * 60
    for _, start, a in candidates:
        if any(abs(start - p["start"]) < duration_sec for p in picked):
            continue  # skip options that overlap one we already suggested
        picked.append({"start": start, "end": start + duration_sec, **a})
        if len(picked) >= limit:
            break
    return picked


def parse_ts(value, what="time"):
    try:
        return int(value)
    except (TypeError, ValueError):
        raise ApiError(400, f"Invalid {what}.")


def check_block(ev, start, allow_past=False):
    if not allow_past and start <= now_ts():
        raise ApiError(400, "That time has already passed.")
    grid = build_grid(ev)
    valid = valid_slots(grid)
    if not all(s in valid for s in block_for(start, ev["duration_min"])):
        raise ApiError(400, "That time isn't inside the event's window.")


def event_last_end(ev):
    grid = build_grid(ev)
    return max(valid_slots(grid)) + SLOT_SEC


def responses_closed_reason(ev):
    """Why new/edited responses aren't accepted right now, or None if they are."""
    if ev["final_start"] is not None:
        return "The organizer has locked in the time, so responses are closed."
    if ev["respond_by"] is not None and now_ts() >= ev["respond_by"]:
        return "Responses closed — the deadline has passed."
    if now_ts() >= event_last_end(ev):
        return "This event's dates have passed."
    return None


def parse_deadline(ev_like, value):
    """Validate an optional respond-by timestamp: must be in the future and before the
    event's last possible time."""
    if value in (None, ""):
        return None
    ts = parse_ts(value, "deadline")
    if ts <= now_ts():
        raise ApiError(400, "The response deadline must be in the future.")
    if ts > event_last_end(ev_like):
        raise ApiError(400, "The response deadline must be before the event's last day ends.")
    return ts


# ---------------------------------------------------------------- API actions

def _str(body, key, max_len, required=True):
    val = str(body.get(key) or "").strip()
    if required and not val:
        raise ApiError(400, f"'{key}' is required.")
    if len(val) > max_len:
        raise ApiError(400, f"'{key}' is too long (max {max_len} characters).")
    return val


def _email(body, key):
    val = _str(body, key, 254, required=False)
    if val and not EMAIL_RE.match(val):
        raise ApiError(400, "That email address doesn't look right.")
    return val


def _int(body, key):
    try:
        return int(body.get(key))
    except (TypeError, ValueError):
        raise ApiError(400, f"'{key}' must be a number.")


def _min_stay(body, duration):
    """Drop-in minimum in minutes: 0 (everyone stays the whole time) or 30 min up to the
    event's length, in 30-min steps. Equal to the length means the same as 0."""
    if not body.get("min_stay_min"):
        return 0
    val = _int(body, "min_stay_min")
    if val < SLOT_MIN or val % SLOT_MIN or val > duration:
        raise ApiError(400, "The drop-in minimum must be 30 min up to the event's length, in 30-min steps.")
    return 0 if val == duration else val


def create_event(body):
    title = _str(body, "title", 120)
    organizer = _str(body, "organizer", 60)
    organizer_email = _email(body, "organizer_email")
    notes = _str(body, "notes", 1000, required=False)
    duration = _int(body, "duration_min")
    day_start = _int(body, "day_start")
    day_end = _int(body, "day_end")
    try:
        start_date = date.fromisoformat(str(body.get("start_date")))
        end_date = date.fromisoformat(str(body.get("end_date")))
    except ValueError:
        raise ApiError(400, "Pick valid start and end dates.")
    tz = str(body.get("tz") or "UTC")
    try:
        ZoneInfo(tz)
    except Exception:
        tz = "UTC"

    if end_date < start_date:
        raise ApiError(400, "The end date is before the start date.")
    if (end_date - start_date).days + 1 > MAX_DAYS:
        raise ApiError(400, f"Pick at most {MAX_DAYS} days.")
    if not (0 <= day_start <= 23 and 1 <= day_end <= 24 and day_end > day_start):
        raise ApiError(400, "The 'latest' hour must be after the 'earliest' hour.")
    if duration < SLOT_MIN or duration % SLOT_MIN or duration > 12 * 60:
        raise ApiError(400, "Duration must be 30 min to 12 h, in 30-min steps.")
    if duration > (day_end - day_start) * 60:
        raise ApiError(400, "The event is longer than the daily time window.")
    if end_date < datetime.now(ZoneInfo(tz)).date():
        raise ApiError(400, "Those dates are in the past.")
    draft = {"tz": tz, "start_date": start_date.isoformat(), "end_date": end_date.isoformat(),
             "day_start": day_start, "day_end": day_end}
    if event_last_end(draft) <= now_ts():
        raise ApiError(400, "All of those times have already passed. Pick later dates or a later 'Latest end'.")
    respond_by = parse_deadline(draft, body.get("respond_by"))
    min_stay = _min_stay(body, duration)

    event_id = secrets.token_urlsafe(6)
    admin_token = secrets.token_urlsafe(18)
    with db() as c:
        c.execute(
            """INSERT INTO events (id, admin_token, title, organizer, organizer_email, notes, duration_min,
               start_date, end_date, day_start, day_end, tz, respond_by, min_stay_min, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (event_id, admin_token, title, organizer, organizer_email, notes, duration,
             start_date.isoformat(), end_date.isoformat(), day_start, day_end, tz, respond_by, min_stay, now_iso()),
        )
    return {"id": event_id, "admin_token": admin_token}


def is_admin(ev, token):
    return bool(token) and secrets.compare_digest(str(token), ev["admin_token"])


def event_payload(event_id, admin_token):
    ev = get_event(event_id)
    grid = build_grid(ev)
    responses = get_responses(event_id)
    final = None
    if ev["final_start"] is not None:
        people = [(r["name"], set(r["slots"])) for r in responses]
        final = {"start": ev["final_start"], "end": ev["final_start"] + ev["duration_min"] * 60,
                 **attendance(ev, ev["final_start"], people)}
    admin = is_admin(ev, admin_token)
    return {
        "id": ev["id"],
        "title": ev["title"],
        "organizer": ev["organizer"],
        "notes": ev["notes"],
        "duration_min": ev["duration_min"],
        "min_stay_min": ev["min_stay_min"],
        "tz": ev["tz"],
        "slot_min": SLOT_MIN,
        "grid": grid,
        "responses": responses,
        "suggestions": find_best_times(ev, grid, responses),
        "final": final,
        "respond_by": ev["respond_by"],
        "closed_reason": responses_closed_reason(ev),
        "now": now_ts(),
        "is_admin": admin,
        # Emails stay private: only the organizer sees how many people will get the email alert.
        "email_alerts": {"count": len(recipients(ev)), "sending": bool(SMTP_HOST)} if admin else None,
    }


def save_availability(event_id, body):
    ev = get_event(event_id)
    closed = responses_closed_reason(ev)
    if closed:
        raise ApiError(409, closed)
    name = _str(body, "name", 60)
    email = _email(body, "email")
    raw = body.get("slots")
    if not isinstance(raw, list):
        raise ApiError(400, "'slots' must be a list.")
    valid = valid_slots(build_grid(ev))
    slots = sorted({int(s) for s in raw if isinstance(s, (int, float)) and int(s) in valid})
    with db() as c:
        c.execute(
            """INSERT INTO responses (event_id, name_key, name, slots, email, updated_at)
               VALUES (?,?,?,?,?,?)
               ON CONFLICT(event_id, name_key)
               DO UPDATE SET name = excluded.name, slots = excluded.slots, email = excluded.email,
                             updated_at = excluded.updated_at""",
            (event_id, name.casefold(), name, json.dumps(slots), email, now_iso()),
        )
    return {"ok": True, "saved": len(slots)}


def finalize(event_id, body, admin_token, base_url):
    ev = get_event(event_id)
    if not is_admin(ev, admin_token):
        raise ApiError(403, "Only the organizer can lock in the time.")
    start = body.get("start")
    if start is not None:
        start = parse_ts(start)
        check_block(ev, start)
    # Email everyone once per new time (re-locking the same time after an unlock doesn't re-send).
    notify = start is not None and start != ev["notified_start"]
    with db() as c:
        c.execute("UPDATE events SET final_start = ? WHERE id = ?", (start, event_id))
        if notify:
            c.execute("UPDATE events SET notified_start = ? WHERE id = ?", (start, event_id))
    emailed = len(send_locked_in_emails({**ev, "final_start": start}, base_url)) if notify else 0
    return {"ok": True, "emailed": emailed}


def set_deadline(event_id, body, admin_token):
    """Organizer sets, extends or removes the response deadline. {"respond_by": ts|null|"now"}"""
    ev = get_event(event_id)
    if not is_admin(ev, admin_token):
        raise ApiError(403, "Only the organizer can change the deadline.")
    value = body.get("respond_by")
    respond_by = now_ts() if value == "now" else parse_deadline(ev, value)
    with db() as c:
        c.execute("UPDATE events SET respond_by = ? WHERE id = ?", (respond_by, event_id))
    return {"ok": True, "respond_by": respond_by}


def update_details(event_id, body, admin_token):
    """Organizer edits the event's name, note and drop-in minimum (dates/hours stay fixed:
    people's times depend on them). Leaving out min_stay_min keeps it as it is."""
    ev = get_event(event_id)
    if not is_admin(ev, admin_token):
        raise ApiError(403, "Only the organizer can edit the event.")
    title = _str(body, "title", 120)
    notes = _str(body, "notes", 1000, required=False)
    min_stay = _min_stay(body, ev["duration_min"]) if "min_stay_min" in body else ev["min_stay_min"]
    with db() as c:
        c.execute("UPDATE events SET title = ?, notes = ?, min_stay_min = ? WHERE id = ?",
                  (title, notes, min_stay, event_id))
    return {"ok": True}


def remove_response(event_id, body, admin_token):
    """Organizer removes someone's reply (a duplicate or a typo'd name)."""
    ev = get_event(event_id)
    if not is_admin(ev, admin_token):
        raise ApiError(403, "Only the organizer can remove replies.")
    name = _str(body, "name", 60)
    with db() as c:
        n = c.execute("DELETE FROM responses WHERE event_id = ? AND name_key = ?", (event_id, name.casefold())).rowcount
    if not n:
        raise ApiError(404, "Nobody by that name has replied.")
    return {"ok": True}


def ics_escape(text):
    return (text.replace("\\", "\\\\").replace(";", "\\;")
            .replace(",", "\\,").replace("\n", "\\n"))


def build_ics(event_id, start_param, base_url):
    ev = get_event(event_id)
    if start_param:
        start = parse_ts(start_param)
        check_block(ev, start, allow_past=True)
    elif ev["final_start"] is not None:
        start = ev["final_start"]
    else:
        raise ApiError(404, "No time has been locked in yet.")
    filename = re.sub(r"[^\w-]+", "-", ev["title"]).strip("-")[:40] or "event"
    return ics_bytes(ev, start, base_url), filename


def ics_bytes(ev, start, base_url):
    end = start + ev["duration_min"] * 60
    fmt = lambda s: datetime.fromtimestamp(s, timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    link = f"{base_url}/e/{ev['id']}"
    desc = (ev["notes"] + "\n\n" if ev["notes"] else "") + f"Scheduled with Count Me In: {link}"
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//CountMeIn//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "BEGIN:VEVENT",
        # The locked-in time keeps one UID, so a "new time" invite replaces the old calendar entry.
        f"UID:{ev['id']}{'-final' if start == ev['final_start'] else f'-{start}'}@countmein",
        f"SEQUENCE:{now_ts() // 60}",
        f"DTSTAMP:{fmt(now_ts())}",
        f"DTSTART:{fmt(start)}",
        f"DTEND:{fmt(end)}",
        f"SUMMARY:{ics_escape(ev['title'])}",
        f"DESCRIPTION:{ics_escape(desc)}",
        f"URL:{link}",
        "END:VEVENT",
        "END:VCALENDAR",
    ]
    return ("\r\n".join(lines) + "\r\n").encode()


# ---------------------------------------------------------------- email alerts

def recipients(ev):
    """Everyone who left an email for this event: organizer + people who replied (deduped)."""
    with db() as c:
        rows = c.execute(
            "SELECT name, email FROM responses WHERE event_id = ? AND email != '' ORDER BY updated_at",
            (ev["id"],),
        ).fetchall()
    out, seen = [], set()
    for name, email in [(ev["organizer"], ev["organizer_email"])] + [(r["name"], r["email"]) for r in rows]:
        if email and email.casefold() not in seen:
            seen.add(email.casefold())
            out.append((name, email))
    return out


def fmt_when(ev, start):
    """'Friday, Dec 12 · 6:00 – 8:00 PM (EST)' in the event's time zone."""
    tz = ZoneInfo(ev["tz"])
    a = datetime.fromtimestamp(start, tz)
    b = datetime.fromtimestamp(start + ev["duration_min"] * 60, tz)
    t = lambda d: d.strftime("%I:%M %p").lstrip("0")
    day = f"{a:%A}, {a:%b} {a.day}"
    if a.date() != b.date():
        return f"{day}, {t(a)} – {b:%a} {b:%b} {b.day}, {t(b)} ({a:%Z})"
    if a.strftime("%p") == b.strftime("%p"):
        return f"{day} · {a.strftime('%I:%M').lstrip('0')} – {t(b)} ({a:%Z})"
    return f"{day} · {t(a)} – {t(b)} ({a:%Z})"


def google_cal_link(ev, start, link):
    fmt = lambda s: datetime.fromtimestamp(s, timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    details = (ev["notes"] + "\n\n" if ev["notes"] else "") + link
    return "https://calendar.google.com/calendar/render?" + urlencode({
        "action": "TEMPLATE", "text": ev["title"], "details": details,
        "dates": f"{fmt(start)}/{fmt(start + ev['duration_min'] * 60)}",
    }, quote_via=quote)


def locked_in_message(ev, start, base_url, name, email, changed):
    link = f"{base_url}/e/{ev['id']}"
    when = fmt_when(ev, start)
    gcal = google_cal_link(ev, start, link)
    msg = EmailMessage()
    msg["Subject"] = f"{'New time' if changed else 'Time locked in'}: {ev['title']} — {when}"
    msg["From"] = formataddr(("Count Me In", SMTP_FROM))
    msg["To"] = formataddr((name, email))
    msg["Message-ID"] = make_msgid(domain="countmein")
    lead = (f"{ev['organizer']} changed the time for {ev['title']}." if changed
            else f"{ev['organizer']} locked in the time for {ev['title']}.")
    notes = f"\n{ev['notes']}\n" if ev["notes"] else ""
    old_note = ("Already added the old time? The attached invite updates it; "
                "if you used the Google Calendar link before, delete the old entry.") if changed else ""
    msg.set_content(
        f"Hi {name},\n\n{lead}\n\n  {when}\n{notes}\n" + (f"{old_note}\n\n" if changed else "") +
        f"Add it to your calendar:\n"
        f"  Google Calendar: {gcal}\n"
        f"  Apple / Outlook: open the attached invite.ics\n\n"
        f"Event page: {link}\n\n"
        f"You're getting this because you left your email on this Count Me In event.\n"
    )
    e = html_escape
    notes_html = f'<p style="margin:0 0 16px;color:#555;white-space:pre-line">{e(ev["notes"])}</p>' if ev["notes"] else ""
    old_html = f'<p style="margin:0 0 16px;font-size:14px;color:#555">{e(old_note)}</p>' if changed else ""
    msg.add_alternative(f"""\
<!doctype html><html><body style="margin:0;padding:24px;background:#f5f4fb;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1d1b2e">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:28px">
  <div style="font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#6b5cff">{'🔁 New time' if changed else '🎉 It’s happening'}</div>
  <h1 style="margin:6px 0 4px;font-size:22px">{e(ev['title'])}</h1>
  <p style="margin:0 0 16px;color:#555">Hi {e(name)}, {e(lead)}</p>
  <div style="font-size:18px;font-weight:700;margin:0 0 16px;padding:14px 16px;background:#eefbf3;border-radius:12px">{e(when)}</div>
  {notes_html}
  <p style="margin:0 0 20px">
    <a href="{e(gcal)}" style="display:inline-block;background:#6b5cff;color:#fff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:10px">Add to Google Calendar</a>
    <span style="display:inline-block;margin-left:8px;color:#555;font-size:14px">Apple / Outlook: open the attached invite</span>
  </p>
  {old_html}
  <p style="margin:0;font-size:14px"><a href="{e(link)}" style="color:#6b5cff">Open the event page</a></p>
  <p style="margin:20px 0 0;font-size:12px;color:#888">You’re getting this because you left your email on this Count Me In event.</p>
</div></body></html>""", subtype="html")
    msg.add_attachment(ics_bytes(ev, start, base_url), maintype="text", subtype="calendar",
                       filename="invite.ics", params={"method": "PUBLISH"})
    return msg


def deliver(messages):
    """Send via SMTP if configured, else save to OUTBOX_DIR. Runs in a background thread."""
    try:
        if not SMTP_HOST:
            OUTBOX_DIR.mkdir(parents=True, exist_ok=True)
            for msg in messages:
                safe = re.sub(r"[^\w.@-]+", "_", str(msg["To"]))[:80]
                (OUTBOX_DIR / f"{now_ts()}-{secrets.token_hex(3)}-{safe}.eml").write_bytes(bytes(msg))
                print(f"[email] saved to outbox (SMTP not set up): {msg['To']} — {msg['Subject']}")
            return
        ctx = ssl.create_default_context()
        if SMTP_PORT == 465:
            smtp = smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, context=ctx, timeout=20)
        else:
            smtp = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=20)
            smtp.ehlo()
            if smtp.has_extn("starttls"):
                smtp.starttls(context=ctx)
                smtp.ehlo()
        with smtp:
            if SMTP_USER:
                smtp.login(SMTP_USER, SMTP_PASSWORD)
            for msg in messages:
                try:
                    smtp.send_message(msg)
                    print(f"[email] sent: {msg['To']} — {msg['Subject']}")
                except smtplib.SMTPException as err:
                    print(f"[email] failed for {msg['To']}: {err}")
    except Exception:
        print("[email] couldn't send:")
        traceback.print_exc()


def send_locked_in_emails(ev, base_url):
    """Email everyone who left an address that the time is locked in (with a calendar invite).
    Returns the recipients; sending happens in the background so the organizer isn't kept waiting."""
    to = recipients(ev)
    if to:
        changed = ev["notified_start"] is not None
        msgs = [locked_in_message(ev, ev["final_start"], base_url, n, e, changed) for n, e in to]
        threading.Thread(target=deliver, args=(msgs,), daemon=True).start()
    return to


# ---------------------------------------------------------------- HTTP

ID = r"([A-Za-z0-9_-]{4,32})"


class Handler(BaseHTTPRequestHandler):
    server_version = "CountMeIn/1.0"

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def _dispatch(self, method):
        url = urlparse(self.path)
        path, query = url.path, parse_qs(url.query)
        admin_token = self.headers.get("X-Admin-Token")
        try:
            if method == "GET":
                if path == "/":
                    return self._send_static("index.html")
                if re.fullmatch(rf"/e/{ID}/?", path):
                    return self._send_static("event.html")
                m = re.fullmatch(r"/static/([\w.-]+)", path)
                if m:
                    return self._send_static(m[1])
                m = re.fullmatch(rf"/api/events/{ID}", path)
                if m:
                    return self._send_json(event_payload(m[1], admin_token))
                m = re.fullmatch(rf"/api/events/{ID}/invite\.ics", path)
                if m:
                    body, name = build_ics(m[1], (query.get("start") or [None])[0], self._base_url())
                    return self._send(200, body, "text/calendar; charset=utf-8",
                                      {"Content-Disposition": f'attachment; filename="{name}.ics"'})
            elif method == "POST":
                if path == "/api/events":
                    return self._send_json(create_event(self._read_json()), 201)
                m = re.fullmatch(rf"/api/events/{ID}/availability", path)
                if m:
                    return self._send_json(save_availability(m[1], self._read_json()))
                m = re.fullmatch(rf"/api/events/{ID}/finalize", path)
                if m:
                    return self._send_json(finalize(m[1], self._read_json(), admin_token, PUBLIC_URL or self._base_url()))
                m = re.fullmatch(rf"/api/events/{ID}/deadline", path)
                if m:
                    return self._send_json(set_deadline(m[1], self._read_json(), admin_token))
                m = re.fullmatch(rf"/api/events/{ID}/remove", path)
                if m:
                    return self._send_json(remove_response(m[1], self._read_json(), admin_token))
                m = re.fullmatch(rf"/api/events/{ID}/details", path)
                if m:
                    return self._send_json(update_details(m[1], self._read_json(), admin_token))
            raise ApiError(404, "Not found")
        except ApiError as e:
            self._send_json({"error": e.message}, e.status)
        except Exception:
            traceback.print_exc()
            self._send_json({"error": "Something went wrong on the server."}, 500)

    # -- helpers
    def _base_url(self):
        proto = self.headers.get("X-Forwarded-Proto", "http")
        return f"{proto}://{self.headers.get('Host', f'localhost:{PORT}')}"

    def _read_json(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise ApiError(400, "Bad Content-Length.")
        if length < 0 or length > 1_000_000:
            raise ApiError(413, "Request too large.")
        try:
            data = json.loads(self.rfile.read(length) or b"{}")
        except json.JSONDecodeError:
            raise ApiError(400, "Invalid JSON.")
        if not isinstance(data, dict):
            raise ApiError(400, "Expected a JSON object.")
        return data

    def _send(self, status, body, ctype, extra_headers=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, obj, status=200):
        self._send(status, json.dumps(obj).encode(), "application/json")

    def _send_static(self, name):
        file = STATIC / name
        if not file.is_file():
            raise ApiError(404, "Not found")
        self._send(200, file.read_bytes(), CONTENT_TYPES.get(file.suffix, "application/octet-stream"))


def main():
    init_db()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Count Me In running → http://localhost:{PORT}  (Ctrl+C to stop)")
    if SMTP_HOST:
        print(f"Email alerts: sending via {SMTP_HOST}:{SMTP_PORT} as {SMTP_FROM}")
    else:
        print(f"Email alerts: SMTP_HOST not set, so emails are saved to {OUTBOX_DIR}/ instead of sent")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nBye!")


if __name__ == "__main__":
    main()
