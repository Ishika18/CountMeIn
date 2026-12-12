// The event page: add your times, see everyone's, pick / lock in the best time.
import type { HostInstance, ScrollViewInstance, TextInputInstance } from 'react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Platform, Pressable, ScrollView, TextInput, View, useWindowDimensions,
} from 'react-native';
import { router, useLocalSearchParams, useNavigation, usePreventRemove } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TimeGrid } from '@/components/Grid';
import { Brand, Screen } from '@/components/Screen';
import {
  pressed, Avatar, AvatarStack, Button, Card, Field, H1, H2, Hint, Kicker, Num, Pill, Row, T, toast,
} from '@/components/ui';
import { OrganizerSettings } from '@/components/OrganizerSettings';
import { api, eventLink, icsUrl, type EventData, type Suggestion } from '@/lib/api';
import { calendarLinks } from '@/lib/calendar';
import {
  city, durationLabel, EMAIL_RE, fmtDayLong, fmtDayShort, fmtHours, fmtPart, fmtRange, fmtTime, hoursLabel, nowSec, relTime,
  todayIn, viewerTz, yourTime,
} from '@/lib/format';
import { confirmAsync, copyText, isWeb, openUrl, shareOrCopy } from '@/lib/platform';
import { QuickType } from '@/lib/quicktype';
import { store } from '@/lib/storage';
import { useEvent } from '@/lib/useEvent';
import { mix, useTheme } from '@/theme';

const POLL_MIN_RESPONSES = 2;
const POLL_MAX_OPTIONS = 4;

interface QuickRes {
  slots: Set<number>; on: Set<number>; off: Set<number>; usable: Set<number>;
  understood: { neg: boolean; text: string }[]; unknown: string[]; fixes: [string, string][]; warnings: string[];
}

const sameSet = (a: Set<number>, b: Set<number>) => a.size === b.size && [...a].every((s) => b.has(s));

/** The organizer arrives with their token in the link (#admin=… on the web, ?admin=… in the app). */
function useAdminToken(id: string, param?: string) {
  const [token] = useState<string | null>(() => {
    let fromLink = param || null;
    if (isWeb && typeof location !== 'undefined') {
      const h = new URLSearchParams(location.hash.slice(1)).get('admin');
      if (h) fromLink = h;
    }
    if (fromLink) {
      store.set(`gs:admin:${id}`, fromLink);
      if (isWeb && typeof history !== 'undefined') history.replaceState(null, '', location.pathname);
      return fromLink;
    }
    return store.get(`gs:admin:${id}`);
  });
  useEffect(() => { if (param) router.setParams({ admin: undefined }); }, [param]);
  return token;
}

export default function EventScreen() {
  const params = useLocalSearchParams<{ id: string; admin?: string }>();
  const id = String(params.id);
  const adminToken = useAdminToken(id, params.admin);
  const { ev, error, refresh } = useEvent(id, adminToken);
  if (error && !ev) return <NotFound message={error} />;
  if (!ev) {
    return (
      <Screen>
        <Brand />
        <ActivityIndicator style={{ marginTop: 40 }} />
      </Screen>
    );
  }
  return <EventView ev={ev} refresh={refresh} adminToken={adminToken} />;
}

function NotFound({ message }: { message: string }) {
  return (
    <Screen>
      <Brand />
      <Card style={{ alignItems: 'center', paddingVertical: 40 }}>
        <T size={40}>🔍</T>
        <H2 style={{ textAlign: 'center', marginTop: 8 }}>{message}</H2>
        <Button variant="primary" title="Create a new event" style={{ marginTop: 18 }} onPress={() => router.replace('/')} />
      </Card>
    </Screen>
  );
}

