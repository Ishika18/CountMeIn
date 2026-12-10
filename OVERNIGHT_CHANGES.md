# Overnight usability pass (2026-12-10)

Original code backed up to `../GroupScheduler_backup_before_overnight/`.
Tested against a separate server (`groupscheduler-test` in `.claude/launch.json`, port 8777, DB in a temp folder), so `data.db` was not touched.

Each entry: what annoyed me as a user → what I changed.

1. **Create form: empty submit gave no visible reason.** Focus jumped to "Event name" but the error text was at the bottom of the form, offscreen. → Errors now appear right under the field (red border + message), cleared as you type.
2. **The grid vanished right after saving.** When the 2nd person saved, the page switched into "quick poll" mode and hid the grid they'd just been using. → The poll-only view is now decided once when the page opens (only for people who haven't replied yet). It no longer flips mid-session, and the page stays hidden until that's decided so nothing jumps around. People who've already replied see "your answers:" instead of "Or just answer these".
3. **Times wrapped awkwardly** ("6:00 PM – 8:00⏎PM"). → Compact ranges everywhere: "6 – 8 PM", "6:30 – 8 PM", "11 AM – 1 PM".
4. **Answering the poll lost keyboard focus.** Each Yes/No rebuilt the list, so Tab started over from the top of the page. → Focus is restored to the same button after each answer.
5. **Two Save buttons at once.** The floating "Save my times" bar showed even when the in-page Save button was on screen, covering poll rows. → The floating bar now only appears while the in-page Save button is scrolled out of view.
6. **Names saved in lowercase on phones** ("riley"). → Name fields ask the keyboard to capitalize words (`autocapitalize="words"`).
