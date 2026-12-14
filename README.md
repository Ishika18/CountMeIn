# Count Me In

Find a time that works for a group of friends.

| Type when you're free | See the best times |
|---|---|
| ![Typing availability in plain words](docs/images/02-type-availability.png) | ![Ranked best times](docs/images/03-best-times.png) |

> **Website, iPhone and Android apps:** [`expo-app/`](expo-app/) is the same app rebuilt with
> React Native + Expo. One codebase runs on all three, with a Node server and Postgres that can be
> hosted with one click (Render + Neon), or on Cloudflare with auto-deploys from GitHub. See [expo-app/README.md](expo-app/README.md).
> This folder's Python version stays as the zero-dependency original.

## How it works

1. **Create an event**: name, how long it runs, which dates, and earliest/latest hours.
2. **Mark when you're free** by just typing it: *"Thursday and Monday evenings, Saturday after
   2pm"*, or by dragging across a grid. The typed times show up dashed on the grid before you fill them in.
3. **Send the link.** Each friend adds their name and types (or drags) their free times. Once two or
   more people have replied, the type-it box is followed by **Yes / No** buttons for the top few
   options, so answering is as quick as a group-chat poll. The full grid is under **Show the grid**.
4. The app ranks the **best times** (who can make the *whole* duration). If no time works for
   everyone, it shows the closest options (most people free) and who'd miss each one. Someone free
   for only part of an option is listed with their hours ("free for part: Sam 2 – 4 PM"), and when two
   options tie, the one more people can come to part of wins.
   **Drop-in events** (under *More options*, or later in *Organizer settings*): pick a minimum like
   "at least 1 h", and anyone free for that long in one stretch counts as coming ("dropping in: Sam 2 – 4 PM").
5. The organizer clicks **Lock in** (the current best option is also shown at the top of the page).
   Everyone who opens the link sees the final time with **Add to Google Calendar / Outlook /
   Apple (.ics)** buttons, and **Tell the group** copies a ready-to-paste message.
6. **Email alerts (optional):** the organizer and anyone replying can leave an email. When the time
   is locked in (or changed), each of them gets an email with the time, an Add to Google Calendar
   button and an `invite.ics` attachment. Emails are private: they're never shown on the page, and
   the organizer only sees how many people will be emailed.

The organizer can also rename the event, change its note or drop-in minimum, remove a duplicate reply, and set,
extend or close the reply deadline from **Organizer settings**. Friends in another time zone see
each option in their own time too, and the home page lists the events you made or answered.

<details>
<summary><b>More screenshots</b></summary>

**Create an event**

![Create form](docs/images/01-create.png)

**Everyone's availability as a heatmap** (green = everyone is free)

![Group heatmap](docs/images/04-group-grid.png)

**Locked in, with calendar buttons**

![Final time](docs/images/05-locked-in.png)

**On a phone: quick Yes / No answers**

<img src="docs/images/06-phone-poll.png" width="320" alt="Phone view of the Yes/No poll">

</details>

No sign-ups, and nothing to install: it uses only the Python standard library (3.9+).

## Run it

```bash
python3 server.py
```

Open http://localhost:8765. Data is stored in `data.db` (SQLite) next to the script.
Settings: `PORT=9000 python3 server.py`, `DB_PATH=/path/to/file.db`.

## Sending email alerts

