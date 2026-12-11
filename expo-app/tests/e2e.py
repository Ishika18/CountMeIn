#!/usr/bin/env python3
"""End-to-end user-experience tests for the Expo web build, in real Chrome.

    npm run build:web                      # once (and after UI changes)
    ../.venv/bin/python tests/e2e.py       # needs Playwright + Google Chrome (see README)

Starts its own server on a spare port with a throwaway database, then plays the whole story:
an organizer on a laptop and two friends on phones (touch, dark mode, another time zone).
Screenshots of every step go to tests/e2e-shots/ for a human (or agent) to look at.
"""
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / "tests" / "e2e-shots"
results = []
console_errors = []


def check(name, cond, info=""):
    results.append((name, bool(cond), info))
    print(("PASS " if cond else "FAIL ") + name + (f"  -- {info}" if info and not cond else ""), flush=True)


def soft(name, fn):
    """Run a step; a failure is recorded but the story continues."""
    try:
        fn()
        check(name, True)
    except Exception as e:  # noqa: BLE001
        check(name, False, str(e).splitlines()[0][:300])


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_server(port, tmp):
    env = {**os.environ, "PORT": str(port), "HOST": "127.0.0.1", "PGLITE_DIR": f"{tmp}/pg",
           "OUTBOX_DIR": f"{tmp}/outbox", "WEB_DIR": str(ROOT / "dist")}
    env.pop("DATABASE_URL", None)
    proc = subprocess.Popen(["npx", "tsx", "server/index.ts"], cwd=ROOT, env=env,
                            stdout=open(f"{tmp}/server.log", "w"), stderr=subprocess.STDOUT)
    for _ in range(100):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1)
            return proc
        except Exception:  # noqa: BLE001
            time.sleep(0.2)
    raise SystemExit("server didn't start: " + open(f"{tmp}/server.log").read())


def shot(page, name, full=True):
    SHOTS.mkdir(parents=True, exist_ok=True)
    page.wait_for_timeout(350)  # let toasts/animations settle
    page.screenshot(path=str(SHOTS / f"{name}.png"), full_page=full)


def watch(page, who):
    page.on("console", lambda m: m.type == "error" and console_errors.append(f"{who}: {m.text}"))
    page.on("pageerror", lambda e: console_errors.append(f"{who}: {e}"))
    page.on("dialog", lambda d: d.accept())  # confirm() dialogs: say yes


def no_sideways_scroll(page):
    return page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")


def toast_text(page):
    return page.get_by_test_id("toast").inner_text()


def main():
    if not (ROOT / "dist" / "index.html").exists():
        raise SystemExit("Build the web app first: npm run build:web")
    tmp = tempfile.mkdtemp(prefix="cmi-e2e-")
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    server = start_server(port, tmp)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome")
            run(browser, base, tmp)
            browser.close()
    finally:
        server.terminate()
    if console_errors:
        print("\nConsole errors:\n  " + "\n  ".join(console_errors[:20]))
    check("no console errors in any browser", not console_errors, "; ".join(console_errors[:3]))
    passed = sum(ok for _, ok, _ in results)
    print(f"\n{passed}/{len(results)} passed")
    failed = [n for n, ok, _ in results if not ok]
    if failed:
        print("  FAILED: " + " | ".join(failed))
    print(f"Screenshots: {SHOTS}")
    sys.exit(1 if failed else 0)


