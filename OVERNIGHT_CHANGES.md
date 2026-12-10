# Overnight usability pass (2026-12-10)

Original code backed up to `../GroupScheduler_backup_before_overnight/`.
Tested against a separate server (`ux-overnight` in `.claude/launch.json`, port 8779, DB in a temp folder), so `data.db` was not touched. Typed-input parser (`static/quicktype.js`) changes in the same commit came from a separate "Text input improvements" session.

Each entry: what annoyed me as a user → what I changed.

1. **Create form: empty submit gave no visible reason.** Focus jumped to "Event name" but the error text was at the bottom of the form, offscreen. → Errors now appear right under the field (red border + message), cleared as you type.
2. **The grid vanished right after saving.** When the 2nd person saved, the page switched into "quick poll" mode and hid the grid they'd just been using. → The poll-only view is now decided once when the page opens (only for people who haven't replied yet). It no longer flips mid-session, and the page stays hidden until that's decided so nothing jumps around. People who've already replied see "your answers:" instead of "Or just answer these".
3. **Times wrapped awkwardly** ("6:00 PM – 8:00⏎PM"). → Compact ranges everywhere: "6 – 8 PM", "6:30 – 8 PM", "11 AM – 1 PM".
4. **Answering the poll lost keyboard focus.** Each Yes/No rebuilt the list, so Tab started over from the top of the page. → Focus is restored to the same button after each answer.
5. **Two Save buttons at once.** The floating "Save my times" bar showed even when the in-page Save button was on screen, covering poll rows. → The floating bar now only appears while the in-page Save button is scrolled out of view.
6. **Names saved in lowercase on phones** ("riley"). → Name fields ask the keyboard to capitalize words (`autocapitalize="words"`).
7. **Five identical bright "Lock in" buttons.** Every suggestion had the same primary button, even the "1 of 3" ones. → Only the top pick's button is primary; the rest are outlined.
8. **The grid didn't show where the day ends.** Hour labels sat on each row's top line, so the last line (e.g. 10 PM) had no label. → Added an end-time label under the last row on both grids.
9. **After locking in, no easy way to tell everyone.** → New "📣 Tell the group" button on the final-time card (organizer only) copies a ready-to-paste message ("Board game night" is set for Friday, December 11 · 6 – 8 PM … + link), or opens the share sheet on phones. Sharing the invite link after lock-in also says the final time instead of "When are you free?". Cancelling the phone share sheet no longer falls through to copying.
10. **After lock-in, the wrong things were loud.** "Copy invite link" stayed the brightest button and a big dimmed, uneditable grid filled the page. → Once a time is final, the invite button turns secondary (Add to Google Calendar is the main action) and the locked personal grid is hidden (the "responses are closed" note stays).
11. **Organizer settings were fiddly.** The private organizer link had no Copy button (hard to select on a phone), "Remove" showed when there was no deadline, and "Close now" showed when replies were already closed. → Added a Copy button; Remove/Close now only appear when they do something.
12. **Organizer couldn't fix a typo or add the location later.** → "Event name & note" editor in Organizer settings (new `POST /api/events/<id>/details`, organizer token required). Dates/hours stay fixed since people's answers depend on them.
13. **Create-page summary split times mid-phrase** ("9 AM–10⏎PM"). → Bold summary bits (dates, hours) no longer wrap internally.
14. **Invitees saw "Copy invite link" first.** On a phone, a friend opening the link got a big URL box + primary button above the fold, pushing their actual task (name + times) down. → For invitees it is now a small "Share this link" button; the organizer keeps the big invite box.
15. **"Clear all" showed with nothing selected.** → Only shown once you have times picked.
16. **"Clear all" had no undo.** → It turns into "↩ Undo clear" for 6 seconds after you use it.
17. **"Hold in calendar" on every option** for invitees (5 identical buttons on a phone, even on "1 of 3" times). → Only on the top pick.
18. **Couldn't scroll past the heatmap on a phone.** Both grids blocked touch scrolling (`touch-action: none`), but only the editable grid needs that for drag-select. → The read-only "Everyone's availability" grid scrolls normally now, and on your own grid only the cells capture the drag, so swiping on the time labels or day headers scrolls the page.
19. **Wide events were confusing on phones.** A 2-week grid showed 7 days with the 8th clipped, nothing said there were more, and the time labels scrolled away when swiping sideways. → Time labels are sticky on the left; a "Scroll sideways for more days →" hint appears while there are more days off to the right.
20. **Saving with nothing selected silently said "not free at all".** Easy to do by tapping Save before marking times. → If you have no times, no "No" answers, and no earlier reply, Save asks first ("Save anyway as not free at any of these times?").
21. **After the organizer saved, nothing said "now share it".** → When the organizer is still the only reply, saving scrolls to the invite button, pulses it, and the toast says "Saved! Next: send the invite link to the group".
22. **Reopening replies was hidden behind "Remove".** → The button says "Reopen replies" when replies are closed (and "Remove deadline" otherwise); the "Close now" toast tells you how to undo it.
23. **Setting a deadline later meant wrestling a date-time picker.** → Organizer settings has quick "Close replies in 1 day / 3 days / 1 week" buttons (only the ones that end before the event does).
24. **Quick deadlines landed at odd times** ("Reply by Sun, Dec 13, 12:14 AM"), and on the create page "1 week" + "Next 7 days" was rejected by the server because it fell after the event ended. → Quick deadlines are now the end of that day (11:59 PM), capped at the event's last hour; the 1-day chip is called "Tomorrow".
25. **No way back to your event from the home page.** Close the tab and the organizer link was gone unless you had saved it. → Home page lists "Your events" (made or replied to in this browser) with dates, reply count or the locked-in time, plus a "Your events (N) ↓" link at the top.
26. **Friends in another time zone had to convert times in their head.** Everything was in the organizer's zone. → When your zone differs, suggestions, poll options and the final time also show "6 – 8 PM your time" (with the weekday if it's a different day for you).
27. **Bug: times crossing midnight rendered as "12/10/2026, 10 PM – 12/11/2026, 12 AM".** (Any event that runs until midnight, or the "your time" line.) → Shown as "10 PM – 12 AM".
28. **New replies appeared silently.** With the page open, the heatmap just changed under you every 15 s. → A toast says "👋 Dana just replied" (or "The time has been locked in!" for invitees). Your own save doesn't announce you.
29. **You could create an event that was already over** (e.g. "This weekend" late on Sunday, or only today with hours that had passed). It was created and immediately closed to replies. → The server refuses with "All of those times have already passed. Pick later dates or a later 'Latest end'."
30. **The answer was at the bottom of the page.** On desktop "Best times" sat below two tall grids. → Once 2+ people have replied, the header shows "✨ Best so far: Fri, Dec 11 · 6 – 8 PM · everyone can make it", an "All options ↓" link, and (for the organizer) a Lock in button.
31. **Hover info was far from the cell.** The heatmap's "who's free" box sits under a tall grid. → Each cell also has a tooltip: "Fri, Dec 11, 6 PM · 3 of 5 free: Sam, Jordan, riley".
32. **Duplicate or typo'd replies couldn't be removed.** Someone who saved as "Jrodan" and then "Jordan" counted twice forever. → The organizer sees a small × on each person chip (with a confirm) to remove that reply (new `POST /api/events/<id>/remove`, organizer token required). The person can reply again with the link.

