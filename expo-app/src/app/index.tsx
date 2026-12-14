// Create an event (+ the events you made or answered on this device).
import type { HostInstance, ScrollViewInstance, TextInputInstance } from 'react-native';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { CalendarSheet } from '@/components/Calendar';
import { Brand, Screen } from '@/components/Screen';
import { Button, Card, Chip, Disclosure, Field, H1, H2, Hint, Row, Select, T } from '@/components/ui';
import { api, type EventData } from '@/lib/api';
import { minStayOptions } from '@/lib/attendance';
import {
  addDays, durLabel, EMAIL_RE, fmtDateIso, hourLabel, iso, parseIso, viewerTz,
} from '@/lib/format';
import { isWeb } from '@/lib/platform';
import { store } from '@/lib/storage';
import { useTheme } from '@/theme';

const DURATIONS = [30, 60, 120, 180];
const DUR_CHIP: Record<number, string> = { 30: '30 min', 60: '1 h', 120: '2 h', 180: '3 h' };
const RANGES = [['week', 'Next 7 days'], ['weekend', 'This weekend'], ['nextweek', 'Next week']] as const;
const HOURS = [[9, 17, 'Daytime'], [17, 23, 'Evening'], [9, 22, 'Any time']] as const;
const DEADLINES = [['', 'Never'], ['1', 'Tomorrow'], ['2', 'In 2 days'], ['3', 'In 3 days'], ['7', 'In a week'], ['custom', 'Pick a time…']] as const;
type RangeKind = (typeof RANGES)[number][0];

function rangeFor(kind: RangeKind, today: Date): [Date, Date] {
  const dow = today.getDay(); // 0 Sun … 6 Sat
  if (kind === 'week') return [today, addDays(today, 6)];
  if (kind === 'weekend') {
    if (dow === 0) return [today, today];
    if (dow === 6) return [today, addDays(today, 1)];
    return [addDays(today, 6 - dow), addDays(today, 7 - dow)];
  }
  const mon = addDays(today, ((8 - dow) % 7) || 7);
  return [mon, addDays(mon, 6)];
}

const halfHours = Array.from({ length: 48 }, (_, i) => i * 30);
const minLabel = (m: number) => new Date(2000, 0, 1, Math.floor(m / 60), m % 60).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