def run(browser, base, tmp):
    TZ_ORG = "America/New_York"
    org_ctx = browser.new_context(viewport={"width": 1280, "height": 900}, timezone_id=TZ_ORG, color_scheme="light")
    org = org_ctx.new_page()
    watch(org, "organizer")

    # ------------------------------------------------------------ create page
    org.goto(base + "/")
    expect(org.get_by_text("Find a time that works for")).to_be_visible()
    check("home page has no sideways scroll (desktop)", no_sideways_scroll(org))
    org.get_by_test_id("create").click()
    soft("empty submit says what's missing, right under the field",
         lambda: expect(org.get_by_text("Give your event a name.")).to_be_visible())
    org.get_by_test_id("title").fill("Board game night")
    org.get_by_test_id("create").click()
    soft("missing name is called out", lambda: expect(org.get_by_text("Add your name so friends know who invited them.")).to_be_visible())
    org.get_by_test_id("organizer").fill("Alex")
    org.get_by_test_id("organizer_email").fill("alex@")
    org.get_by_test_id("create").click()
    soft("bad email is called out", lambda: expect(org.get_by_text("That email doesn't look right (or leave it blank).")).to_be_visible())
    org.get_by_test_id("organizer_email").fill("alex@example.com")
    org.get_by_test_id("notes-toggle").click()
    org.get_by_test_id("notes").fill("At Sam's place — bring snacks")
    org.get_by_test_id("range-nextweek").click()
    org.get_by_test_id("hours-17-23").click()
    soft("summary reads back the choices", lambda: expect(org.get_by_test_id("summary")).to_contain_text("2 h"))
    # Too long for the hours → warning before submitting
    org.get_by_test_id("dur-other").click()
    org.get_by_role("button", name="8 h", exact=True).click()
    soft("event that doesn't fit the hours warns right away",
         lambda: expect(org.get_by_test_id("summary")).to_contain_text("doesn't fit"))
    org.get_by_test_id("dur-120").click()
    # Custom dates via the calendar sheet
    org.get_by_test_id("pick-dates").click()
    soft("calendar sheet opens", lambda: expect(org.get_by_test_id("calendar-done")).to_be_visible())
    org.get_by_role("button", name="Cancel").click()
    shot(org, "01-create")
    org.get_by_test_id("create").click()
    org.wait_for_url(re.compile(r"/e/[\w-]+$"))
    event_url = org.url
    eid = event_url.rsplit("/", 1)[1]
    expect(org.get_by_test_id("event-title")).to_have_text("Board game night")
    check("organizer lands on their event", True)
    soft("organizer sees 'Your event' and the invite box",
         lambda: (expect(org.get_by_text("Your event", exact=True)).to_be_visible(), expect(org.get_by_test_id("copy-link")).to_be_visible()))
    soft("note shows on the event", lambda: expect(org.get_by_text("At Sam's place — bring snacks")).to_be_visible())
    soft("organizer's name is filled in", lambda: expect(org.get_by_test_id("name")).to_have_value("Alex"))

    # ------------------------------------------------------------ organizer types availability
    org.get_by_test_id("quick-text").fill("Monday and Wednesday after 6pm, Friday 7-10pm")
    soft("typed text is understood (chips)", lambda: expect(org.get_by_test_id("quick-out")).to_contain_text("Monday"))
    soft("button offers to fill the grid", lambda: expect(org.get_by_test_id("quick-apply")).to_have_text("Fill in grid"))
    org.get_by_test_id("quick-apply").click()
    soft("unsaved state is obvious", lambda: expect(org.get_by_test_id("save-status")).to_contain_text("not saved yet"))
    shot(org, "02-organizer-typed")
    org.get_by_test_id("save").click()
    soft("organizer's first save points to sharing the link",
         lambda: expect(org.get_by_test_id("toast")).to_contain_text("send the invite link"))
    soft("organizer appears in everyone's availability", lambda: expect(org.get_by_test_id("resp-count")).to_contain_text("1 person has replied"))

    # Drag on the grid to add a block (mouse)
    cells = org.get_by_test_id("my-grid-cells")
    cells.scroll_into_view_if_needed()
    box = cells.bounding_box()
    before = org.get_by_test_id("save-status").inner_text()
    org.mouse.move(box["x"] + 5, box["y"] + 3)
    org.mouse.down()
    org.mouse.move(box["x"] + 5, box["y"] + 50, steps=6)
    org.mouse.up()
    soft("dragging on the grid changes my times",
         lambda: expect(org.get_by_test_id("save-status")).not_to_have_text(before))
    org.get_by_test_id("save").click()
    org.wait_for_timeout(600)

    # ------------------------------------------------------------ friend 1: phone, other time zone, dark mode
    phone_opts = dict(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                      color_scheme="dark")
    sam_ctx = browser.new_context(timezone_id="America/Los_Angeles", **phone_opts)
    sam = sam_ctx.new_page()
    watch(sam, "sam")
    sam.goto(event_url)
    soft("friend sees who invited them", lambda: expect(sam.get_by_text("Alex invited you")).to_be_visible())
    soft("friend in another zone gets 'your time' hints",
         lambda: expect(sam.get_by_text(re.compile("you're in Los Angeles"))).to_be_visible())
    check("event page has no sideways scroll (phone)", no_sideways_scroll(sam))
    soft("friend only gets a small share button, not the organizer's box",
         lambda: (expect(sam.get_by_test_id("copy-link")).to_have_text(re.compile("Share this link")), expect(sam.get_by_test_id("share-link")).to_have_count(0)))
    shot(sam, "03-friend-phone-first-visit")
    sam.get_by_test_id("save").click()
    soft("saving without a name asks for the name", lambda: expect(sam.get_by_test_id("toast")).to_contain_text("Add your name"))
    sam.get_by_test_id("name").fill("Sam")
    sam.get_by_test_id("quick-text").fill("monday 6-9pm and friday evening")
    sam.get_by_test_id("quick-apply").tap()
    sam.get_by_test_id("save").tap()
    soft("friend's save is confirmed", lambda: expect(sam.get_by_test_id("toast")).to_contain_text("saved"))
    soft("saved status tells them they can come back",
         lambda: expect(sam.get_by_test_id("save-status")).to_contain_text("Come back to this link anytime"))

    # ------------------------------------------------------------ friend 2: quick yes/no poll
    jo_ctx = browser.new_context(timezone_id=TZ_ORG, **{**phone_opts, "color_scheme": "light"})
    jo = jo_ctx.new_page()
    watch(jo, "jordan")
    jo.goto(event_url)
    soft("third person gets the quick yes/no poll", lambda: expect(jo.get_by_test_id("poll")).to_be_visible())
    soft("the grid is tucked away behind 'Show the grid'",
         lambda: (expect(jo.get_by_test_id("my-grid")).to_have_count(0), expect(jo.get_by_test_id("poll-toggle")).to_have_text("Show the grid")))
    soft("best-so-far shows at the top", lambda: expect(jo.get_by_test_id("best-peek")).to_be_visible())
    shot(jo, "04-friend-poll")
    jo.get_by_test_id("name").fill("Jordan")
    jo.get_by_test_id("email").fill("jordan@example.com")
    polls = jo.locator('[data-testid^="poll-"]').filter(has=jo.get_by_role("button", name="Yes"))
    n_opts = polls.count()
    check("poll offers a few options", 1 <= n_opts <= 4, n_opts)
    polls.nth(0).get_by_role("button", name="Yes").tap()
    soft("yes is shown as picked", lambda: expect(polls.nth(0).get_by_role("button", name="Yes")).to_have_attribute("aria-pressed", "true"))
    soft("save bar or status counts the answers", lambda: expect(jo.get_by_test_id("save-status")).to_contain_text("1 yes"))
    jo.get_by_test_id("save").tap()
    if n_opts > 1:
        soft("skipped options are explained after saving",
             lambda: expect(jo.get_by_test_id("toast")).to_contain_text("can't make it"))
    jo.get_by_test_id("poll-toggle").tap()
    soft("'Show the grid' reveals the grid", lambda: expect(jo.get_by_test_id("my-grid")).to_be_visible())
    check("poll page has no sideways scroll (phone)", no_sideways_scroll(jo))
    shot(jo, "05-friend-after-save")

    # ------------------------------------------------------------ organizer: live update, lock in
    org.wait_for_timeout(200)
    org.reload()
    soft("organizer sees 3 replies", lambda: expect(org.get_by_test_id("resp-count")).to_contain_text("3 people have replied"))
    soft("best times are ranked", lambda: expect(org.get_by_test_id("sugg-0")).to_be_visible())
    # tap a heatmap cell → who's free
    org.get_by_test_id("group-grid-cells").scroll_into_view_if_needed()
    hb = org.get_by_test_id("group-grid-cells").bounding_box()
    org.mouse.click(hb["x"] + 4, hb["y"] + 4)
    soft("tapping the heatmap says who's free", lambda: expect(org.get_by_test_id("cell-info")).to_contain_text("free"))
    # focus one person
    org.get_by_role("button", name=re.compile(r"^Sam")).first.click()
    soft("tapping a name shows just their times", lambda: expect(org.get_by_test_id("resp-count")).to_contain_text("Showing only Sam"))
    org.get_by_role("button", name=re.compile(r"^Sam")).first.click()
    shot(org, "06-organizer-ranked")
    org.get_by_test_id("peek-lock").click()
    soft("lock in shows the final time", lambda: expect(org.get_by_test_id("final")).to_be_visible())
    soft("lock-in toast mentions the emailed invites", lambda: expect(org.get_by_test_id("toast")).to_contain_text("Locked in"))
    soft("organizer gets 'Tell the group'", lambda: expect(org.get_by_test_id("tell-group")).to_be_visible())
    soft("replies are closed once locked", lambda: expect(org.get_by_test_id("closed-note")).to_be_visible())
    shot(org, "07-locked-in")
    outbox = Path(tmp) / "outbox"
    org.wait_for_timeout(800)
    n_mail = len(list(outbox.glob("*.eml"))) if outbox.exists() else 0
    check("emails go to the organizer and the friend who left one (2)", n_mail == 2, n_mail)

    # friend sees it live (polls every 15 s) — reload to be quick
    sam.reload()
    soft("friend sees the final time", lambda: expect(sam.get_by_test_id("final-when")).to_be_visible())
    soft("friend gets calendar buttons", lambda: expect(sam.get_by_role("link", name="Add to Google Calendar")).to_be_visible())
    soft("friend can't edit times any more", lambda: expect(sam.get_by_test_id("closed-note")).to_contain_text("locked in"))
    shot(sam, "08-friend-final")
    status, body = fetch(f"{base}/api/events/{eid}/invite.ics")
    check("calendar file downloads", status == 200 and "BEGIN:VEVENT" in body)
    status, page_html = fetch(f"{base}/e/{eid}")
    check("link preview says the event name", "Board game night" in page_html)

    # ------------------------------------------------------------ organizer: change time, settings
    org.get_by_test_id("unlock").click()
    soft("'Change time' unlocks", lambda: expect(org.get_by_test_id("final")).to_have_count(0))
    org.get_by_test_id("admin-toggle").click()
    org.get_by_test_id("edit-title").fill("Board game night 🎲")
    org.get_by_test_id("details-save").click()
    soft("renaming updates the page", lambda: expect(org.get_by_test_id("event-title")).to_have_text("Board game night 🎲"))
    org.get_by_test_id("deadline-now").click()
    soft("close now closes replies", lambda: expect(org.get_by_test_id("closed-note")).to_contain_text("reopen"))
    org.get_by_test_id("deadline-clear").click()
    soft("reopen replies works", lambda: expect(org.get_by_test_id("closed-note")).to_have_count(0))
    org.get_by_role("button", name="Remove Jordan's reply").click()
    soft("organizer can remove a reply", lambda: expect(org.get_by_test_id("resp-count")).to_contain_text("2 people have replied"))
    shot(org, "09-organizer-settings")

    # ------------------------------------------------------------ home page remembers your events
    org.goto(base + "/")
    soft("home page lists your events", lambda: expect(org.get_by_test_id("mine")).to_contain_text("Board game night"))
    org.get_by_test_id("mine").get_by_role("link").first.click()
    org.wait_for_url(re.compile(r"/e/"))
    soft("your event opens from the list", lambda: expect(org.get_by_test_id("event-title")).to_be_visible())

    # ------------------------------------------------------------ bad link
    bad = org_ctx.new_page()  # not watched: the 404 from the API is the point here
    bad.goto(base + "/e/doesnotexist")
    soft("a bad link explains itself", lambda: expect(bad.get_by_text("This event doesn't exist (check the link).")).to_be_visible())

    # organizer link on another device
    other = browser.new_context(viewport={"width": 1280, "height": 900}, timezone_id=TZ_ORG).new_page()
    watch(other, "organizer-2nd-device")
    token = org.evaluate(f"() => localStorage.getItem('gs:admin:{eid}')")
    other.goto(f"{base}/e/{eid}#admin={token}")
    soft("private organizer link works on another device", lambda: expect(other.get_by_text("Your event", exact=True)).to_be_visible())
    check("organizer token is removed from the address bar", "#admin" not in other.url)


def fetch(url):
    try:
        with urllib.request.urlopen(url, timeout=10) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()


if __name__ == "__main__":
    main()
