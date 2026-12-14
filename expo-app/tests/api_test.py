"""End-to-end API tests for Count Me In.

python3 tests/api_test.py                         # starts its own server with a throwaway database
python3 tests/api_test.py http://127.0.0.1:8787   # or test a server that's already running (the Python one too)
"""
import atexit, json, os, shutil, socket, subprocess, sys, tempfile, time, urllib.request, urllib.error
from datetime import datetime, timezone, timedelta, date
from pathlib import Path
from zoneinfo import ZoneInfo


def _own_server():
    root = Path(__file__).resolve().parent.parent
    tmp = tempfile.mkdtemp(prefix="cmi-api-")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    env = {**os.environ, "PORT": str(port), "HOST": "127.0.0.1", "PGLITE_DIR": f"{tmp}/pg", "OUTBOX_DIR": f"{tmp}/outbox"}
    env.pop("DATABASE_URL", None)
    env.pop("SMTP_HOST", None)
    proc = subprocess.Popen(["npx", "tsx", "server/index.ts"], cwd=root, env=env,
                            stdout=open(f"{tmp}/server.log", "w"), stderr=subprocess.STDOUT)
    atexit.register(lambda: (proc.terminate(), proc.wait(), shutil.rmtree(tmp, ignore_errors=True)))
    base = f"http://127.0.0.1:{port}"
    for _ in range(120):
        try:
            urllib.request.urlopen(base + "/api/health", timeout=1)
            return base
        except Exception:
            time.sleep(0.25)
    sys.exit("server didn't start; see " + tmp + "/server.log")


BASE = sys.argv[1].rstrip("/") if len(sys.argv) > 1 else _own_server()
results = []


