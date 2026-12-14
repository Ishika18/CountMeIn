// Everything about "my reply" on the event page: who I am, the times I've picked (on the grid, typed or
// answered in the poll), the unsaved-changes state, and saving.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TextInputInstance } from 'react-native';
import { useNavigation, usePreventRemove } from 'expo-router';
import { toast } from '@/components/ui';
import { api, type EventData, type Suggestion } from '@/lib/api';
import { EMAIL_RE, hoursLabel, nowSec, todayIn } from '@/lib/format';
import { confirmAsync, isWeb } from '@/lib/platform';
import { QuickType } from '@/lib/quicktype';
import { store } from '@/lib/storage';
import type { useEvent } from '@/lib/useEvent';

const POLL_MIN_RESPONSES = 2;
const POLL_MAX_OPTIONS = 4;

interface QuickRes {
  slots: Set<number>; on: Set<number>; off: Set<number>; usable: Set<number>;
  understood: { neg: boolean; text: string }[]; unknown: string[]; fixes: [string, string][]; warnings: string[];
}

export const sameSet = (a: Set<number>, b: Set<number>) => a.size === b.size && [...a].every((s) => b.has(s));
export const findResponse = (responses: EventData['responses'], name: string) =>
  responses.find((r) => r.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase());

interface Options {
  adminToken: string | null;
  refresh: ReturnType<typeof useEvent>['refresh'];
  scrollTo: (key: string) => void;
  /** The organizer's first reply: point them at the invite link. */
  onFirstReply: () => void;
}

