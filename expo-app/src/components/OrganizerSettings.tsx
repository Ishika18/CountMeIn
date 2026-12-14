// Organizer-only: rename / edit the note and drop-in minimum, set or extend the reply deadline, private organizer link.
import { useState } from 'react';
import { View } from 'react-native';
import { api, eventLink, type EventData } from '@/lib/api';
import { minStayOptions } from '@/lib/attendance';
import { addDays, durationLabel, iso, parseIso, fmtDateIso } from '@/lib/format';
import { copyText } from '@/lib/platform';
import { useTheme } from '@/theme';
import { CalendarSheet } from './Calendar';
import { Button, Disclosure, Field, Hint, Row, Select, T, toast } from './ui';

// 11:59 PM, n days from today (organizer's clock): "reply by Friday", not "by 12:14 AM".
function endOfDayIn(n: number) {
  const t = new Date();
  return Math.floor(new Date(t.getFullYear(), t.getMonth(), t.getDate() + n, 23, 59).getTime() / 1000);
}
// Half-hour steps plus 11:59 PM (what the quick buttons and "end of day" deadlines use).
const halfHours = [...Array.from({ length: 48 }, (_, i) => i * 30), 23 * 60 + 59];
const minLabel = (m: number) => new Date(2000, 0, 1, Math.floor(m / 60), m % 60).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