def req(method, path, body=None, token=None, raw=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    r = urllib.request.Request(BASE + path, data=data, method=method)
    r.add_header("Content-Type", "application/json")
    r.add_header("User-Agent", "gs-e2e")
    if token:
        r.add_header("X-Admin-Token", token)
    try:
        with urllib.request.urlopen(r, timeout=15) as resp:
            txt = resp.read().decode()
            return resp.status, (json.loads(txt) if "json" in resp.headers.get("Content-Type", "") else txt), resp.headers
    except urllib.error.HTTPError as e:
        txt = e.read().decode()
        try:
            return e.code, json.loads(txt), e.headers
        except Exception:
            return e.code, txt, e.headers


def check(name, cond, info=""):
    results.append((name, bool(cond), info))
    print(("PASS " if cond else "FAIL ") + name + (f"  -- {info}" if info and not cond else ""))


FUT = date.today() + timedelta(days=30)
D = lambda n: (FUT + timedelta(days=n)).isoformat()

def make(**kw):
    body = dict(title="Test", organizer="Org", duration_min=60, start_date=D(0), end_date=D(2),
                day_start=9, day_end=17, tz="America/New_York", notes="")
    body.update(kw)
    return req("POST", "/api/events", body)


def slot(ev, day_idx, hhmm):
    h, m = map(int, hhmm.split(":"))
    mins = ev["grid"]["minutes"]
    return ev["grid"]["days"][day_idx]["slots"][mins.index(h * 60 + m)]


def span(ev, day_idx, a, b):
    """all slot starts from a (incl) to b (excl), HH:MM"""
    out, ah, am = [], *map(int, a.split(":"))
    t = ah * 60 + am
    bh, bm = map(int, b.split(":"))
    while t < bh * 60 + bm:
        out.append(slot(ev, day_idx, f"{t//60}:{t%60:02d}"))
        t += 30
    return out


def get(eid, token=None):
    return req("GET", f"/api/events/{eid}", token=token)[1]


# ---------------------------------------------------------------- 1. create validation
print("\n== Create-event validation ==")
s, b, _ = make(); check("valid event creates (201)", s == 201 and "id" in b and "admin_token" in b, b)
s, b, _ = make(title=""); check("empty title rejected", s == 400, b)
s, b, _ = make(title="   "); check("whitespace title rejected", s == 400, b)
s, b, _ = make(organizer=""); check("empty organizer rejected", s == 400, b)
s, b, _ = make(title="x" * 121); check("121-char title rejected", s == 400, b)
s, b, _ = make(end_date=D(-1)); check("end before start rejected", s == 400, b)
s, b, _ = make(end_date=D(31)); check(">31 days rejected", s == 400, b)
s, b, _ = make(end_date=D(30)); check("exactly 31 days ok", s == 201, b)
s, b, _ = make(day_start=17, day_end=9); check("latest < earliest rejected", s == 400, b)
s, b, _ = make(day_start=9, day_end=9); check("latest == earliest rejected", s == 400, b)
s, b, _ = make(duration_min=45); check("45-min duration rejected", s == 400, b)
s, b, _ = make(duration_min=0); check("0 duration rejected", s == 400, b)
s, b, _ = make(duration_min=600, day_start=9, day_end=17); check("duration > window rejected", s == 400, b)
s, b, _ = make(duration_min="abc"); check("non-numeric duration rejected", s == 400, b)
s, b, _ = make(start_date="2027-02-30"); check("invalid date rejected", s == 400, b)
s, b, _ = make(start_date=None); check("missing date rejected", s == 400, b)
s, b, _ = make(tz="Not/AZone");
tzfallback = s == 201 and get(b["id"])["tz"]
check("bad tz -> falls back to UTC (silently)", tzfallback == "UTC", tzfallback)
past = (date.today() - timedelta(days=10)).isoformat()
s, b, _ = make(start_date=past, end_date=past)
check("event entirely in the past is rejected", s == 400, f"status={s}")
s, b, _ = req("POST", "/api/events", raw=b"not json"); check("garbage JSON -> 400", s == 400, b)
s, b, _ = req("POST", "/api/events", raw=b"[1,2]"); check("JSON array -> 400", s == 400, b)
s, b, _ = make(title="<img src=x onerror=alert(1)>"); check("HTML title stored (escaped on render)", s == 201)

# ---------------------------------------------------------------- 2. basic flow / ranking
print("\n== Ranking ==")
s, c, _ = make(duration_min=60); eid, tok = c["id"], c["admin_token"]
ev = get(eid)
check("no responses -> no suggestions", ev["suggestions"] == [])
check("grid has 3 days x 16 slots", len(ev["grid"]["days"]) == 3 and len(ev["grid"]["minutes"]) == 16)
check("admin flag false without token", ev["is_admin"] is False)
check("admin flag true with token", get(eid, tok)["is_admin"] is True)
check("admin flag false with wrong token", get(eid, "nope")["is_admin"] is False)

# Alice 9-12 day0, Bob 10-13 day0, Cara 11-14 day0 -> everyone 11-12
req("POST", f"/api/events/{eid}/availability", {"name": "Alice", "slots": span(ev, 0, "9:00", "12:00")})
req("POST", f"/api/events/{eid}/availability", {"name": "Bob", "slots": span(ev, 0, "10:00", "13:00")})
req("POST", f"/api/events/{eid}/availability", {"name": "Cara", "slots": span(ev, 0, "11:00", "14:00")})
ev = get(eid)
top = ev["suggestions"][0]
check("common hour found (11:00 all 3)", top["start"] == slot(ev, 0, "11:00") and top["count"] == 3, top)
check("suggestions don't overlap each other",
      all(abs(a["start"] - b["start"]) >= 3600 for i, a in enumerate(ev["suggestions"]) for b in ev["suggestions"][i+1:]))
check("at most 5 suggestions", len(ev["suggestions"]) <= 5)

# ---------------------------------------------------------------- 3. no time in common
print("\n== No common time ==")
s, c, _ = make(duration_min=60); eid2 = c["id"]; ev = get(eid2)
req("POST", f"/api/events/{eid2}/availability", {"name": "A", "slots": span(ev, 0, "9:00", "11:00")})
req("POST", f"/api/events/{eid2}/availability", {"name": "B", "slots": span(ev, 0, "10:00", "12:00")})
req("POST", f"/api/events/{eid2}/availability", {"name": "C", "slots": span(ev, 1, "14:00", "16:00")})
ev = get(eid2)
top = ev["suggestions"][0]
check("no all-free time -> best partial overlap first (2/3)", top["count"] == 2 and top["total"] == 3, top)
check("busy list names who can't make it", top["busy"] == ["C"], top)
check("1/3 options still listed after 2/3", any(x["count"] == 1 for x in ev["suggestions"]))

# Nobody overlaps at all
s, c, _ = make(duration_min=60); e3 = c["id"]; ev = get(e3)
req("POST", f"/api/events/{e3}/availability", {"name": "A", "slots": span(ev, 0, "9:00", "10:00")})
req("POST", f"/api/events/{e3}/availability", {"name": "B", "slots": span(ev, 1, "9:00", "10:00")})
ev = get(e3)
check("zero overlap -> 1/2 options offered", ev["suggestions"] and ev["suggestions"][0]["count"] == 1, ev["suggestions"])

# Overlap shorter than duration
s, c, _ = make(duration_min=120); e4 = c["id"]; ev = get(e4)
req("POST", f"/api/events/{e4}/availability", {"name": "A", "slots": span(ev, 0, "9:00", "10:00")})
req("POST", f"/api/events/{e4}/availability", {"name": "B", "slots": span(ev, 0, "9:00", "10:00")})
ev = get(e4)
check("free windows shorter than duration -> no full-duration option", ev["suggestions"] == [], ev["suggestions"])

# Someone who is free never
s, c, _ = make(duration_min=60); e5 = c["id"]; ev = get(e5)
req("POST", f"/api/events/{e5}/availability", {"name": "A", "slots": span(ev, 0, "9:00", "12:00")})
s, b, _ = req("POST", f"/api/events/{e5}/availability", {"name": "Nope", "slots": []})
ev = get(e5)
check("empty availability allowed (\"can't make any\")", s == 200)
check("...and counts toward total", ev["suggestions"][0]["total"] == 2 and ev["suggestions"][0]["busy"] == ["Nope"])

# Partial attendance: a 4-hour event, three people free all day, Sam free 2-4pm only
print("\n== Drop-in / partial attendance ==")
s, c, _ = make(duration_min=240); e6, t6 = c["id"], c["admin_token"]; ev = get(e6)
check("events default to whole-time attendance", ev["min_stay_min"] == 0, ev.get("min_stay_min"))
for n in "ABC":
    req("POST", f"/api/events/{e6}/availability", {"name": n, "slots": span(ev, 0, "9:00", "17:00")})
req("POST", f"/api/events/{e6}/availability", {"name": "Sam", "slots": span(ev, 0, "14:00", "16:00")})
ev = get(e6); top = ev["suggestions"][0]
check("someone free for part of it isn't counted as coming", top["count"] == 3 and top["full"] == 3 and "Sam" in top["busy"], top)
check("ties go to the option a partial attendee can come to most of",
      top["start"] == slot(ev, 0, "12:00") and top["part"] == [{"name": "Sam", "start": slot(ev, 0, "14:00"), "end": slot(ev, 0, "16:00")}], top)
s, b, _ = req("POST", f"/api/events/{e6}/details", {"title": "Test", "min_stay_min": 120}, token=t6)
ev = get(e6); top = ev["suggestions"][0]
check("organizer can make it a drop-in event", s == 200 and ev["min_stay_min"] == 120, b)
check("drop-in: free for the minimum counts as coming", top["count"] == 4 and top["full"] == 3 and "Sam" in top["free"] and top["busy"] == [], top)
req("POST", f"/api/events/{e6}/details", {"title": "Test", "min_stay_min": 150}, token=t6)
ev = get(e6); top = ev["suggestions"][0]
check("drop-in: free for less than the minimum doesn't count", top["count"] == 3 and "Sam" in top["busy"] and top["part"], top)
req("POST", f"/api/events/{e6}/details", {"title": "Renamed"}, token=t6)
check("editing the name keeps the drop-in minimum", get(e6)["min_stay_min"] == 150)
for bad in (20, 45, 270, -30, "x"):
    s, b, _ = req("POST", f"/api/events/{e6}/details", {"title": "Test", "min_stay_min": bad}, token=t6)
    check(f"drop-in minimum {bad!r} rejected", s == 400, f"status={s} {b}")
s, c, _ = make(duration_min=240, min_stay_min=60); check("create a drop-in event", "id" in c and get(c["id"])["min_stay_min"] == 60, c)
s, c, _ = make(duration_min=240, min_stay_min=240); check("minimum = whole length means whole time", "id" in c and get(c["id"])["min_stay_min"] == 0, c)
s, c, _ = make(duration_min=240, min_stay_min=300); check("minimum longer than the event rejected", s == 400, c)
req("POST", f"/api/events/{e6}/details", {"title": "Test", "min_stay_min": 120}, token=t6)
req("POST", f"/api/events/{e6}/finalize", {"start": slot(ev, 0, "12:00")}, token=t6)
f = get(e6)["final"]
check("locked-in time says who's coming and who drops in",
      f["count"] == 4 and f["full"] == 3 and f["part"] and f["part"][0]["name"] == "Sam" and f["busy"] == [], f)

# ---------------------------------------------------------------- 4. availability edge cases
print("\n== Availability edge cases ==")
ev = get(eid)
s, b, _ = req("POST", f"/api/events/{eid}/availability", {"name": "alice", "slots": span(ev, 1, "9:00", "10:00")})
ev = get(eid)
names = [r["name"] for r in ev["responses"]]
check("same name, different case -> updates (no duplicate)", names.count("alice") + names.count("Alice") == 1, names)
s, b, _ = req("POST", f"/api/events/{eid}/availability", {"name": "  ", "slots": []}); check("blank name rejected", s == 400)
s, b, _ = req("POST", f"/api/events/{eid}/availability", {"name": "X", "slots": "nope"}); check("non-list slots rejected", s == 400)
s, b, _ = req("POST", f"/api/events/{eid}/availability", {"name": "Out", "slots": [123, 999999999999, "abc", None, slot(ev, 0, "9:00")]})
check("out-of-grid / junk slots silently dropped", s == 200 and b["saved"] == 1, b)
s, b, _ = req("POST", "/api/events/doesnotexist/availability", {"name": "X", "slots": []}); check("unknown event 404", s == 404)
s, b, _ = req("POST", f"/api/events/{eid}/availability", {"name": "<script>alert(1)</script>", "slots": []})
check("HTML name accepted (must be escaped client-side)", s == 200)

# ---------------------------------------------------------------- 5. finalize
print("\n== Lock in ==")
ev = get(eid)
st = slot(ev, 0, "11:00")
s, b, _ = req("POST", f"/api/events/{eid}/finalize", {"start": st}); check("finalize w/o token -> 403", s == 403)
s, b, _ = req("POST", f"/api/events/{eid}/finalize", {"start": st}, token="wrong"); check("finalize wrong token -> 403", s == 403)
s, b, _ = req("POST", f"/api/events/{eid}/finalize", {"start": slot(ev, 0, "16:30")}, token=tok)
check("finalize block running past window -> 400", s == 400, b)
s, b, _ = req("POST", f"/api/events/{eid}/finalize", {"start": st + 60}, token=tok); check("finalize off-grid time -> 400", s == 400)
s, b, _ = req("POST", f"/api/events/{eid}/finalize", {"start": "abc"}, token=tok); check("finalize non-numeric start -> 400 (not 500)", s == 400, f"status={s} {b}")
s, b, _ = req("POST", f"/api/events/{eid}/finalize", {"start": st}, token=tok); check("finalize ok", s == 200)
ev = get(eid); check("final shows in payload", ev["final"] and ev["final"]["start"] == st and ev["final"]["end"] == st + 3600)
s, b, _ = req("POST", f"/api/events/{eid}/availability", {"name": "Latecomer", "slots": span(ev, 2, "9:00", "12:00")})
check("responses after lock-in are blocked (409)", s == 409, f"status={s}")

# ---------------------------------------------------------------- 6. ics
print("\n== Calendar file ==")
s, b, h = req("GET", f"/api/events/{eid}/invite.ics")
check(".ics ok after finalize", s == 200 and "BEGIN:VEVENT" in b and h["Content-Type"].startswith("text/calendar"))
dt = datetime.fromtimestamp(st, timezone.utc).strftime("%Y%m%dT%H%M%SZ")
check(".ics DTSTART matches final", f"DTSTART:{dt}" in b)
check(".ics uses CRLF", "\r\n" in b)
s, b, _ = req("GET", f"/api/events/{eid}/invite.ics?start=abc"); check(".ics ?start=abc -> 400 (not 500)", s == 400, f"status={s}")
s, b, _ = req("GET", f"/api/events/{eid2}/invite.ics"); check(".ics before finalize -> 404", s == 404)
req("POST", f"/api/events/{eid}/finalize", {"start": None}, token=tok)
check("unlock clears final", get(eid)["final"] is None)
s, b, _ = req("POST", f"/api/events/{eid}/availability", {"name": "Latecomer", "slots": span(ev, 2, "9:00", "12:00")})
check("responses reopen after unlock", s == 200, f"status={s}")

# ---------------------------------------------------------------- 7. DST
print("\n== Time zones / DST ==")
# find next US spring-forward (2nd Sunday of March)
y = date.today().year + (1 if date.today().month > 3 else 0)
d = date(y, 3, 8)
while d.weekday() != 6: d += timedelta(days=1)
s, c, _ = make(start_date=d.isoformat(), end_date=d.isoformat(), day_start=0, day_end=5, duration_min=60)
ev = get(c["id"])
sl = ev["grid"]["days"][0]["slots"]
mins = ev["grid"]["minutes"]
missing = [mins[i] for i, x in enumerate(sl) if x is None]
check("spring-forward: 2:00 & 2:30 slots marked nonexistent", missing == [120, 150], missing)
a = sl[mins.index(90)]; b_ = sl[mins.index(180)]
check("1:30 -> 3:00 local is 30 real minutes", b_ - a == 1800)
s, c, _ = make(tz="Asia/Kolkata", day_start=9, day_end=10, duration_min=30); ev = get(c["id"])
first = ev["grid"]["days"][0]["slots"][0]
check("half-hour tz (Kolkata) 9:00 local -> 03:30 UTC", datetime.fromtimestamp(first, timezone.utc).strftime("%H:%M") == "03:30")
s, c, _ = make(day_start=22, day_end=24, duration_min=120, end_date=D(1)); ev = get(c["id"])
req("POST", f"/api/events/{c['id']}/availability", {"name": "Owl", "slots": span(ev, 0, "22:00", "24:00") if False else ev["grid"]["days"][0]["slots"]})
ev = get(c["id"])
check("late-night 10pm-midnight window works", ev["suggestions"] and ev["suggestions"][0]["count"] == 1, ev["suggestions"])

# ---------------------------------------------------------------- 8. misc HTTP
print("\n== HTTP / routing ==")
s, b, _ = req("GET", "/"); check("home page 200", s == 200 and ("<form" in b or 'id="root"' in b))
s, b, _ = req("GET", f"/e/{eid}"); check("event page 200", s == 200)
s, b, _ = req("GET", "/static/../server.py"); check("path traversal blocked", s == 404)
s, b, _ = req("GET", "/api/events/zzzzzz"); check("unknown event 404 with message", s == 404 and "error" in b)
s, b, _ = req("GET", "/nope"); check("unknown route 404", s == 404)

# ---------------------------------------------------------------- 9. deadline
print("\n== Response deadline ==")
dl = int(time.time()) + 3
s, c, _ = make(respond_by=dl); de, dt_ = c.get("id"), c.get("admin_token")
ev = get(de)
check("event accepts respond_by", s == 201 and ev.get("respond_by") == dl, f"status={s}")
check("open before deadline", ev.get("closed_reason") is None, ev.get("closed_reason"))
s, b, _ = req("POST", f"/api/events/{de}/availability", {"name": "Early", "slots": span(ev, 0, "9:00", "12:00")})
check("save before deadline ok", s == 200, b)
s, b, _ = make(respond_by=int(time.time()) - 60); check("deadline in the past rejected", s == 400, b)
s, b, _ = make(respond_by=int(time.time()) + 400 * 86400); check("deadline after event ends rejected", s == 400, b)
s, b, _ = make(respond_by="soon"); check("non-numeric deadline rejected", s == 400, b)
time.sleep(4)
ev = get(de)
check("closed after deadline (reason given)", ev.get("closed_reason") and "deadline" in ev["closed_reason"], ev.get("closed_reason"))
s, b, _ = req("POST", f"/api/events/{de}/availability", {"name": "Late", "slots": span(ev, 0, "9:00", "12:00")})
check("save after deadline -> 409", s == 409, f"status={s} {b}")
check("suggestions still shown after deadline", len(ev["suggestions"]) > 0)
s, b, _ = req("POST", f"/api/events/{de}/deadline", {"respond_by": int(time.time()) + 3600})
check("deadline change w/o token -> 403", s == 403)
s, b, _ = req("POST", f"/api/events/{de}/deadline", {"respond_by": int(time.time()) + 3600}, token=dt_)
check("organizer extends deadline", s == 200 and get(de)["closed_reason"] is None, b)
s, b, _ = req("POST", f"/api/events/{de}/availability", {"name": "Late", "slots": span(ev, 0, "9:00", "12:00")})
check("save after extension ok", s == 200)
s, b, _ = req("POST", f"/api/events/{de}/deadline", {"respond_by": "now"}, token=dt_)
check("organizer closes now", s == 200 and get(de)["closed_reason"] is not None)
s, b, _ = req("POST", f"/api/events/{de}/deadline", {"respond_by": None}, token=dt_)
check("organizer removes deadline -> open", s == 200 and get(de)["closed_reason"] is None and get(de)["respond_by"] is None)
st2 = slot(ev, 0, "9:00")
s, b, _ = req("POST", f"/api/events/{de}/finalize", {"start": st2}, token=dt_)
check("organizer can lock in after closing", s == 200)

# ---------------------------------------------------------------- 10. past times
print("\n== Past times ==")
today = date.today().isoformat()
s, c, _ = make(start_date=today, end_date=(date.today()+timedelta(days=1)).isoformat(), day_start=0, day_end=24, duration_min=30, tz="UTC")
ev = get(c["id"])
allslots = [x for dd in ev["grid"]["days"] for x in dd["slots"] if x]
req("POST", f"/api/events/{c['id']}/availability", {"name": "A", "slots": allslots})
ev = get(c["id"])
nowts = time.time()
check("suggestions never in the past", all(x["start"] > nowts for x in ev["suggestions"]), [x["start"] for x in ev["suggestions"]][:2])
pastslot = allslots[0]
s, b, _ = req("POST", f"/api/events/{c['id']}/finalize", {"start": pastslot}, token=c["admin_token"])
check("can't lock in a time that already passed", s == 400, f"status={s}")

# ---------------------------------------------------------------- 11. overnight UX additions
print("\n== Edit details / already-over events ==")
s, c, _ = make(title="Typo nite", notes="")
eid, tok = c["id"], c["admin_token"]
s, b, _ = req("POST", f"/api/events/{eid}/details", {"title": "Game night", "notes": "42 Elm St"}, token=tok)
ev = get(eid)
check("organizer can edit name and note", s == 200 and ev["title"] == "Game night" and ev["notes"] == "42 Elm St", b)
s, b, _ = req("POST", f"/api/events/{eid}/details", {"title": "Hacked"})
check("editing details needs the organizer token", s == 403 and get(eid)["title"] == "Game night", b)
s, b, _ = req("POST", f"/api/events/{eid}/details", {"title": "  "}, token=tok)
check("can't blank the event name", s == 400, b)
req("POST", f"/api/events/{eid}/availability", {"name": "Jrodan", "slots": []})
s, b, _ = req("POST", f"/api/events/{eid}/remove", {"name": "jrodan"})
check("removing a reply needs the organizer token", s == 403 and len(get(eid)["responses"]) == 1, b)
s, b, _ = req("POST", f"/api/events/{eid}/remove", {"name": "jrodan"}, token=tok)
check("organizer removes a reply (case-insensitive)", s == 200 and get(eid)["responses"] == [], b)
s, b, _ = req("POST", f"/api/events/{eid}/remove", {"name": "nobody"}, token=tok)
check("removing an unknown name -> 404", s == 404, b)
kt = datetime.now(ZoneInfo("Pacific/Kiritimati"))  # UTC+14: its daytime today is usually over
if kt.hour >= 17:
    s, b, _ = make(start_date=kt.date().isoformat(), end_date=kt.date().isoformat(), day_start=9, day_end=17, tz="Pacific/Kiritimati")
    check("event whose times have all passed is rejected", s == 400, b)

# ---------------------------------------------------------------- email alerts
s, b, _ = make(organizer_email="not-an-email"); check("bad organizer email -> 400", s == 400, b)
s, c, _ = make(title="Mail test", organizer_email="org@example.com")
eid, tok = c["id"], c["admin_token"]
ev = get(eid)
s, b, _ = req("POST", f"/api/events/{eid}/availability", {"name": "Bo", "email": "nope@", "slots": []})
check("bad reply email -> 400", s == 400, b)
req("POST", f"/api/events/{eid}/availability", {"name": "Bo", "email": "bo@example.com", "slots": span(ev, 0, "10:00", "12:00")})
req("POST", f"/api/events/{eid}/availability", {"name": "Cy", "email": "ORG@example.com", "slots": span(ev, 0, "10:00", "12:00")})
req("POST", f"/api/events/{eid}/availability", {"name": "Di", "slots": span(ev, 0, "10:00", "12:00")})
pub, adm = get(eid), get(eid, tok)
check("emails never appear in the public event data", "example.com" not in json.dumps(pub) and pub["email_alerts"] is None)
check("organizer sees how many will get the alert (deduped)", adm["email_alerts"] and adm["email_alerts"]["count"] == 2, adm["email_alerts"])
st = slot(ev, 0, "10:00")
s, b, _ = req("POST", f"/api/events/{eid}/finalize", {"start": st}, token=tok)
check("lock-in emails everyone who left an address", s == 200 and b.get("emailed") == 2, b)
req("POST", f"/api/events/{eid}/finalize", {"start": None}, token=tok)
s, b, _ = req("POST", f"/api/events/{eid}/finalize", {"start": st}, token=tok)
check("re-locking the same time doesn't email again", s == 200 and b.get("emailed") == 0, b)
req("POST", f"/api/events/{eid}/finalize", {"start": None}, token=tok)
s, b, _ = req("POST", f"/api/events/{eid}/finalize", {"start": slot(ev, 0, "11:00")}, token=tok)
check("locking a new time emails again", s == 200 and b.get("emailed") == 2, b)

print(f"\n{sum(r[1] for r in results)}/{len(results)} passed")
for n, ok, info in results:
    if not ok:
        print("  FAILED:", n, "|", str(info)[:200])