export function useMyTimes(ev: EventData, { adminToken, refresh, scrollTo, onFirstReply }: Options) {
  const navigation = useNavigation();
  const nameRef = useRef<TextInputInstance>(null);
  const quickRef = useRef<TextInputInstance>(null);

  // Who am I? The organizer already told us their name when creating the event.
  const [start] = useState(() => {
    const saved = store.get(`gs:name:${ev.id}`) || (ev.is_admin ? ev.organizer : '') || store.get('gs:lastName') || '';
    return { saved, reply: saved ? findResponse(ev.responses, saved) : undefined };
  });
  const [mine, setMine] = useState<Set<number>>(() => new Set(start.reply?.slots));
  const [pollNo, setPollNo] = useState<Set<number>>(new Set());
  const [dirty, setDirtyState] = useState(false);
  const [savedOnce, setSavedOnce] = useState(!!start.reply);
  const [name, setName] = useState(start.saved);
  const [email, setEmail] = useState(() => store.get(`gs:email:${ev.id}`) ?? store.get('gs:email') ?? '');
  const [emailBad, setEmailBad] = useState(false);
  const [status, setStatus] = useState<{ text: string; tone: '' | 'ok' | 'warn' }>(
    start.reply ? { text: `Editing ${start.reply.name}'s times.`, tone: 'ok' } : { text: '', tone: '' });
  const [saving, setSaving] = useState(false);
  const [quickText, setQuickText] = useState('');
  const [quickUndo, setQuickUndo] = useState<Set<number> | null>(null);
  const [clearUndo, setClearUndo] = useState<{ mine: Set<number>; pollNo: Set<number> } | null>(null);
  const clearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const storedShowAll = store.get(`gs:showall:${ev.id}`);
  // Grid shown? Remembered once the person chooses; otherwise the quick yes/no view for people who
  // haven't replied yet, and the grid for everyone else.
  const [showAll, setShowAllState] = useState<boolean>(() => storedShowAll === '1' ? true : storedShowAll === '0' ? false
    : !(!ev.closed_reason && ev.responses.length >= POLL_MIN_RESPONSES && ev.suggestions.length > 0 && !start.reply));
  const [pollOpts, setPollOpts] = useState<Suggestion[]>(() => ev.suggestions.slice(0, POLL_MAX_OPTIONS));

  const closed = ev.closed_reason;
  const tz = ev.tz;
  const slotSec = ev.slot_min * 60;
  const selectable = useCallback((s: number | null) => s != null && s + slotSec > nowSec(), [slotSec]);
  const blockSlots = useCallback((start: number) => {
    const out: number[] = [];
    for (let s = start; s < start + ev.duration_min * 60; s += slotSec) out.push(s);
    return out;
  }, [ev.duration_min, slotSec]);
  const find = useCallback((n: string) => findResponse(ev.responses, n), [ev.responses]);

  const pollOn = !closed && ev.responses.length >= POLL_MIN_RESPONSES && ev.suggestions.length > 0;
  const collapsed = pollOn && !showAll;

  // ------------------------------------------------------------ first load: who am I?
  const loadMine = useCallback((n: string) => {
    const r = find(n);
    setMine(new Set(r ? r.slots : []));
    setPollNo(new Set());
    setSavedOnce(!!r);
    setStatus(r ? { text: `Editing ${r.name}'s times.`, tone: 'ok' } : { text: '', tone: '' });
  }, [find]);

  useEffect(() => { store.set(`gs:seen:${ev.id}`, String(Date.now())); }, [ev.id]);

  // Keep the same poll rows while someone is answering; just refresh their counts.
  const [seenSuggestions, setSeenSuggestions] = useState(ev.suggestions);
  if (seenSuggestions !== ev.suggestions) {
    setSeenSuggestions(ev.suggestions);
    setPollOpts((prev) => (dirty && prev.length
      ? prev.map((o) => ev.suggestions.find((s) => s.start === o.start) || o)
      : ev.suggestions.slice(0, POLL_MAX_OPTIONS)));
  }

  // Replies closed: nothing can be saved, so drop "unsaved" state.
  if (closed && dirty) setDirtyState(false);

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

  // The grid is memoized: give it callbacks that never change, reading the latest state through a ref.
  const gridFns = useRef({ update, touched, dayToggle });
  useLayoutEffect(() => { gridFns.current = { update, touched, dayToggle }; });
  const onGridChange = useCallback((next: Set<number>) => { gridFns.current.update(next); gridFns.current.touched(); }, []);
  const onDayToggle = useCallback((c: number) => gridFns.current.dayToggle(c), []);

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

  // ------------------------------------------------------------ saving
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
    const existing = find(n);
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
        toast('🎉 Saved! Next: send the invite link to the group');
        onFirstReply();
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

  /** The organizer removed someone's reply: if that was this person's, start over. */
  const forget = (n: string) => {
    if (name.trim().toLocaleLowerCase() === n.toLocaleLowerCase() && !dirty) {
      setMine(new Set()); setSavedOnce(false); setStatus({ text: '', tone: '' });
    }
  };

  // ------------------------------------------------------------ derived bits for rendering
  const gridShown = !collapsed && !ev.final;
  const dirtyText = collapsed && !otherSlots()
    ? { line: `${pollSummary()} — not saved yet.`, bar: pollSummary() }
    : { line: mine.size ? `${hoursLabel(mine.size)} selected — not saved yet.` : 'No times selected — not saved yet.', bar: mine.size ? `${hoursLabel(mine.size)} selected` : 'All times cleared' };

  const adding = mine.size > 0;
  const same = want ? sameSet(want, mine) : false;
  const added = ghostOn?.size ?? 0;
  const removed = ghostOff?.size ?? 0;
  const onGrid = gridShown ? ' · dashed on the grid' : '';
  const quickView = !quick || !want ? null : {
    removed, same,
    button: same && want.size ? (gridShown ? '✓ On the grid' : '✓ Added')
      : !adding ? (gridShown ? 'Fill in grid' : 'Use these times')
      : added && !removed ? 'Add to my times' : !added && removed ? 'Remove from my times' : 'Update my times',
    count: same ? (want.size ? hoursLabel(want.size) : '')
      : !adding ? (want.size ? `${hoursLabel(want.size)}${onGrid}` : '')
      : `${[added && `+${hoursLabel(added)}`, removed && `−${hoursLabel(removed)}`].filter(Boolean).join(' ')}${onGrid}`,
    showReplace: adding && quick.usable.size > 0 && !sameSet(quick.usable, want),
    notes: [
      ...quick.warnings.map((w) => ({ text: w, warn: true })),
      ...quick.fixes.map(([a, b]) => ({ text: `Read “${a}” as “${b}”`, warn: false })),
      ...(quick.unknown.length ? [{ text: `Skipped: ${quick.unknown.map((w) => `“${w}”`).join(', ')}`, warn: false }] : []),
      ...(quick.slots.size && !quick.usable.size ? [{ text: 'Those times have already passed', warn: true }] : []),
      ...(!quick.understood.length && !quick.warnings.length ? [{ text: 'Not sure what you mean yet. Try a day and a time, like “Monday evening” or “Sat after 2pm”.', warn: false }] : []),
    ],
  };

  return {
    nameRef, quickRef, closed, name, setName, email, emailBad, status, saving, dirty, mine, savedOnce, dirtyText,
    onEmailChange: (v: string) => { setEmail(v); setEmailBad(false); },
    onNameBlur: () => { if (!dirty) loadMine(name); },
    quick, quickText, quickView, quickUndo, ghostOn, ghostOff, applyQuick,
    onQuickText: (v: string) => { setQuickText(v); setQuickUndo(null); },
    undoQuick: () => { if (quickUndo) { setMine(quickUndo); setQuickUndo(null); touched(); } },
    pollOn, collapsed, pollOpts, answerOf, answerPoll, otherSlots, setShowAll,
    gridShown, clearUndo, clearAll, onGridChange, onDayToggle, save, forget,
  };
}

export type MyTimes = ReturnType<typeof useMyTimes>;