export default function CreateScreen() {
  const t = useTheme();
  const today = useMemo(() => new Date(), []);
  const scroll = useRef<ScrollViewInstance>(null);
  const titleRef = useRef<TextInputInstance>(null);
  const orgRef = useRef<TextInputInstance>(null);
  const emailRef = useRef<TextInputInstance>(null);
  const ys = useRef<Record<string, number>>({});

  const [title, setTitle] = useState('');
  const [organizer, setOrganizer] = useState(() => store.get('gs:lastName') || '');
  const [email, setEmail] = useState(() => store.get('gs:email') || '');
  const [notes, setNotes] = useState('');
  // Note, email and deadline sit under "More options"; open it when an email comes back from last time.
  const [moreOpen, setMoreOpen] = useState(() => !!store.get('gs:email'));
  const [duration, setDuration] = useState(120);
  // Drop-in: free for this long counts as coming (0 = everyone stays the whole time). A choice
  // that no longer fits a shorter event falls back to 0.
  const [minStayPick, setMinStay] = useState(0);
  const minStay = minStayPick < duration ? minStayPick : 0;
  const [range, setRange] = useState<RangeKind | null>('week');
  const [startDate, setStartDate] = useState(iso(today));
  const [endDate, setEndDate] = useState(iso(addDays(today, 6)));
  const [dayStart, setDayStart] = useState(9);
  const [dayEnd, setDayEnd] = useState(22);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [dl, setDl] = useState<string>('');
  const [dlDate, setDlDate] = useState(iso(addDays(today, 2)));
  const [dlMin, setDlMin] = useState(18 * 60);
  const [calOpen, setCalOpen] = useState<null | 'range' | 'deadline'>(null);
  const [errors, setErrors] = useState<{ title?: string; organizer?: string; email?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  const pickRange = (k: RangeKind) => {
    const [a, b] = rangeFor(k, today);
    setRange(k);
    setStartDate(iso(a));
    setEndDate(iso(b));
  };

  function deadlineTs(): number | null {
    if (dl === '') return null;
    if (dl === 'custom') {
      const d = parseIso(dlDate);
      return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(dlMin / 60), dlMin % 60).getTime() / 1000);
    }
    // End of that day (11:59 PM), but never after the event's last hour (the server would refuse).
    const n = new Date();
    const eod = new Date(n.getFullYear(), n.getMonth(), n.getDate() + Number(dl), 23, 59);
    const e = parseIso(endDate);
    const lastEnd = new Date(e.getFullYear(), e.getMonth(), e.getDate(), dayEnd || 24, 0);
    return Math.floor(Math.min(+eod, +lastEnd) / 1000);
  }

  const dlTs = deadlineTs();
  const warn = dayEnd <= dayStart ? '“Latest end” needs to be after “Earliest start”.'
    : duration > (dayEnd - dayStart) * 60 ? `A ${durLabel(duration)} event doesn't fit between ${hourLabel(dayStart)} and ${hourLabel(dayEnd)}. Make it shorter or widen the hours.`
    : '';
  const hourPreset = HOURS.some(([a, b]) => dayStart === a && dayEnd === b);
  const tzCity = viewerTz.split('/').pop()!.replace(/_/g, ' ');

  const scrollToField = (key: string) => scroll.current?.scrollTo({ y: Math.max(0, (ys.current[key] ?? 0) - 120), animated: true });

  async function submit() {
    const body = {
      title: title.trim(), organizer: organizer.trim(), organizer_email: email.trim(), notes: notes.trim(),
      duration_min: duration, start_date: startDate, end_date: endDate, day_start: dayStart, day_end: dayEnd,
      tz: viewerTz, respond_by: deadlineTs(), min_stay_min: minStay,
    };
    if (!body.title) {
      setErrors({ title: 'Give your event a name.' });
      titleRef.current?.focus(); scrollToField('title');
      return;
    }
    if (!body.organizer) {
      setErrors({ organizer: 'Add your name so friends know who invited them.' });
      orgRef.current?.focus(); scrollToField('organizer');
      return;
    }
    if (body.organizer_email && !EMAIL_RE.test(body.organizer_email)) {
      setErrors({ email: "That email doesn't look right (or leave it blank)." });
      setMoreOpen(true);
      setTimeout(() => { emailRef.current?.focus(); scrollToField('email'); }, 50);
      return;
    }
    if (warn) { setErrors({ form: warn }); return; }
    setErrors({});
    setBusy(true);
    try {
      const data = await api<{ id: string; admin_token: string }>('/api/events', { method: 'POST', body });
      store.set(`gs:admin:${data.id}`, data.admin_token);
      store.set(`gs:name:${data.id}`, body.organizer);
      store.set('gs:lastName', body.organizer);
      if (body.organizer_email) store.set('gs:email', body.organizer_email);
      store.set(`gs:email:${data.id}`, body.organizer_email);
      store.set(`gs:seen:${data.id}`, String(Date.now()));
      router.push({ pathname: '/e/[id]', params: { id: data.id } });
      // Coming back to this page should give a fresh form, not the event just made.
      setTimeout(() => { setTitle(''); setNotes(''); setBusy(false); }, 400);
    } catch (err) {
      setErrors({ form: (err as Error).message });
      setBusy(false);
    }
  }

  const durOptions = Array.from({ length: 24 }, (_, i) => (i + 1) * 30).map((m) => ({ value: m, label: durLabel(m) }));

  return (
    <Screen ref={scroll}>
      <Brand />
      <View style={{ marginBottom: 20 }}>
        <H1 style={{ marginBottom: 6 }}>Find a time that works for everyone</H1>
        <T muted size={15}>Make an event, share the link, pick the time most people can make. No accounts.</T>
        <MineJump onPress={() => scrollToField('mine')} />
      </View>

      <Card>
        <View style={{ paddingBottom: 20 }}>
          <View onLayout={(e) => (ys.current.title = e.nativeEvent.layout.y + 200)}>
            <Field
              ref={titleRef} testID="title" label="Event name" big placeholder="e.g. Dinner at Luca's" maxLength={120}
              autoFocus={isWeb} value={title} error={errors.title} returnKeyType="next"
              onChangeText={(v) => { setTitle(v); if (errors.title) setErrors({}); }}
              onSubmitEditing={() => orgRef.current?.focus()}
              containerStyle={{ marginBottom: 16 }}
            />
          </View>
          <View onLayout={(e) => (ys.current.organizer = e.nativeEvent.layout.y + 200)}>
            <Field
              ref={orgRef} testID="organizer" label="Your name" placeholder="Alex" maxLength={60} autoCapitalize="words"
              autoComplete="given-name" textContentType="givenName" value={organizer} error={errors.organizer} returnKeyType="go"
              onChangeText={(v) => { setOrganizer(v); if (errors.organizer) setErrors({}); }}
              onSubmitEditing={submit}
            />
          </View>
        </View>

        <View style={{ borderTopWidth: 1, borderTopColor: t.line, paddingVertical: 20 }}>
          <Label>How long?</Label>
          <Row wrap gap={6} style={{ marginBottom: 18 }}>
            {DURATIONS.map((m) => <Chip grow key={m} label={DUR_CHIP[m]} pressed={duration === m} onPress={() => setDuration(m)} testID={`dur-${m}`} />)}
            <Select compact grow label="How long?" placeholder="Other…" value={DURATIONS.includes(duration) ? null : duration}
              active={!DURATIONS.includes(duration)} options={durOptions} onChange={setDuration} testID="dur-other" />
          </Row>

          <Label>Which days?</Label>
          <Row wrap gap={6} style={{ marginBottom: 18 }}>
            {RANGES.map(([k, label]) => <Chip grow={2} key={k} label={label} pressed={range === k} onPress={() => pickRange(k)} testID={`range-${k}`} />)}
            <Chip grow={2} label={range ? 'Pick dates' : `${fmtDateIso(startDate)} – ${fmtDateIso(endDate)}`} pressed={!range}
              onPress={() => setCalOpen('range')} testID="pick-dates" />
          </Row>

          <Label>What time of day?</Label>
          <Row wrap gap={6}>
            {HOURS.map(([a, b, label]) => (
              <Chip grow={2} key={label} label={label} pressed={!hoursOpen && dayStart === a && dayEnd === b}
                onPress={() => { setDayStart(a); setDayEnd(b); setHoursOpen(false); }} testID={`hours-${a}-${b}`} />
            ))}
            <Chip grow={2} label="Set hours" pressed={hoursOpen || !hourPreset} onPress={() => setHoursOpen(true)} testID="hours-custom" />
          </Row>
          {hoursOpen || !hourPreset ? (
            <Row gap={12} style={{ marginTop: 10 }}>
              <View style={{ flex: 1 }}>
                <Hint style={{ marginBottom: 4 }}>Earliest start</Hint>
                <Select label="Earliest start" value={dayStart} onChange={setDayStart} testID="day-start"
                  options={Array.from({ length: 24 }, (_, h) => ({ value: h, label: hourLabel(h) }))} />
              </View>
              <View style={{ flex: 1 }}>
                <Hint style={{ marginBottom: 4 }}>Latest end</Hint>
                <Select label="Latest end" value={dayEnd} onChange={setDayEnd} testID="day-end"
                  options={Array.from({ length: 24 }, (_, h) => ({ value: h + 1, label: hourLabel(h + 1) }))} />
              </View>
            </Row>
          ) : null}
        </View>

        <View style={{ borderTopWidth: 1, borderTopColor: t.line, paddingTop: 12 }}>
          <Disclosure title="More options" open={moreOpen} onToggle={() => setMoreOpen(!moreOpen)} testID="more-toggle"
            aside={moreOpen ? undefined : 'note, email, deadline, drop-in'}>
            <View style={{ gap: 16, paddingTop: 6 }}>
              <Field testID="notes" label="Note or location" multiline maxLength={1000} placeholder="123 Main St — bring a board game!"
                value={notes} onChangeText={setNotes} style={{ minHeight: 60 }} />
              <View onLayout={(e) => (ys.current.email = e.nativeEvent.layout.y + 600)}>
                <Field
                  ref={emailRef} testID="organizer_email" label="Your email" placeholder="Get a calendar invite when the time is set" maxLength={254}
                  keyboardType="email-address" autoCapitalize="none" autoComplete="email" textContentType="emailAddress" autoCorrect={false}
                  value={email} error={errors.email}
                  onChangeText={(v) => { setEmail(v); if (errors.email) setErrors({}); }}
                  returnKeyType="go" onSubmitEditing={submit}
                />
              </View>
              <View>
                <Label>Replies close</Label>
                <Row gap={12}>
                  <View style={{ flex: 1 }}>
                    <Select label="Replies close" value={dl} onChange={setDl} testID="deadline"
                      options={DEADLINES.map(([value, label]) => ({ value, label }))} />
                  </View>
                  {dl === 'custom' ? (
                    <View style={{ flex: 1 }}>
                      <Select label="Replies close at" value={dlMin} onChange={setDlMin} options={halfHours.map((m) => ({ value: m, label: minLabel(m) }))} />
                    </View>
                  ) : <View style={{ flex: 1 }} />}
                </Row>
                {dl === 'custom' ? (
                  <Pressable onPress={() => setCalOpen('deadline')} accessibilityRole="button" accessibilityLabel={`Replies close on ${fmtDateIso(dlDate)}. Change`}
                    style={{ marginTop: 8, borderWidth: 1, borderColor: t.lineStrong, borderRadius: 10, paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' }}>
                    <T>{fmtDateIso(dlDate)}</T>
                  </Pressable>
                ) : null}
              </View>
              {duration > 30 ? (
                <View>
                  <Label>Can people drop in?</Label>
                  <Select label="Can people drop in?" value={minStay} onChange={setMinStay} testID="min-stay"
                    options={minStayOptions(duration, 'No, everyone stays the whole time', (m) => `Yes, for at least ${durLabel(m)}`)} />
                  <Hint style={{ marginTop: 6 }}>With drop-in, anyone free for that long counts as coming, so a short visit still helps pick the time.</Hint>
                </View>
              ) : null}
            </View>
          </Disclosure>
        </View>

        <T muted size={14} style={{ marginTop: 16, marginBottom: 12 }} testID="summary">
          {durLabel(duration)}, {startDate === endDate ? fmtDateIso(startDate) : `${fmtDateIso(startDate)} – ${fmtDateIso(endDate)}`},{' '}
          {`${hourLabel(dayStart)}–${hourLabel(dayEnd)}`.replace(/ /g, '\u00a0').replace('–', '\u2060–\u2060')} {tzCity} time
          {minStay ? `, drop in for ${durLabel(minStay)} or more` : ''}
          {dlTs ? `. Replies close ${new Date(dlTs * 1000).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}.
          {warn ? <T w="semibold" size={14} color={t.danger}>{'\n'}{warn}</T> : null}
        </T>

        <Button testID="create" variant="primary" block title={busy ? 'Creating…' : 'Create event'} disabled={busy} onPress={submit} />
        {errors.form ? <T color={t.danger} size={14} style={{ textAlign: 'center', marginTop: 10 }} testID="form-error" accessibilityLiveRegion="polite">{errors.form}</T> : null}
      </Card>

      <View onLayout={(e) => (ys.current.mine = e.nativeEvent.layout.y + 100)}>
        <MyEvents />
      </View>
      <OpenLink />

      <CalendarSheet
        visible={calOpen === 'range'} onClose={() => setCalOpen(null)} mode="range" title="Which days?"
        start={startDate} end={endDate} min={iso(today)} maxSpan={31}
        onDone={(a, b) => { setStartDate(a); setEndDate(b); setRange(null); }}
      />
      <CalendarSheet
        visible={calOpen === 'deadline'} onClose={() => setCalOpen(null)} mode="single" title="Replies close on"
        start={dlDate} min={iso(today)} max={endDate} onDone={(a) => setDlDate(a)}
      />
    </Screen>
  );
}

function Label({ children }: { children: ReactNode }) {
  return <T w="semibold" size={13} style={{ marginBottom: 8 }}>{children}</T>;
}

// ------------------------------------------------------------------ your events

interface Mine { id: string; role: 'organizer' | 'replied'; title: string; final: EventData['final']; tz: string; n: number; first: string; last: string; past: boolean }

function myEventIds() {
  const ids = new Map<string, 'organizer' | 'replied'>();
  for (const k of store.keys()) {
    const m = /^gs:(admin|name):([A-Za-z0-9_-]{4,32})$/.exec(k);
    if (m && ids.get(m[2]) !== 'organizer') ids.set(m[2], m[1] === 'admin' ? 'organizer' : 'replied');
  }
  return ids;
}

let mineCache: Mine[] | null = null;
const listeners = new Set<(l: Mine[]) => void>();
async function loadMine() {
  const ids = myEventIds();
  const results = await Promise.all([...ids].slice(0, 20).map(async ([id, role]): Promise<Mine | null> => {
    try {
      const e = await api<EventData>(`/api/events/${id}`);
      const lastEnd = Math.max(...e.grid.days.flatMap((d) => d.slots).filter((x): x is number => x != null)) + e.slot_min * 60;
      return {
        id, role, title: e.title, final: e.final, tz: e.tz, n: e.responses.length,
        first: e.grid.days[0].date, last: e.grid.days[e.grid.days.length - 1].date, past: e.now >= (e.final ? e.final.end : lastEnd),
      };
    } catch {
      return null;
    }
  }));
  mineCache = results.filter((x): x is Mine => !!x)
    .sort((a, b) => Number(a.past) - Number(b.past) || b.first.localeCompare(a.first)).slice(0, 8);
  listeners.forEach((f) => f(mineCache!));
}

function useMine() {
  const [list, setList] = useState<Mine[]>(mineCache ?? []);
  useEffect(() => {
    listeners.add(setList);
    loadMine();
    return () => { listeners.delete(setList); };
  }, []);
  return list;
}

function MineJump({ onPress }: { onPress: () => void }) {
  const t = useTheme();
  const list = useMine();
  if (!list.length) return null;
  return (
    <Pressable onPress={onPress} accessibilityRole="link" style={{ marginTop: 8 }}>
      <T w="semibold" size={14} color={t.accent}>Your events ({list.length}) ↓</T>
    </Pressable>
  );
}

function MyEvents() {
  const t = useTheme();
  const list = useMine();
  if (!list.length) return null;
  const when = (e: Mine) => e.final
    ? 'Set: ' + new Intl.DateTimeFormat(undefined, { timeZone: e.tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(e.final.start * 1000))
    : `${fmtDateIso(e.first)}${e.last !== e.first ? ` – ${fmtDateIso(e.last)}` : ''} · ${e.n} ${e.n === 1 ? 'reply' : 'replies'}`;
  return (
    <Card testID="mine">
      <H2>Your events</H2>
      <View style={{ gap: 8, marginTop: 12 }}>
        {list.map((e) => (
          <Pressable
            key={e.id}
            accessibilityRole="link"
            onPress={() => router.push({ pathname: '/e/[id]', params: { id: e.id } })}
            style={({ hovered }: any) => [{ borderWidth: 1, borderColor: hovered ? t.accent : t.line, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14, opacity: e.past ? 0.6 : 1 }, isWeb && ({ cursor: 'pointer' } as any)]}
          >
            <Row style={{ justifyContent: 'space-between' }}>
              <T w="bold" numberOfLines={1} style={{ flex: 1 }}>{e.title}</T>
              <View style={{ backgroundColor: t.accentSoft, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
                <T w="bold" size={11} color={t.accent}>{e.role === 'organizer' ? 'Organizer' : 'Replied'}</T>
              </View>
            </Row>
            <Hint>{when(e)}</Hint>
          </Pressable>
        ))}
      </View>
    </Card>
  );
}

/** Got a link in a chat? Paste it to open the event in the app (and on the web it works the same). */
function OpenLink() {
  const [v, setV] = useState('');
  const [err, setErr] = useState('');
  if (isWeb) return null;
  const open = () => {
    const m = v.match(/\/e\/([A-Za-z0-9_-]{4,32})(?:[^#]*#admin=([A-Za-z0-9_-]+))?/) || v.trim().match(/^([A-Za-z0-9_-]{4,32})$/);
    if (!m) return setErr("That doesn't look like a Count Me In link.");
    if (m[2]) store.set(`gs:admin:${m[1]}`, decodeURIComponent(m[2]));
    setErr(''); setV('');
    router.push({ pathname: '/e/[id]', params: { id: m[1] } });
  };
  return (
    <Card>
      <H2>Got an invite link?</H2>
      <Hint style={{ marginBottom: 10 }}>Paste it here to open the event in the app.</Hint>
      <Row>
        <View style={{ flex: 1 }}>
          <Field placeholder="https://…/e/abc123" autoCapitalize="none" autoCorrect={false} value={v} onChangeText={(x) => { setV(x); setErr(''); }} onSubmitEditing={open} error={err} accessibilityLabel="Invite link" />
        </View>
        <Button title="Open" onPress={open} style={{ alignSelf: 'flex-start' }} />
      </Row>
    </Card>
  );
}