export function OrganizerSettings({ ev, adminToken, refresh }: {
  ev: EventData; adminToken: string; refresh: (o?: { force?: boolean; quiet?: boolean }) => Promise<EventData>;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(ev.title);
  const [notes, setNotes] = useState(ev.notes);
  const [minStay, setMinStay] = useState(ev.min_stay_min);
  const [cal, setCal] = useState(false);
  // The date/time pickers show the current deadline while it's in the future; otherwise (none, or
  // closed already) a sensible new one: two days out at 6 PM.
  const pickerValues = () => {
    const rb = ev.respond_by && ev.respond_by > ev.now ? new Date(ev.respond_by * 1000) : null;
    if (!rb) return { date: iso(addDays(new Date(), 2)), min: 18 * 60 };
    const m = rb.getHours() * 60 + rb.getMinutes();
    return { date: iso(rb), min: m === 23 * 60 + 59 ? m : Math.floor(m / 30) * 30 };
  };
  const [dDate, setDDate] = useState(() => pickerValues().date);
  const [dMin, setDMin] = useState(() => pickerValues().min);
  // When the saved event changes, the editors start over from it (adjusting state while rendering, not in an effect).
  const [savedDetails, setSavedDetails] = useState([ev.title, ev.notes, ev.min_stay_min]);
  if (savedDetails[0] !== ev.title || savedDetails[1] !== ev.notes || savedDetails[2] !== ev.min_stay_min) {
    setSavedDetails([ev.title, ev.notes, ev.min_stay_min]);
    setTitle(ev.title); setNotes(ev.notes); setMinStay(ev.min_stay_min);
  }
  const [savedDeadline, setSavedDeadline] = useState(ev.respond_by);
  if (savedDeadline !== ev.respond_by) {
    const v = pickerValues();
    setSavedDeadline(ev.respond_by);
    setDDate(v.date); setDMin(v.min);
  }

  const lastEnd = Math.max(...ev.grid.days.flatMap((d) => d.slots).filter((x): x is number => x != null)) + ev.slot_min * 60;
  const lastDate = ev.grid.days[ev.grid.days.length - 1].date;
  const closed = !!ev.closed_reason;
  const closedByDeadline = !!ev.respond_by && ev.respond_by <= ev.now;
  const quick = ([[1, 'Tomorrow'], [3, '3 days'], [7, '1 week']] as const).filter(([d]) => endOfDayIn(d) <= lastEnd);
  const changed = !!title.trim() && (title.trim() !== ev.title || notes.trim() !== ev.notes || minStay !== ev.min_stay_min);
  const adminLink = `${eventLink(ev.id)}#admin=${encodeURIComponent(adminToken)}`;

  async function setDeadline(value: number | 'now' | null) {
    try {
      await api(`/api/events/${ev.id}/deadline`, { method: 'POST', body: { respond_by: value }, adminToken });
      await refresh({ force: true, quiet: true });
      toast(value === 'now' ? 'Replies closed — use "Reopen replies" to undo' : value ? 'Deadline updated' : 'No deadline — replies are open');
    } catch (err: any) { toast(err.message); }
  }

  async function saveDetails() {
    try {
      await api(`/api/events/${ev.id}/details`, { method: 'POST', body: { title, notes, min_stay_min: minStay }, adminToken });
      await refresh({ force: true, quiet: true });
      toast('Saved — everyone with the link sees the update');
    } catch (err: any) { toast(err.message); }
  }

  const section = { borderTopWidth: 1, borderTopColor: t.line, paddingTop: 14, marginTop: 14 };
  return (
    <View style={{ marginTop: 14 }}>
      <Disclosure title="Organizer settings" muted open={open} onToggle={() => setOpen(!open)} testID="admin-toggle">
        <View style={section}>
          <T w="semibold" size={13} style={{ marginBottom: 8 }}>Event name, note & drop-in</T>
          <Field value={title} onChangeText={setTitle} maxLength={120} accessibilityLabel="Event name" testID="edit-title" />
          <Field value={notes} onChangeText={setNotes} maxLength={1000} multiline placeholder="Add a note or location" accessibilityLabel="Note or location" containerStyle={{ marginTop: 8 }} />
          {ev.duration_min > 30 ? (
            <View style={{ marginTop: 8 }}>
              <Select label="Can people drop in?" value={minStay} onChange={setMinStay} testID="edit-min-stay"
                options={minStayOptions(ev.duration_min, 'Everyone stays the whole time', (m) => `Drop in: free for ${durationLabel(m)}+ counts`)} />
            </View>
          ) : null}
          <Row style={{ marginTop: 8 }}><Button small title="Save changes" disabled={!changed} onPress={saveDetails} testID="details-save" /></Row>
        </View>
        {!ev.final ? (
          <View style={section}>
            <T w="semibold" size={13}>Response deadline</T>
            {quick.length ? (
              <Row wrap style={{ marginBottom: 8 }}>
                <Hint>Close replies in</Hint>
                {quick.map(([d, l]) => <Button key={d} small title={l} onPress={() => setDeadline(endOfDayIn(d))} />)}
              </Row>
            ) : null}
            <Row wrap>
              <Button small title={`📅 ${fmtDateIso(dDate)}`} onPress={() => setCal(true)} accessibilityLabel="Deadline date" />
              <View style={{ minWidth: 130 }}>
                <Select label="Replies close at" value={dMin} onChange={setDMin} options={halfHours.map((m) => ({ value: m, label: minLabel(m) }))} />
              </View>
              <Button small title="Set" testID="deadline-set" onPress={() => {
                const d = parseIso(dDate);
                setDeadline(Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(dMin / 60), dMin % 60).getTime() / 1000));
              }} />
            </Row>
            <Row wrap style={{ marginTop: 8 }}>
              {!closed ? <Button small title="Close now" onPress={() => setDeadline('now')} testID="deadline-now" /> : null}
              {ev.respond_by ? <Button small variant="link" color={t.accent} title={closedByDeadline ? 'Reopen replies' : 'Remove deadline'} onPress={() => setDeadline(null)} testID="deadline-clear" /> : null}
            </Row>
          </View>
        ) : null}
        <View style={section}>
          <T w="semibold" size={13}>Your private organizer link</T>
          <Hint style={{ marginBottom: 8 }}>To manage the event from another device. Keep it to yourself.</Hint>
          <Row>
            <View style={{ flex: 1, borderWidth: 1, borderColor: t.lineStrong, backgroundColor: t.cell, borderRadius: 10, paddingHorizontal: 12, minHeight: 40, justifyContent: 'center' }}>
              <T muted size={13} numberOfLines={1} selectable>{adminLink}</T>
            </View>
            <Button small title="Copy" onPress={() => copyText(adminLink).then((ok) => toast(ok ? '🔑 Organizer link copied — keep it private' : adminLink))} />
          </Row>
        </View>
      </Disclosure>
      <CalendarSheet visible={cal} onClose={() => setCal(false)} mode="single" title="Replies close on"
        start={dDate} min={iso(new Date())} max={lastDate} onDone={(a) => setDDate(a)} />
    </View>
  );
}