Out of the box, emails are **saved to `outbox/` as `.eml` files** (open one in Mail to preview it)
instead of sent. To really send them, point the app at any SMTP server, e.g. Gmail with an
[app password](https://support.google.com/accounts/answer/185833), Resend, SendGrid, Mailgun or Postmark:

```bash
SMTP_HOST=smtp.gmail.com SMTP_PORT=587 \
SMTP_USER=you@gmail.com SMTP_PASSWORD='your-app-password' \
PUBLIC_URL=https://your-public-address python3 server.py
```

| Setting | Meaning |
|---|---|
| `SMTP_HOST` | SMTP server; leave unset to write to `outbox/` instead |
| `SMTP_PORT` | `587` (STARTTLS, default) or `465` (SSL) |
| `SMTP_USER`, `SMTP_PASSWORD` | login, if the server needs one |
| `SMTP_FROM` | sender address (defaults to `SMTP_USER`) |
| `PUBLIC_URL` | address used for links in emails (defaults to the one the organizer opened the page with) |
| `OUTBOX_DIR` | where unsent emails go (default `outbox/`) |

## Letting friends open the link

`localhost` only works on your own computer. Pick one of these:

- **Same Wi-Fi:** share `http://<your-computer's-LAN-IP>:8765/e/...`
- **Quick public link from your laptop:** `cloudflared tunnel --url http://localhost:8765`
  (or `ngrok http 8765`), then share that URL. Links on the page use whatever address you opened it with.
- **Always-on:** deploy to any host that runs Python (Render, Railway, Fly.io, a small VPS).
  Start command: `python3 server.py`. The app reads `PORT` from the environment and needs
  a persistent disk for `data.db`.

## Under the hood

- `server.py`: HTTP server + JSON API + SQLite + the "best time" ranking.
  - Times are stored as UTC timestamps in 30-minute slots. The grid is drawn in the
    organizer's time zone, and daylight-saving changes are handled.
  - The organizer gets a secret token (saved in their browser; there's also a private
    organizer link on the event page). Only that token can lock in the final time.
  - People are identified by name. Entering the same name again edits that person's times
    (the page asks "is this you?" first if the name was saved from another browser).
  - **When responses close:** at the optional *Responses close* deadline (organizer can extend it,
    close now, or remove it), as soon as the organizer locks in a time (unlocking reopens), or once
    the event's dates have passed. The deadline doesn't auto-pick a time; the organizer still locks one in.
  - Past times are never suggested and can't be locked in; events entirely in the past are rejected.
- `static/`: plain HTML/CSS/JS, no build step.
  - `quicktype.js` turns typed availability into grid slots, entirely in the browser. It understands:
    - days and lists: Mon–Fri, weekdays/weekends, M/W/F, T/Th, midweek
    - repeats: every other Monday, every 3rd Tuesday, biweekly, every other week/day/weekend,
      first Monday, last Friday of the month
    - dates: Dec 18, 12/18, the 18th, Dec 14, 15 and 16, Dec 28 – Jan 3, Christmas Eve, New Year's Eve, Thanksgiving
    - relative dates: today, tomorrow, this Saturday, next Monday, this Fri and Sat, next Fri–Sun,
      this/next week or weekend, early next week,
      rest of the week, the week of Dec 14, week 2
    - date limits: from Dec 21, after Christmas, until the 20th, starting next week
    - times: after 6, 2–5pm, 6:30, 1830, 9ish, half past 6, six to nine, 7 in the evening, 6 till late,
      evenings after 7 (7–9 PM), after 6 and before 9
    - not free, before or after: not Friday, except next week, Monday is out, Tuesdays don't work,
      I work weekdays (9–5), away Dec 20–27, anything but mornings
    - "same for Tuesday", and common typos
    The chips under the box show exactly which dates and times were read (e.g. "Every other Monday (Dec 14, Dec 28)").

| Endpoint | Purpose |
|---|---|
| `POST /api/events` | create an event (optional `respond_by`, `organizer_email`, `min_stay_min` for drop-in) → `{id, admin_token}` |
| `GET /api/events/<id>` | event, grid, responses, ranked suggestions, final time (each with `free`, `busy` and `part`: who's free for only part of it) |
| `POST /api/events/<id>/availability` | `{name, email?, slots:[unix seconds]}`: add or update a person |
| `POST /api/events/<id>/finalize` | `{start}` with `X-Admin-Token` header (`start: null` unlocks); emails everyone who left an address → `{emailed}` |
| `POST /api/events/<id>/deadline` | `{respond_by: unix seconds \| "now" \| null}` with `X-Admin-Token` |
| `POST /api/events/<id>/details` | `{title, notes, min_stay_min?}` with `X-Admin-Token`: rename the event / change the note / drop-in minimum |
| `POST /api/events/<id>/remove` | `{name}` with `X-Admin-Token`: remove someone's reply |
| `GET /api/events/<id>/invite.ics` | calendar file for the final time (or `?start=`) |

## Development

```bash
python3 expo-app/tests/api_test.py http://127.0.0.1:8765   # API tests against a running server
```

The screenshots in `docs/images/` are generated by a script that runs the real app in Chrome
with a throwaway database (dev-only; needs Google Chrome and Playwright):

```bash
python3 -m venv .venv && .venv/bin/pip install playwright
.venv/bin/python scripts/screenshots.py
```