(API tests: added 7 checks to `tests_e2e.py` for editing details, removing replies and already-over events. 90/90 pass.)
33. **No way to see one person's availability.** → Click a name chip above the heatmap to show just that person's times (click again for everyone). The count line hints at this when 2+ people replied.
34. **Saving after replies closed left the page looking editable.** You got an error toast but the grid stayed open until the next 15-second refresh. → On that error the page refreshes immediately and shows the "replies are closed" state.
35. **Missed the deadline? No next step.** → Invitees see "Message Alex if you still need to reply — they can reopen it."; the organizer's note points to "reopen replies or extend the deadline". (Also: once replies close, unsaved changes no longer trigger a pointless "Leave page?" prompt.)
36. **Small layout fixes on phones:** the "Best so far" ✨ no longer sits alone on its own line.
37. **Skipped poll options silently became "No".** → After saving, the toast says e.g. "Saved. The 3 you skipped count as \"can't make it\" — change them anytime."
38. **Long toasts disappeared before you could read them** (fixed 2.4 s). → Duration scales with message length.
39. **Misleading tooltip on the heatmap.** Its day headers said "Select / clear this whole day" but did nothing. → That tooltip is only on your own grid now.
40. **Network errors showed "Failed to fetch".** → "Couldn't reach the server. Check your connection and try again — nothing was lost." (event page and create page).
41. **Picking more than 31 days only failed after submitting.** → The "To" date picker is capped at 31 days from "From", and dates typed past the limit are pulled back automatically.
42. **"Event doesn't fit in the hours" only showed after submitting.** → The live summary warns right away (e.g. "⚠️ A 12 h event doesn't fit between 5 PM and 11 PM — make it shorter or widen the hours.").
