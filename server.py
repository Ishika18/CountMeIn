#!/usr/bin/env python3
"""GroupScheduler — find a time that works for everyone.

Zero dependencies: Python 3.9+ standard library only (http.server + sqlite3).
Run:  python3 server.py        then open http://localhost:8765
"""
import json
import os
import re
import secrets
import sqlite3
import traceback
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DB_PATH = os.environ.get("DB_PATH", str(ROOT / "data.db"))
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8765"))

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


def find_best_times(ev, grid, responses, limit=MAX_SUGGESTIONS):
    """Rank every possible start time by how many people are free for the WHOLE
    duration. Return the top non-overlapping options."""
    valid = valid_slots(grid)
    people = [(r["name"], set(r["slots"])) for r in responses]
    if not people:
        return []
    candidates = []
    now = now_ts()
    for start in sorted(valid):
        if start <= now:
            continue  # already started or passed: not a usable option
        block = block_for(start, ev["duration_min"])
        if not all(s in valid for s in block):
            continue  # meeting would run past the end of the day's window
        free = [n for n, slots in people if all(s in slots for s in block)]
        if free:
            candidates.append((len(free), start, free))
    candidates.sort(key=lambda c: (-c[0], c[1]))

    picked = []
    duration_sec = ev["duration_min"] * 60
    for count, start, free in candidates:
        if any(abs(start - p["start"]) < duration_sec for p in picked):
            continue  # skip options that overlap one we already suggested
        picked.append({
            "start": start,
            "end": start + duration_sec,
            "count": count,
            "total": len(people),
            "free": free,
            "busy": [n for n, _ in people if n not in free],
        })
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


def _int(body, key):
    try:
        return int(body.get(key))
    except (TypeError, ValueError):
        raise ApiError(400, f"'{key}' must be a number.")


def create_event(body):
    title = _str(body, "title", 120)
    organizer = _str(body, "organizer", 60)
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

    event_id = secrets.token_urlsafe(6)
    admin_token = secrets.token_urlsafe(18)
    with db() as c:
        c.execute(
            """INSERT INTO events (id, admin_token, title, organizer, notes, duration_min,
               start_date, end_date, day_start, day_end, tz, respond_by, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (event_id, admin_token, title, organizer, notes, duration,
             start_date.isoformat(), end_date.isoformat(), day_start, day_end, tz, respond_by, now_iso()),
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
        final = {"start": ev["final_start"], "end": ev["final_start"] + ev["duration_min"] * 60}
    return {
        "id": ev["id"],
        "title": ev["title"],
        "organizer": ev["organizer"],
        "notes": ev["notes"],
        "duration_min": ev["duration_min"],
        "tz": ev["tz"],
        "slot_min": SLOT_MIN,
        "grid": grid,
        "responses": responses,
        "suggestions": find_best_times(ev, grid, responses),
        "final": final,
        "respond_by": ev["respond_by"],
        "closed_reason": responses_closed_reason(ev),
        "now": now_ts(),
        "is_admin": is_admin(ev, admin_token),
    }


def save_availability(event_id, body):
    ev = get_event(event_id)
    closed = responses_closed_reason(ev)
    if closed:
        raise ApiError(409, closed)
    name = _str(body, "name", 60)
    raw = body.get("slots")
    if not isinstance(raw, list):
        raise ApiError(400, "'slots' must be a list.")
    valid = valid_slots(build_grid(ev))
    slots = sorted({int(s) for s in raw if isinstance(s, (int, float)) and int(s) in valid})
    with db() as c:
        c.execute(
            """INSERT INTO responses (event_id, name_key, name, slots, updated_at)
               VALUES (?,?,?,?,?)
               ON CONFLICT(event_id, name_key)
               DO UPDATE SET name = excluded.name, slots = excluded.slots, updated_at = excluded.updated_at""",
            (event_id, name.casefold(), name, json.dumps(slots), now_iso()),
        )
    return {"ok": True, "saved": len(slots)}


def finalize(event_id, body, admin_token):
    ev = get_event(event_id)
    if not is_admin(ev, admin_token):
        raise ApiError(403, "Only the organizer can lock in the time.")
    start = body.get("start")
    if start is not None:
        start = parse_ts(start)
        check_block(ev, start)
    with db() as c:
        c.execute("UPDATE events SET final_start = ? WHERE id = ?", (start, event_id))
    return {"ok": True}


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
    """Organizer edits the event's name and note (dates/hours stay fixed: people's times depend on them)."""
    ev = get_event(event_id)
    if not is_admin(ev, admin_token):
        raise ApiError(403, "Only the organizer can edit the event.")
    title = _str(body, "title", 120)
    notes = _str(body, "notes", 1000, required=False)
    with db() as c:
        c.execute("UPDATE events SET title = ?, notes = ? WHERE id = ?", (title, notes, event_id))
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
    end = start + ev["duration_min"] * 60
    fmt = lambda s: datetime.fromtimestamp(s, timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    link = f"{base_url}/e/{ev['id']}"
    desc = (ev["notes"] + "\n\n" if ev["notes"] else "") + f"Scheduled with GroupScheduler: {link}"
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//GroupScheduler//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "BEGIN:VEVENT",
        f"UID:{ev['id']}-{start}@groupscheduler",
        f"DTSTAMP:{fmt(int(datetime.now(timezone.utc).timestamp()))}",
        f"DTSTART:{fmt(start)}",
        f"DTEND:{fmt(end)}",
        f"SUMMARY:{ics_escape(ev['title'])}",
        f"DESCRIPTION:{ics_escape(desc)}",
        f"URL:{link}",
        "END:VEVENT",
        "END:VCALENDAR",
    ]
    filename = re.sub(r"[^\w-]+", "-", ev["title"]).strip("-")[:40] or "event"
    return ("\r\n".join(lines) + "\r\n").encode(), filename


# ---------------------------------------------------------------- HTTP

ID = r"([A-Za-z0-9_-]{4,32})"


class Handler(BaseHTTPRequestHandler):
    server_version = "GroupScheduler/1.0"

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
                    return self._send_json(finalize(m[1], self._read_json(), admin_token))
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
    print(f"GroupScheduler running → http://localhost:{PORT}  (Ctrl+C to stop)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nBye!")


if __name__ == "__main__":
    main()
