#!/usr/bin/env python3
"""Regenerate the README screenshots in docs/images/.

Dev-only (the app itself has no dependencies). Needs Playwright and Google Chrome:

    python3 -m venv .venv && .venv/bin/pip install playwright
    .venv/bin/python scripts/screenshots.py

It starts its own server on a spare port with a throwaway database, fills in a demo
event, and drives Chrome through the main flow. Your data.db is never touched.
"""
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "images"
TZ = "America/New_York"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_server(port, db_path):
    env = {**os.environ, "PORT": str(port), "DB_PATH": db_path, "HOST": "127.0.0.1",
           # Show the UI as on a server with email set up; nothing listens there, so nothing is sent.
           "SMTP_HOST": "127.0.0.1", "SMTP_PORT": str(free_port()),
           "OUTBOX_DIR": os.path.join(os.path.dirname(db_path), "outbox")}
    proc = subprocess.Popen([sys.executable, str(ROOT / "server.py")], env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=1)
            return proc
        except Exception:
            time.sleep(0.1)
    proc.kill()
    sys.exit("server did not start")


def post(base, path, body, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["X-Admin-Token"] = token
    req = urllib.request.Request(base + path, json.dumps(body).encode(), headers)
    return json.load(urllib.request.urlopen(req))


def seed(base):
    """Board game night next Mon–Fri, 5–11pm, with five friends' replies."""
    tz = ZoneInfo(TZ)
    today = datetime.now(tz).date()
    monday = today + timedelta(days=7 - today.weekday())
    ev = post(base, "/api/events", {
        "title": "Board game night", "organizer": "Alex", "organizer_email": "alex@example.com",
        "notes": "Alex's place, 123 Main St. Bring snacks!",
        "duration_min": 120, "day_start": 17, "day_end": 23, "tz": TZ,
        "start_date": monday.isoformat(), "end_date": (monday + timedelta(days=4)).isoformat(),
    })

    def slots(ranges):  # (weekday 0=Mon, from hour, to hour)
        out = []
        for wd, a, b in ranges:
            d = monday + timedelta(days=wd)
            t = datetime(d.year, d.month, d.day, int(a), int(a % 1 * 60), tzinfo=tz)
            end = datetime(d.year, d.month, d.day, int(b), int(b % 1 * 60), tzinfo=tz)
            while t < end:
                out.append(int(t.timestamp()))
                t += timedelta(minutes=30)
        return out

    people = {
        "Alex":   [(0, 18, 22), (2, 18, 23), (3, 19, 23)],
        "Priya":  [(1, 17, 20), (2, 19, 22), (3, 18, 21)],
        "Sam":    [(2, 18.5, 22), (3, 17, 20.5), (4, 19, 23)],
        "Jordan": [(0, 19, 22), (2, 19, 23), (4, 17, 21)],
        "Mei":    [(2, 19, 21.5), (3, 19, 22), (1, 18, 21)],
    }
    emails = {"Priya": "priya@example.com", "Sam": "sam@example.com", "Mei": "mei@example.com"}
    for name, ranges in people.items():
        post(base, f"/api/events/{ev['id']}/availability",
             {"name": name, "email": emails.get(name, ""), "slots": slots(ranges)})
    return ev


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    with tempfile.TemporaryDirectory() as tmp:
        server = start_server(port, os.path.join(tmp, "shots.db"))
        try:
            ev = seed(base)
            event_url = f"{base}/e/{ev['id']}"
            with sync_playwright() as p:
                browser = p.chromium.launch(channel="chrome")
                ctx = browser.new_context(viewport={"width": 1200, "height": 860},
                                          device_scale_factor=2, timezone_id=TZ,
                                          color_scheme="dark")
                page = ctx.new_page()

                # 1. Create an event
                page.goto(base + "/")
                page.fill("input[placeholder^='e.g.']", "Board game night")
                page.fill("input[placeholder='Alex']", "Alex")
                page.get_by_text("More options").click()
                page.fill("#organizer_email", "alex@example.com")
                page.get_by_role("button", name="2 h", exact=True).click()
                page.get_by_role("button", name="Next week").click()
                page.wait_for_timeout(300)
                page.evaluate("window.scrollTo(0, 0)")
                page.wait_for_timeout(200)
                page.screenshot(path=OUT / "01-create.png")

                # 2. A friend types their availability
                page.goto(event_url)
                page.wait_for_selector("#name")
                page.fill("#name", "Taylor")
                page.locator("#name").press("Tab")
                page.fill("#email", "taylor@example.com")
                page.wait_for_selector("#quick-text", state="visible")
                page.fill("#quick-text", "Wednesday and Thursday evenings, Friday after 7pm")
                page.wait_for_timeout(600)
                page.locator("#edit-area").scroll_into_view_if_needed()
                page.locator("#edit-area").screenshot(path=OUT / "02-type-availability.png")

                # 3. Organizer sees the best times
                org = ctx.new_page()
                org.goto(f"{event_url}#admin={ev['admin_token']}")
                org.wait_for_selector("#suggestions li")
                org.wait_for_timeout(400)
                org.locator("#best").screenshot(path=OUT / "03-best-times.png")
                card = org.locator("section.card", has=org.locator("#group-grid"))
                card.evaluate("el => el.querySelectorAll('.grid-scroll').forEach(g => g.style.maxHeight = 'none')")
                card.scroll_into_view_if_needed()
                card.screenshot(path=OUT / "04-group-grid.png")

                # 4. Locked in, with calendar buttons
                org.locator("#suggestions li").first.get_by_role("button", name="Lock in").click()
                org.wait_for_selector("#final", state="visible")
                org.wait_for_timeout(400)
                org.locator("#final").screenshot(path=OUT / "05-locked-in.png")

                # 5. Phone view of the quick Yes / No poll
                phone = browser.new_context(viewport={"width": 390, "height": 844},
                                            device_scale_factor=3, is_mobile=True,
                                            has_touch=True, timezone_id=TZ, color_scheme="dark")
                ev2 = seed(base)
                m = phone.new_page()
                m.goto(f"{base}/e/{ev2['id']}")
                m.fill("#name", "Taylor")
                m.locator("#name").press("Tab")
                m.wait_for_selector("#poll-list li", state="visible")
                m.locator("#poll").scroll_into_view_if_needed()
                m.wait_for_timeout(400)
                m.screenshot(path=OUT / "06-phone-poll.png")

                browser.close()
        finally:
            server.terminate()
    for f in sorted(OUT.glob("*.png")):
        print(f.relative_to(ROOT), f"{f.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