function EventView({ ev, refresh, adminToken }: { ev: EventData; refresh: ReturnType<typeof useEvent>['refresh']; adminToken: string | null }) {
  const t = useTheme();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const wide = width >= 900;
  const navigation = useNavigation();
  const scroll = useRef<ScrollViewInstance>(null);
  const ys = useRef<Record<string, number>>({});
  const saveBtn = useRef<HostInstance>(null);
  const copyBtn = useRef<HostInstance>(null);
  const nameRef = useRef<TextInputInstance>(null);
  const quickRef = useRef<TextInputInstance>(null);
  const emailRef = useRef<TextInputInstance>(null);

  const [mine, setMine] = useState<Set<number>>(new Set());
  const [pollNo, setPollNo] = useState<Set<number>>(new Set());
  const [dirty, setDirtyState] = useState(false);
  const [savedOnce, setSavedOnce] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [emailBad, setEmailBad] = useState(false);
  const [status, setStatus] = useState<{ text: string; tone: '' | 'ok' | 'warn' }>({ text: '', tone: '' });
  const [saving, setSaving] = useState(false);
  const [quickText, setQuickText] = useState('');
  const [quickUndo, setQuickUndo] = useState<Set<number> | null>(null);
  const [clearUndo, setClearUndo] = useState<{ mine: Set<number>; pollNo: Set<number> } | null>(null);
  const clearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const storedShowAll = store.get(`gs:showall:${ev.id}`);
  const [showAll, setShowAllState] = useState<boolean | null>(storedShowAll === '1' ? true : storedShowAll === '0' ? false : null);
  const [pollOpts, setPollOpts] = useState<Suggestion[]>([]);
  const [focusPerson, setFocusPerson] = useState<string | null>(null);
  const [cell, setCell] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [saveBtnVisible, setSaveBtnVisible] = useState(true);
  const [pulse, setPulse] = useState(false);
  const [ready, setReady] = useState(false);

  const closed = ev.closed_reason;
  const tz = ev.tz;
  const slotSec = ev.slot_min * 60;
  const selectable = useCallback((s: number | null) => s != null && s + slotSec > nowSec(), [slotSec]);
  const blockSlots = useCallback((start: number) => {
    const out: number[] = [];
    for (let s = start; s < start + ev.duration_min * 60; s += slotSec) out.push(s);
    return out;
  }, [ev.duration_min, slotSec]);
  const findResponse = useCallback((n: string) => ev.responses.find((r) => r.name.toLocaleLowerCase() === n.trim().toLocaleLowerCase()), [ev.responses]);

  const pollOn = !closed && ev.responses.length >= POLL_MIN_RESPONSES && ev.suggestions.length > 0;
  const collapsed = pollOn && !showAll;

  // ------------------------------------------------------------ first load: who am I?
  const loadMine = useCallback((n: string) => {
    const r = findResponse(n);
    setMine(new Set(r ? r.slots : []));
    setPollNo(new Set());
    setSavedOnce(!!r);
    setStatus(r ? { text: `Editing ${r.name}'s times.`, tone: 'ok' } : { text: '', tone: '' });
  }, [findResponse]);

  useEffect(() => {
    // The organizer already told us their name when creating the event.
    const saved = store.get(`gs:name:${ev.id}`) || (ev.is_admin ? ev.organizer : '') || store.get('gs:lastName') || '';
    setName(saved);
    setEmail(store.get(`gs:email:${ev.id}`) ?? store.get('gs:email') ?? '');
    const r = saved ? findResponse(saved) : undefined;
    if (r) loadMine(saved);
    if (showAll === null) {
      // Quick yes/no view for people who haven't replied yet; the grid for everyone else.
      setShowAllState(!(pollOn && !r));
    }
    store.set(`gs:seen:${ev.id}`, String(Date.now()));
    setReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { if (isWeb && typeof document !== 'undefined') document.title = `${ev.title} · Count Me In`; }, [ev.title]);

  // Keep the same poll rows while someone is answering; just refresh their counts.
  useEffect(() => {
    setPollOpts((prev) => (dirty && prev.length
      ? prev.map((o) => ev.suggestions.find((s) => s.start === o.start) || o)
      : ev.suggestions.slice(0, POLL_MAX_OPTIONS)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ev.suggestions]);

  // Replies closed: nothing can be saved, so drop "unsaved" state.
  useEffect(() => { if (closed) setDirtyState(false); }, [closed]);

  // Unsaved changes: warn before leaving (closing the tab on the web, going back in the app).
  useEffect(() => {
    if (!dirty || !isWeb) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);
  usePreventRemove(dirty && !isWeb, ({ data }) => {
    confirmAsync('Leave without saving?', "Your times aren't saved yet.", 'Leave', true).then((ok) => {
      if (ok) navigation.dispatch(data.action);
    });
  });

  // ------------------------------------------------------------ poll answers
  const answerOf = useCallback((start: number): 'yes' | 'no' | 'part' | null => {
    const block = blockSlots(start);
    const n = block.filter((s) => mine.has(s)).length;
    if (n === block.length) return 'yes';
    if (n) return 'part';
    return pollNo.has(start) || savedOnce ? 'no' : null;
  }, [blockSlots, mine, pollNo, savedOnce]);

  const pollSummary = () => {
    const answers = pollOpts.map((o) => answerOf(o.start));
    const yes = answers.filter((a) => a === 'yes').length;
    const no = answers.filter((a) => a === 'no').length;
    const left = answers.length - yes - no;
    return [yes && `${yes} yes`, no && `${no} no`, left && `${left} to go`].filter(Boolean).join(' · ');
  };
  const otherSlots = () => {
    const inPoll = new Set(pollOpts.flatMap((o) => blockSlots(o.start)));
    return [...mine].filter((s) => !inPoll.has(s)).length;
  };

  const touched = () => {
    setDirtyState(true);
    if (clearUndo && clearTimer.current) { clearTimeout(clearTimer.current); }
  };
  const update = (next: Set<number>) => {
    setMine(next);
    if (clearUndo && next.size) { setClearUndo(null); if (clearTimer.current) clearTimeout(clearTimer.current); }
  };

  function answerPoll(start: number, ans: 'yes' | 'no') {
    if (closed) return;
    const was = answerOf(start);
    const block = blockSlots(start).filter(selectable);
    const next = new Set(mine);
    const no = new Set(pollNo);
    if (ans === 'yes' && was !== 'yes') { block.forEach((s) => next.add(s)); no.delete(start); }
    else if (ans === 'no' && was !== 'no') { block.forEach((s) => next.delete(s)); no.add(start); }
    else { if (ans === 'yes') block.forEach((s) => next.delete(s)); no.delete(start); } // tap again to clear
    update(next); setPollNo(no); touched();
  }

  // The grid is memoized: give it callbacks that never change, reading the latest state through refs.
  const gridFns = useRef({ update, touched, dayToggle: (_c: number) => {} });
  const onGridChange = useCallback((next: Set<number>) => { gridFns.current.update(next); gridFns.current.touched(); }, []);
  const onDayToggle = useCallback((c: number) => gridFns.current.dayToggle(c), []);

  // ------------------------------------------------------------ type it
  const quick: QuickRes | null = useMemo(() => {
    if (!quickText.trim()) return null;
    const res = QuickType.parse(quickText, { grid: ev.grid, slotMin: ev.slot_min, durationMin: ev.duration_min, today: todayIn(tz) });
    return { ...res, usable: new Set([...(res.slots as Set<number>)].filter(selectable)) } as unknown as QuickRes;
  }, [quickText, ev.grid, ev.slot_min, ev.duration_min, tz, selectable]);

  /** What applying the typed text gives: fills an empty grid, otherwise adds (and "not …" removes). */
  const quickResult = (mode: 'add' | 'replace'): Set<number> | null => {
    if (!quick) return null;
    if (mode === 'replace' || !mine.size) return quick.usable;
    const out = new Set(mine);
    quick.on.forEach((s) => selectable(s) && out.add(s));
    quick.off.forEach((s) => out.delete(s));
    return out;
  };
  const want = quickResult('add');
  const ghostOn = want ? new Set([...want].filter((s) => !mine.has(s))) : null;
  const ghostOff = want ? new Set([...mine].filter((s) => !want.has(s))) : null;

  function applyQuick(mode: 'add' | 'replace') {
    const next = quickResult(mode);
    if (!next || sameSet(next, mine) || closed) return;
    setQuickUndo(new Set(mine));
    const before = mine.size;
    update(new Set(next)); touched();
    const nextStep = collapsed ? "Save when you're ready." : 'Adjust on the grid if needed, then save.';
    toast(mode === 'replace' ? `Replaced your times with ${hoursLabel(next.size)}. Undo if that wasn't what you meant.`
      : before ? `Now ${hoursLabel(next.size)} picked. ${nextStep}` : `Filled in ${hoursLabel(next.size)}. ${nextStep}`);
  }

  // ------------------------------------------------------------ grid
  const dayToggle = (c: number) => {
    const slots = ev.grid.days[c].slots.filter(selectable) as number[];
    if (!slots.length) return toast('That day has already passed');
    const allOn = slots.every((s) => mine.has(s));
    const next = new Set(mine);
    slots.forEach((s) => (allOn ? next.delete(s) : next.add(s)));
    update(next); touched();
  };

  gridFns.current = { update, touched, dayToggle };

  const clearAll = () => {
    if (clearTimer.current) clearTimeout(clearTimer.current);
    if (clearUndo) { // undo
      setMine(clearUndo.mine); setPollNo(clearUndo.pollNo); setClearUndo(null); touched();
      return;
    }
    setClearUndo({ mine, pollNo });
    setMine(new Set()); setPollNo(new Set()); setDirtyState(true);
    clearTimer.current = setTimeout(() => setClearUndo(null), 6000);
  };

  const setShowAll = (v: boolean) => {
    setShowAllState(v);
    store.set(`gs:showall:${ev.id}`, v ? '1' : '0');
    if (v) setTimeout(() => scrollTo('mygrid'), 50);
  };

  // ------------------------------------------------------------ scrolling helpers
  const scrollTo = (key: string) => {
    const y = ys.current[key];
    if (y != null) scroll.current?.scrollTo({ y: Math.max(0, y - 80), animated: true });
  };
  const checkSaveBtn = () => {
    saveBtn.current?.measureInWindow?.((_x, y, _w, h) => {
      if (h == null) return;
      setSaveBtnVisible(y + h > 0 && y < height - 20);
    });
  };

  // ------------------------------------------------------------ actions
  async function save() {
    const n = name.trim();
    if (!n) {
      nameRef.current?.focus(); scrollTo('mycard');
      toast('Add your name first so people know who you are');
      return;
    }
    const em = email.trim();
    if (em && !EMAIL_RE.test(em)) {
      setEmailBad(true);
      toast("That email doesn't look right (or leave it blank)");
      return;
    }
    const existing = findResponse(n);
    if (!mine.size && !existing && !pollNo.size
      && !(await confirmAsync("You haven't marked any times yet", 'Save anyway as "not free at any of these times"?', 'Save anyway'))) {
      quickRef.current?.focus();
      return;
    }
    const myName = store.get(`gs:name:${ev.id}`);
    const same = (x: string | null | undefined) => !!x && x.trim().toLocaleLowerCase() === n.toLocaleLowerCase();
    const isMe = same(myName) || (ev.is_admin && same(ev.organizer));
    if (existing && !isMe && !(await confirmAsync(`${existing.name} has already replied`,
      `Saving will replace their times. Is this you? If not, cancel and add your last initial (e.g. "${existing.name} K.").`, "Yes, it's me"))) {
      nameRef.current?.focus();
      return;
    }
    // Poll options left unanswered are saved as "can't make it": say so afterwards.
    const skipped = collapsed ? pollOpts.filter((o) => answerOf(o.start) === null).length : 0;
    setSaving(true);
    try {
      await api(`/api/events/${ev.id}/availability`, { method: 'POST', body: { name: n, email: em, slots: [...mine] }, adminToken });
      store.set(`gs:name:${ev.id}`, n);
      store.set('gs:lastName', n);
      store.set(`gs:email:${ev.id}`, em);
      if (em) store.set('gs:email', em);
      setDirtyState(false);
      setSavedOnce(true);
      setStatus({ text: `✓ Saved as ${n}.${em ? ` We'll email ${em} when the time is locked in.` : ''} Come back to this link anytime to make changes.`, tone: 'ok' });
      const fresh = await refresh({ quiet: true, force: true });
      const onlyMe = fresh.responses.length === 1 && fresh.responses[0].name.toLocaleLowerCase() === n.toLocaleLowerCase();
      if (fresh.is_admin && onlyMe && !fresh.final) {
        // The organizer's obvious next step: get the link to the group.
        toast('🎉 Saved! Next: send the invite link to the group');
        scrollTo('header');
        setPulse(true); setTimeout(() => setPulse(false), 2600);
      } else {
        toast(skipped ? `🎉 Saved. The ${skipped === 1 ? 'one' : skipped} you skipped count${skipped === 1 ? 's' : ''} as "can't make it" — change ${skipped === 1 ? 'it' : 'them'} anytime.`
          : mine.size ? '🎉 Your times are saved' : 'Saved — marked as not free');
      }
    } catch (err: any) {
      toast(err.message);
      // Replies closed while the page was open: show the closed state now.
      if (err.status === 409) refresh({ force: true, quiet: true }).catch(() => {});
    } finally {
      setSaving(false);
    }
  }

  async function removeResponse(n: string) {
    if (!(await confirmAsync(`Remove ${n}'s reply?`, `Use this for duplicates or typo'd names. ${n} can reply again with the link.`, 'Remove', true))) return;
    try {
      await api(`/api/events/${ev.id}/remove`, { method: 'POST', body: { name: n }, adminToken });
      await refresh({ quiet: true, force: true });
      if (name.trim().toLocaleLowerCase() === n.toLocaleLowerCase() && !dirty) { setMine(new Set()); setSavedOnce(false); setStatus({ text: '', tone: '' }); }
      if (focusPerson === n) setFocusPerson(null);
      toast(`Removed ${n}'s reply`);
    } catch (err: any) { toast(err.message); }
  }

  async function lockIn(start: number | null) {
    try {
      const res = await api<{ emailed: number }>(`/api/events/${ev.id}/finalize`, { method: 'POST', body: { start }, adminToken });
      const fresh = await refresh({ force: true, quiet: true });
      const n = res.emailed || 0;
      const mailed = !n ? '' : fresh.email_alerts && !fresh.email_alerts.sending
        ? ` ${n} email${n === 1 ? '' : 's'} saved to the server's outbox (email isn't set up).`
        : ` Calendar invite emailed to ${n} ${n === 1 ? 'person' : 'people'}.`;
      toast(start ? `🎉 Locked in!${mailed || ' Everyone with the link will see it.'}` : 'Unlocked — pick another time');
      // The final card sits right under the title: show both (wherever the lock was pressed).
      if (start) setTimeout(() => scroll.current?.scrollTo({ y: 0, animated: true }), 60);
    } catch (err: any) { toast(err.message); }
  }

  async function shareInvite() {
    const url = eventLink(ev.id);
    const text = ev.final ? `"${ev.title}" is set for ${fmtRange(ev.final.start, ev.final.end, tz, true)}.` : `When are you free for "${ev.title}"?`;
    const r = await shareOrCopy({ title: ev.title, text, url, copy: url });
    if (r === 'copied') toast('🔗 Link copied — send it to the group!');
    else if (r === 'failed') toast(url);
  }

  async function tellGroup() {
    const f = ev.final!;
    const r = await shareOrCopy({
      title: ev.title,
      text: `📅 "${ev.title}" is set for ${fmtRange(f.start, f.end, tz, true)} (${city(tz)} time). Add it to your calendar:`,
      url: eventLink(ev.id),
    });
    if (r === 'copied') toast('📣 Message copied — paste it in the group chat');
  }

  // ------------------------------------------------------------ derived bits for rendering
  const hasName = !!name.trim();
  const stepDragDone = mine.size > 0 || pollOpts.some((o) => answerOf(o.start) === 'no');
  const stepSaveDone = savedOnce && !dirty;
  const showSavebar = dirty && !closed && !saveBtnVisible;
  const dirtyText = collapsed && !otherSlots()
    ? { line: `${pollSummary()} — not saved yet.`, bar: pollSummary() }
    : { line: mine.size ? `${hoursLabel(mine.size)} selected — not saved yet.` : 'No times selected — not saved yet.', bar: mine.size ? `${hoursLabel(mine.size)} selected` : 'All times cleared' };

  const focus = focusPerson ? findResponse(focusPerson) : undefined;
  const shown = useMemo(() => (focus ? [focus] : ev.responses), [focus, ev.responses]);
  const { counts, who } = useMemo(() => {
    const c = new Map<number, number>();
    const w = new Map<number, string[]>();
    for (const r of shown) for (const s of r.slots) { c.set(s, (c.get(s) || 0) + 1); w.set(s, [...(w.get(s) || []), r.name]); }
    return { counts: c, who: w };
  }, [shown]);

  if (!ready) return <Screen><Brand /><ActivityIndicator style={{ marginTop: 40 }} /></Screen>;

  // ------------------------------------------------------------ header
  const top = ev.suggestions[0];
  const header = (
    <Card testID="header">
      <Kicker>{ev.is_admin ? 'Your event' : `${ev.organizer} invited you`}</Kicker>
      <H1 testID="event-title">{ev.title}</H1>
      <Row wrap style={{ marginTop: 4 }}>
        <Pill icon="👤" text={ev.organizer} />
        <Pill icon="⏱" text={durationLabel(ev.duration_min)} />
        <Pill icon="🌐" text={`${city(tz)} time`} />
      </Row>
      {ev.notes ? (
        <View style={{ marginTop: 14, borderLeftWidth: 3, borderLeftColor: t.accent, backgroundColor: t.cell, paddingVertical: 12, paddingHorizontal: 14, borderTopRightRadius: 10, borderBottomRightRadius: 10 }}>
          <T>{ev.notes}</T>
        </View>
      ) : null}
      {ev.respond_by && !ev.final ? (
        <View style={{ alignSelf: 'flex-start', marginTop: 14, paddingVertical: 7, paddingHorizontal: 12, borderRadius: 10, backgroundColor: ev.respond_by > ev.now ? t.warnSoft : t.cell }}>
          <T w="semibold" size={14} muted={ev.respond_by <= ev.now} testID="deadline">
            {ev.respond_by > ev.now
              ? `⏳ Reply by ${fmtDayShort(ev.respond_by, tz)}, ${fmtTime(ev.respond_by, tz)} · ${relTime(ev.respond_by - ev.now)} left`
              : `🔒 Replies closed ${fmtDayShort(ev.respond_by, tz)}, ${fmtTime(ev.respond_by, tz)}`}
          </T>
        </View>
      ) : null}
      {top && !ev.final && ev.responses.length >= 2 ? (
        <View testID="best-peek" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 14, paddingVertical: 9, paddingHorizontal: 12, borderRadius: 10, backgroundColor: t.accentSoft }}>
          <T size={14} style={{ flexShrink: 1 }}>✨ Best so far: <T w="bold" size={14}>{fmtRange(top.start, top.end, tz)}</T> · {top.count === top.total ? 'everyone can make it' : `${top.count} of ${top.total} can make it`}</T>
          <Row style={{ marginLeft: 'auto' }}>
            <Button small variant="link" color={t.accent} title="All options ↓" onPress={() => scrollTo('best')} />
            {ev.is_admin ? <Button small variant="primary" title="Lock in" onPress={() => lockIn(top.start)} testID="peek-lock" /> : null}
          </Row>
        </View>
      ) : null}
      {ev.is_admin ? (
        <View style={{ flexDirection: width < 520 ? 'column' : 'row', gap: 8, marginTop: 18 }}>
          <Pressable onPress={() => copyText(eventLink(ev.id)).then((ok) => ok && toast('🔗 Link copied — send it to the group!'))} style={{ flex: 1 }} accessibilityLabel="Link to share" accessibilityRole="button">
            <View style={{ borderWidth: 1.5, borderColor: t.lineStrong, backgroundColor: t.cell, borderRadius: 10, paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' }}>
              <T muted size={14} numberOfLines={1} selectable testID="share-link">{eventLink(ev.id)}</T>
            </View>
          </Pressable>
          <View ref={copyBtn} style={pulse ? { borderRadius: 14, shadowColor: t.accent, shadowOpacity: 0.7, shadowRadius: 14, shadowOffset: { width: 0, height: 0 } } : null}>
            <Button variant={ev.final ? 'default' : 'primary'} icon="🔗" title="Copy invite link" testID="copy-link" onPress={shareInvite} />
          </View>
        </View>
      ) : (
        <Row style={{ marginTop: 14 }}><Button small icon="🔗" title="Share this link" onPress={shareInvite} testID="copy-link" /></Row>
      )}
      {ev.is_admin ? (
        <OrganizerSettings ev={ev} adminToken={adminToken!} refresh={refresh} />
      ) : null}
    </Card>
  );

  // ------------------------------------------------------------ final time
  const f = ev.final;
  const finalCard = f ? (() => {
    const free = ev.responses.filter((r) => blockSlots(f.start).every((s) => r.slots.includes(s))).map((r) => r.name);
    const busy = ev.responses.map((r) => r.name).filter((n) => !free.includes(n));
    const links = calendarLinks(ev, f.start, f.end);
    const yt = yourTime(f.start, f.end, tz);
    const a = ev.email_alerts;
    const calGrow = width < 560 ? { flexGrow: 1 } : undefined; // phones: fill the row instead of a ragged wrap
    return (
      <Card testID="final" style={{ borderColor: t.good, borderWidth: 2, backgroundColor: mix(t.card, t.goodSoft, 0.6) }}>
        <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <View style={{ flex: 1 }}>
            <Kicker color={t.good}>It's happening</Kicker>
            <View testID="final-when" accessibilityLabel={fmtRange(f.start, f.end, tz, true)}>
              <T w="extrabold" size={24} style={{ letterSpacing: -0.4, lineHeight: 30 }}>{fmtDayLong(f.start, tz)}</T>
              <T w="bold" size={20} style={{ lineHeight: 26 }} color={t.good}>{fmtHours(f.start, f.end, tz)}</T>
            </View>
            {yt ? <T w="semibold" size={14} color={t.accent}>{yt}</T> : null}
          </View>
          {width > 600 ? <T size={40}>🎉</T> : null}
        </Row>
        {ev.responses.length ? (
          <T muted size={14} style={{ marginTop: 6 }}>
            {busy.length ? `Works for ${free.join(', ') || 'nobody yet'} · Can't make it: ${busy.join(', ')}` : `Works for everyone: ${free.join(', ')}`}
          </T>
        ) : null}
        <Row wrap style={{ marginTop: 14 }}>
          <Button variant="good" title="Add to Google Calendar" href={links.google} onPress={() => openUrl(links.google)} style={calGrow} />
          <Button title="Outlook" href={links.outlook} onPress={() => openUrl(links.outlook)} style={calGrow} />
          {Platform.OS !== 'android' ? <Button title={isWeb ? 'Apple / .ics' : 'Apple Calendar'} href={icsUrl(ev.id)} download onPress={() => openUrl(icsUrl(ev.id))} style={calGrow} /> : null}
          {ev.is_admin ? <Button title="📣 Tell the group" onPress={tellGroup} testID="tell-group" /> : null}
          {ev.is_admin ? <Button variant="link" title="Change time" onPress={() => lockIn(null)} testID="unlock" /> : null}
        </Row>
        {a ? (
          <Hint style={{ marginTop: 12 }}>
            {!a.count ? '📧 Nobody left an email, so send the time to the group yourself.'
              : a.limit_reached ? "📧 Invites were already emailed for several earlier times, so this one wasn't. Use \"Tell the group\" to share it."
              : !a.sending ? `📧 ${a.count} ${a.count === 1 ? 'person' : 'people'} left an email, but email isn't set up on this server, so the invites were saved to its outbox folder.`
              : `📧 ${a.count} ${a.count === 1 ? 'person' : 'people'} got an email with a calendar invite.${ev.responses.length > a.count ? ' Tell the rest yourself.' : ''}`}
          </Hint>
        ) : null}
        {closed ? <Hint style={{ marginTop: 10 }} testID="closed-note">🔒 Replies are closed now that the time is locked in.</Hint> : null}
      </Card>
    );
  })() : null;

  // ------------------------------------------------------------ my availability
  const gridShown = !collapsed && !f;
  const qAdding = mine.size > 0;
  const qSame = want ? sameSet(want, mine) : false;
  const qAdded = ghostOn?.size ?? 0;
  const qRemoved = ghostOff?.size ?? 0;
  const onGrid = gridShown ? ' · dashed on the grid' : '';
  const qBtn = !want ? '' : qSame && want.size ? (gridShown ? '✓ On the grid' : '✓ Added')
    : !qAdding ? (gridShown ? 'Fill in grid' : 'Use these times')
    : qAdded && !qRemoved ? 'Add to my times' : !qAdded && qRemoved ? 'Remove from my times' : 'Update my times';
  const qCount = !want ? '' : qSame ? (want.size ? hoursLabel(want.size) : '')
    : !qAdding ? (want.size ? `${hoursLabel(want.size)}${onGrid}` : '')
    : `${[qAdded && `+${hoursLabel(qAdded)}`, qRemoved && `−${hoursLabel(qRemoved)}`].filter(Boolean).join(' ')}${onGrid}`;
  const showReplace = !!quick && qAdding && quick.usable.size > 0 && !sameSet(quick.usable, want!);
  const quickNotes = quick ? [
    ...quick.warnings.map((w) => ({ text: w, warn: true })),
    ...quick.fixes.map(([a, b]) => ({ text: `Read “${a}” as “${b}”`, warn: false })),
    ...(quick.unknown.length ? [{ text: `Skipped: ${quick.unknown.map((w) => `“${w}”`).join(', ')}`, warn: false }] : []),
    ...(quick.slots.size && !quick.usable.size ? [{ text: 'Those times have already passed', warn: true }] : []),
    ...(!quick.understood.length && !quick.warnings.length ? [{ text: 'Not sure what you mean yet. Try a day and a time, like “Monday evening” or “Sat after 2pm”.', warn: false }] : []),
  ] : [];

  const myCard = (
    <Card style={wide ? { flex: 1, minWidth: 0 } : undefined} testID="mycard">
      <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 }}>
        <View style={{ flex: 1 }}>
          <H2>When are you free?</H2>
          <Hint>Times shown in {city(tz)} time{viewerTz !== tz ? ` (you're in ${city(viewerTz)})` : ''}</Hint>
        </View>
        {!closed && (mine.size || clearUndo) ? <Button small variant="link" title={clearUndo ? '↩ Undo clear' : 'Clear all'} onPress={clearAll} testID="clear" /> : null}
      </Row>
      {closed ? (
        <View style={{ flexDirection: 'row', gap: 8, backgroundColor: t.cell, borderRadius: 10, padding: 12, marginBottom: 12 }} testID="closed-note">
          <T>🔒</T>
          <T size={14} style={{ flex: 1 }}>
            {closed}
            {f ? '' : ev.is_admin ? ' You can reopen replies or extend the deadline in Organizer settings above.'
              : ev.respond_by && ev.respond_by <= ev.now ? ` Message ${ev.organizer} if you still need to reply — they can reopen it.` : ''}
          </T>
        </View>
      ) : (
        <View>
          {/* Step 1: name + email */}
          <View style={{ flexDirection: 'row', gap: 10, marginBottom: 14 }}>
            <Num n={1} done={hasName} />
            <View style={{ flex: 1, gap: 8 }}>
              <Field ref={nameRef} testID="name" placeholder="Your name" maxLength={60} autoCapitalize="words" autoComplete="given-name"
                textContentType="givenName" value={name} returnKeyType={isWeb ? 'done' : 'next'} accessibilityLabel="Your name"
                onChangeText={setName} onBlur={() => { if (!dirty) loadMine(name); }} submitBehavior={isWeb ? undefined : 'submit'}
                onSubmitEditing={isWeb ? save : () => emailRef.current?.focus()} />
              <Field ref={emailRef} testID="email" placeholder="Email (optional)" maxLength={254} keyboardType="email-address" autoCapitalize="none"
                autoComplete="email" textContentType="emailAddress" autoCorrect={false} value={email} accessibilityLabel="Your email (optional)"
                error={emailBad ? "That email doesn't look right (or leave it blank)." : undefined}
                onChangeText={(v) => { setEmail(v); setEmailBad(false); }} onSubmitEditing={isWeb ? save : undefined} returnKeyType="done"
                hint="Get an email with a calendar invite when the time is locked in. It's private: nobody else sees it." />
            </View>
          </View>
          {/* Step 2: type it / answer the poll / grid */}
          <View style={{ flexDirection: 'row', gap: 10, marginBottom: 14 }}>
            <Num n={2} done={stepDragDone} />
            <View style={{ flex: 1, gap: 8 }}>
              <T size={14}>{collapsed || f ? "Type when you're free, in your own words:" : "Type when you're free, or drag over the times on the grid (tap a day for all of it):"}</T>
              <Field ref={quickRef} testID="quick-text" multiline maxLength={400} value={quickText}
                placeholder="e.g. Thursday and Monday evenings, Saturday after 2pm" accessibilityLabel="Type when you're free"
                onChangeText={(v) => { setQuickText(v); setQuickUndo(null); }}
                blurOnSubmit={false}
                onKeyPress={isWeb ? (e: any) => {
                  if (e.nativeEvent.key === 'Enter' && !e.nativeEvent.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault?.(); applyQuick('add'); }
                } : undefined}
                style={{ minHeight: 64 }}
                hint={!quick ? 'Write it like a text: “weekdays after 6 except Friday”, “every other Monday evening”, “not next week”, “Sat 10–2”.' : undefined} />
              {quick ? (
                <View style={{ gap: 8 }} testID="quick-out">
                  <Row wrap gap={6}>
                    {quick.understood.map((u, i) => (
                      <View key={i} style={{ flexDirection: 'row', gap: 5, alignItems: 'center', paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999, backgroundColor: u.neg ? t.cell : t.goodSoft }}>
                        <T w="bold" size={12} color={u.neg ? t.muted : t.good}>{u.neg ? '✕' : '✓'}</T>
                        <T w="semibold" size={13} color={u.neg ? t.muted : t.text}>{u.neg ? 'Not ' : ''}{u.text}</T>
                      </View>
                    ))}
                  </Row>
                  {quickNotes.map((n, i) => <T key={i} size={13} w={n.warn ? 'semibold' : 'regular'} color={n.warn ? t.danger : t.muted}>{n.text}</T>)}
                  <Row wrap>
                    <Button small variant="primary" title={qBtn} testID="quick-apply" disabled={(!quick.usable.size && !qRemoved) || qSame} onPress={() => applyQuick('add')} />
                    {showReplace ? <Button small variant="link" title="Replace all my times instead" onPress={() => applyQuick('replace')} /> : null}
                    {quickUndo ? <Button small variant="link" title="Undo" onPress={() => { setMine(quickUndo); setQuickUndo(null); touched(); }} /> : null}
                    <Hint>{qCount}</Hint>
                  </Row>
                </View>
              ) : null}
              {pollOn ? (
                <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: t.lineStrong, borderStyle: 'dashed', paddingTop: 12, marginTop: 4 }} testID="poll">
                  <T size={14}>{savedOnce ? 'The times that work best for the group so far — your answers:' : 'Or just answer these — the times that work best for the group so far:'}</T>
                  {pollOpts.map((o) => {
                    const ans = answerOf(o.start);
                    const yt = yourTime(o.start, o.end, tz);
                    return (
                      <View key={o.start} accessibilityLabel={fmtRange(o.start, o.end, tz)} testID={`poll-${o.start}`}
                        style={{
                          borderWidth: 1.5, borderRadius: 12, padding: 12, gap: 10,
                          flexDirection: width < 560 ? 'column' : 'row', alignItems: width < 560 ? 'stretch' : 'center',
                          borderColor: ans === 'yes' ? mix(t.card, t.good, 0.55) : t.line,
                          backgroundColor: ans === 'yes' ? t.goodSoft : ans === 'no' ? t.cell : t.card,
                        }}>
                        <View style={{ flex: width < 560 ? undefined : 1 }}>
                          <T w="bold" color={ans === 'no' ? t.muted : t.text}>{fmtRange(o.start, o.end, tz)}</T>
                          {yt ? <T w="semibold" size={12.5} color={t.accent}>{yt}</T> : null}
                          <Row wrap gap={0} style={{ marginTop: 4 }}>
                            <AvatarStack names={o.free} max={4} size={20} />
                            <T muted size={12.5}>{o.count === o.total ? 'Everyone so far' : `${o.count} of ${o.total} can make it`}{ans === 'part' ? ' · you marked part of it' : ''}</T>
                          </Row>
                        </View>
                        <Row gap={6}>
                          <YesNo label="✓ Yes" context={fmtRange(o.start, o.end, tz)} on={ans === 'yes'} kind="yes" onPress={() => answerPoll(o.start, 'yes')} stretch={width < 560} />
                          <YesNo label="✕ No" context={fmtRange(o.start, o.end, tz)} on={ans === 'no'} kind="no" onPress={() => answerPoll(o.start, 'no')} stretch={width < 560} />
                        </Row>
                      </View>
                    );
                  })}
                  <Row wrap style={{ justifyContent: 'space-between' }}>
                    <Hint size={12.5}>{otherSlots() ? `+ ${hoursLabel(otherSlots())} at other times` : ''}</Hint>
                    {!f ? <Button small variant="link" color={t.accent} title={collapsed ? 'Show the grid' : 'Hide the grid'} onPress={() => setShowAll(collapsed)} testID="poll-toggle" /> : null}
                  </Row>
                </View>
              ) : null}
            </View>
          </View>
          {gridShown ? (
            <View style={{ marginBottom: 16 }} onLayout={(e) => (ys.current.mygridLocal = e.nativeEvent.layout.y)}>
              <TimeGrid
                testID="my-grid" kind="edit" grid={ev.grid} slotMin={ev.slot_min} mine={mine} locked={!!closed}
                ghostOn={ghostOn} ghostOff={ghostOff}
                onChange={onGridChange} onDayToggle={onDayToggle} onDragActive={setDragging}
              />
              <Row wrap gap={14} style={{ marginTop: 10 }}>
                <Legend color={t.goodCell} label="Free" />
                <Legend color={t.cell} label="Not free" />
                <Legend color={t.cellPast} label="Past" />
              </Row>
            </View>
          ) : null}
          {/* Step 3: save, after the grid it saves */}
          <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
            <Num n={3} done={stepSaveDone} />
            <View ref={saveBtn} collapsable={false} style={width < 560 ? { flex: 1 } : undefined}>
              <Button variant="primary" title="Save my times" testID="save" loading={saving} onPress={save} />
            </View>
          </View>
          <T size={13} w={dirty ? 'semibold' : 'regular'} color={dirty ? t.danger : status.tone === 'ok' ? t.good : t.muted} style={{ marginTop: 10 }} testID="save-status">
            {dirty ? dirtyText.line : status.text}
          </T>
        </View>
      )}
    </Card>
  );

  // ------------------------------------------------------------ everyone
  const n = ev.responses.length;
  const cellFree = cell != null ? ev.responses.filter((r) => r.slots.includes(cell)).map((r) => r.name) : [];
  const cellBusy = cell != null ? ev.responses.filter((r) => !r.slots.includes(cell)).map((r) => r.name) : [];
  const groupCard = (
    <Card style={wide ? [{ flex: 1, minWidth: 0 }, isWeb && !f && ({ position: 'sticky', top: 16 } as any)] : undefined} testID="groupcard">
      <H2>Everyone's availability</H2>
      <Hint style={{ marginBottom: 12 }} testID="resp-count">
        {!n ? 'Nobody has replied yet — share the link!'
          : focusPerson ? `Showing only ${focusPerson}'s times — tap again for everyone`
          : `${n} ${n === 1 ? 'person has' : 'people have'} replied${n > 1 ? ' · tap a name to see just their times' : ''}`}
      </Hint>
      {n ? (
        <Row wrap gap={6} style={{ marginBottom: 14 }}>
          {[...ev.responses].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })).map((r) => {
            const on = focusPerson === r.name;
            return (
              <View key={r.name} style={{ maxWidth: '100%', flexShrink: 1, flexDirection: 'row', alignItems: 'center', borderRadius: 18, borderWidth: 1, borderColor: on ? t.accent : t.line, backgroundColor: on ? t.accentSoft : t.cell, paddingLeft: 3, paddingRight: ev.is_admin ? 4 : 10, paddingVertical: 3 }}>
                <Pressable accessibilityRole="button" {...pressed(on)} accessibilityLabel={`${r.name}${r.slots.length ? '' : " (isn't free at any of these times)"}`}
                  onPress={() => setFocusPerson(on ? null : r.name)} style={[{ flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }, isWeb && ({ cursor: 'pointer' } as any)]}>
                  <Avatar name={r.name} />
                  <T w="semibold" size={13} style={{ flexShrink: 1, textDecorationLine: r.slots.length ? 'none' : 'line-through' }}>{r.name}</T>
                </Pressable>
                {ev.is_admin ? (
                  <Pressable onPress={() => removeResponse(r.name)} accessibilityRole="button" accessibilityLabel={`Remove ${r.name}'s reply`} hitSlop={8}
                    style={[{ paddingHorizontal: 6 }, isWeb && ({ cursor: 'pointer' } as any)]}>
                    <T muted size={15}>×</T>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
        </Row>
      ) : null}
      {!n ? (
        <View style={{ alignItems: 'center', paddingVertical: 28, paddingHorizontal: 16, borderRadius: 12, borderWidth: 1.5, borderStyle: 'dashed', borderColor: t.lineStrong }} testID="group-empty">
          <T size={34}>👥</T>
          <T w="semibold" style={{ textAlign: 'center', marginTop: 8 }}>Everyone's free times will show up here</T>
          <Hint style={{ textAlign: 'center', marginTop: 4 }}>As people reply, a heatmap shows when most of the group is free.</Hint>
          {ev.is_admin ? <Button small variant="primary" icon="🔗" title="Copy invite link" style={{ marginTop: 14 }} onPress={shareInvite} /> : null}
        </View>
      ) : (
      <>
      <TimeGrid testID="group-grid" kind="heat" grid={ev.grid} slotMin={ev.slot_min} counts={counts} total={shown.length}
        allHighlight={shown.length > 1 || !!focus} selected={cell} onSelect={setCell} />
      <Row wrap gap={14} style={{ marginTop: 10 }}>
        <Row gap={6}><Hint size={12}>Fewer</Hint>{[0, 0.33, 0.66, 1].map((a) => <View key={a} style={{ width: 16, height: 10, borderRadius: 3, backgroundColor: mix(t.cell, t.accent, 0.15 + 0.65 * a) }} />)}<Hint size={12}>More</Hint></Row>
        <Legend color={t.goodCell} label="Everyone" />
      </Row>
      <View style={{ minHeight: 46, marginTop: 12, padding: 12, borderRadius: 10, backgroundColor: t.cell }} testID="cell-info">
        {cell == null ? <Hint>👆 {isWeb ? 'Hover or tap' : 'Tap'} a time to see who's free.</Hint>
          : !n ? <Hint><T w="bold" size={13}>{fmtDayShort(cell, tz)}, {fmtTime(cell, tz)}</T> — no responses yet.</Hint>
          : (
            <Hint>
              <T w="bold" size={13}>{fmtDayShort(cell, tz)}, {fmtTime(cell, tz)}</T> · <T w="bold" size={13}>{cellFree.length} of {n}</T> free
              {cellFree.length ? `\n✅ ${cellFree.join(', ')}` : ''}{cellBusy.length ? `\n❌ ${cellBusy.join(', ')}` : ''}
            </Hint>
          )}
      </View>
      </>
      )}
    </Card>
  );

  // ------------------------------------------------------------ best times
  const dur = durationLabel(ev.duration_min);
  const best = (
    <Card testID="best" style={wide && f ? { flex: 1, minWidth: 0 } : undefined}>
      <H2>✨ Best times</H2>
      {ev.suggestions.length ? (
        <Hint style={{ marginTop: 2 }}>
          Ranked by how many people can make the full {dur}.{f ? '' : ev.is_admin ? ' Lock one in to tell everyone.' : ` ${ev.organizer} will pick the final time.`}
        </Hint>
      ) : null}
      <View style={{ gap: 10, marginTop: 14 }}>
        {!ev.suggestions.length ? (
          <View style={{ alignItems: 'center', padding: 20 }}>
            <T size={32}>🧩</T>
            <T muted style={{ textAlign: 'center', marginTop: 6 }}>
              {`Nobody has a free stretch of the full ${dur} yet.\nAsk people to add more times, or make the event shorter.`}
            </T>
          </View>
        ) : null}
        {ev.suggestions.length && ev.suggestions[0].count < n ? (
          <View style={{ backgroundColor: t.warnSoft, borderRadius: 10, padding: 12 }}>
            <T size={14}>🤔 No time works for everyone yet — here are the closest options.</T>
          </View>
        ) : null}
        {ev.suggestions.map((s, i) => {
          const everyone = s.count === s.total;
          const isFinal = !!f && f.start === s.start;
          const isTop = i === 0 && !f;
          const yt = yourTime(s.start, s.end, tz);
          return (
            <View key={s.start} testID={`sugg-${i}`} style={{
              flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 14, padding: 14, borderRadius: 14, borderWidth: 1.5,
              borderColor: isFinal ? t.good : isTop ? mix(t.card, t.accent, 0.55) : t.line,
              ...(isFinal || isTop ? { shadowColor: isFinal ? t.good : t.accent, shadowOpacity: 0.18, shadowRadius: 8, shadowOffset: { width: 0, height: 0 } } : null),
            }}>
              <View style={{ width: 54, borderRadius: 10, borderWidth: 1, borderColor: t.line, overflow: 'hidden', alignItems: 'center' }}>
                <View style={{ backgroundColor: t.accent, alignSelf: 'stretch', paddingVertical: 2 }}>
                  <T w="extrabold" size={10} color="#fff" style={{ textAlign: 'center', textTransform: 'uppercase', letterSpacing: 0.8 }}>{fmtPart(s.start, tz, { month: 'short' })}</T>
                </View>
                <T w="extrabold" size={22} style={{ lineHeight: 28 }}>{fmtPart(s.start, tz, { day: 'numeric' })}</T>
                <T w="semibold" size={11} muted style={{ paddingBottom: 4 }}>{fmtPart(s.start, tz, { weekday: 'short' })}</T>
              </View>
              <View style={{ flex: 1, minWidth: 170 }}>
                <Row wrap>
                  <T w="bold" size={16}>{fmtHours(s.start, s.end, tz)}</T>
                  {isFinal ? <Tag text="Final" bg={t.goodSoft} fg={t.good} /> : isTop ? <Tag text="Top pick" bg={t.accentSoft} fg={t.accent} /> : null}
                </Row>
                {yt ? <T w="semibold" size={12.5} color={t.accent}>{yt}</T> : null}
                <Row wrap gap={0} style={{ marginTop: 6 }}>
                  <AvatarStack names={s.free} />
                  {everyone ? <Tag text="Everyone" bg={t.goodSoft} fg={t.good} />
                    : <T muted size={13}><T w="bold" size={13}>{s.count} of {s.total}</T> · Can't make it: {s.busy.join(', ')}</T>}
                </Row>
              </View>
              {ev.is_admin ? (
                <Button small variant={isTop ? 'primary' : 'default'} title={isFinal ? '✓ Locked in' : 'Lock in'} disabled={isFinal}
                  onPress={() => lockIn(s.start)} testID={`lock-${i}`} />
              ) : isTop ? (
                <Button small title="Hold in calendar" accessibilityHint="Not final yet — the organizer may pick a different time"
                  onPress={() => openUrl(calendarLinks(ev, s.start, s.end).google)} />
              ) : null}
            </View>
          );
        })}
      </View>
    </Card>
  );

  return (
    <View style={{ flex: 1 }}>
      <Screen
        ref={scroll}
        maxWidth={1120}
        scrollEnabled={!dragging}
        scrollEventThrottle={100}
        onScroll={checkSaveBtn}
        onContentSizeChange={checkSaveBtn}
      >
        <Brand />
        <View onLayout={(e) => (ys.current.header = e.nativeEvent.layout.y)}>{header}</View>
        {finalCard ? <View onLayout={(e) => (ys.current.final = e.nativeEvent.layout.y)}>{finalCard}</View> : null}
        <View
          style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 16 : 0, alignItems: wide ? 'flex-start' : 'stretch' }}
          onLayout={(e) => {
            ys.current.mycard = e.nativeEvent.layout.y;
            ys.current.mygrid = e.nativeEvent.layout.y + (ys.current.mygridLocal ?? 0);
          }}
        >
          {f ? null : myCard}
          {groupCard}
          {/* Locked in: nothing left to fill in, so the heatmap and the ranked times sit side by side. */}
          {f && wide && n ? best : null}
        </View>
        {n && !(f && wide) ? <View onLayout={(e) => (ys.current.best = e.nativeEvent.layout.y)}>{best}</View> : null}
      </Screen>
      {showSavebar ? (
        <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: insets.bottom + 16, alignItems: 'center', paddingHorizontal: 16 }}>
          <View testID="savebar" style={{
            flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14, width: '100%', maxWidth: 480,
            backgroundColor: t.card, borderRadius: 16, borderWidth: 1, borderColor: t.line, paddingVertical: 10, paddingLeft: 16, paddingRight: 10,
            shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 20, shadowOffset: { width: 0, height: 8 }, elevation: 8,
          }}>
            <T w="semibold" size={14} style={{ flex: 1 }} numberOfLines={1}>{dirtyText.bar}</T>
            <Button small variant="primary" title="Save my times" onPress={save} loading={saving} testID="savebar-save" />
          </View>
        </View>
      ) : null}
    </View>
  );
}

function YesNo({ label, context, on, kind, onPress, stretch }: { label: string; context: string; on: boolean; kind: 'yes' | 'no'; onPress: () => void; stretch: boolean }) {
  const t = useTheme();
  const bg = on ? (kind === 'yes' ? t.good : mix(t.card, t.danger, 0.12)) : t.card;
  const border = on ? (kind === 'yes' ? t.good : t.danger) : t.lineStrong;
  const fg = on ? (kind === 'yes' ? t.goodText : t.danger) : t.text;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" {...pressed(on)} accessibilityLabel={`${label.replace(/^[✓✕] /, '')}, ${context}`}
      style={[{ minWidth: 76, minHeight: stretch ? 44 : 38, flex: stretch ? 1 : undefined, borderRadius: 10, borderWidth: 1.5, borderColor: border, backgroundColor: bg, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 }, isWeb && ({ cursor: 'pointer' } as any)]}>
      <T w="bold" size={14} color={fg}>{label}</T>
    </Pressable>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  const t = useTheme();
  return (
    <Row gap={6}>
      <View style={{ width: 14, height: 14, borderRadius: 4, backgroundColor: color, borderWidth: 1, borderColor: t.line }} />
      <Hint size={12}>{label}</Hint>
    </Row>
  );
}

function Tag({ text, bg, fg }: { text: string; bg: string; fg: string }) {
  return (
    <View style={{ backgroundColor: bg, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 2 }}>
      <T w="bold" size={12} color={fg}>{text}</T>
    </View>
  );
}
