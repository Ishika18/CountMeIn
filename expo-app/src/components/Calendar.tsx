// Month calendar in a sheet: pick a range of days (create page) or one day (deadline).
import { useMemo, useState } from 'react';
import { Modal, Platform, Pressable, View } from 'react-native';
import { addDays, iso, parseIso } from '@/lib/format';
import { useTheme } from '@/theme';
import { Button, Row, T } from './ui';

const web = Platform.OS === 'web';

function monthGrid(year: number, month: number) {
  const first = new Date(year, month, 1);
  const lead = first.getDay(); // Sunday-first weeks
  const days: (Date | null)[] = Array.from({ length: lead }, () => null);
  const n = new Date(year, month + 1, 0).getDate();
  for (let d = 1; d <= n; d++) days.push(new Date(year, month, d));
  while (days.length % 7) days.push(null);
  return days;
}

const WEEKDAYS = Array.from({ length: 7 }, (_, i) =>
  new Date(2026, 0, 4 + i).toLocaleDateString(undefined, { weekday: 'narrow' }));

export function CalendarSheet({ visible, onClose, mode, start, end, min, max, maxSpan = 31, onDone, title }: {
  visible: boolean; onClose: () => void; mode: 'range' | 'single'; start: string; end?: string;
  min: string; max?: string; maxSpan?: number; title: string;
  onDone: (start: string, end: string) => void;
}) {
  const t = useTheme();
  const [a, setA] = useState(start);
  const [b, setB] = useState<string | null>(end ?? start);
  const [picking, setPicking] = useState<'start' | 'end'>('start');
  const first = parseIso(start);
  const [view, setView] = useState({ y: first.getFullYear(), m: first.getMonth() });
  const [synced, setSynced] = useState(visible);
  if (visible !== synced) {
    // Reopened: start from the current values.
    setSynced(visible);
    if (visible) {
      setA(start); setB(end ?? start); setPicking('start');
      const f = parseIso(start);
      setView({ y: f.getFullYear(), m: f.getMonth() });
    }
  }
  const days = useMemo(() => monthGrid(view.y, view.m), [view]);
  const monthName = new Date(view.y, view.m, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const minD = parseIso(min);
  const canPrev = new Date(view.y, view.m, 1) > minD;
  const spanLimit = mode === 'range' && picking === 'end' ? iso(addDays(parseIso(a), maxSpan - 1)) : null;

  const tap = (d: string) => {
    if (mode === 'single') { setA(d); setB(d); return; }
    if (picking === 'start' || (b && d < a)) {
      setA(d); setB(null); setPicking('end');
    } else {
      setB(d); setPicking('start');
    }
  };
  const label = (s: string) => parseIso(s).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 16 }} onPress={onClose}>
        <Pressable onPress={() => {}} style={{ backgroundColor: t.card, borderRadius: 18, padding: 16, width: '100%', maxWidth: 380, alignSelf: 'center' }}>
          <T w="bold" size={16}>{title}</T>
          {mode === 'range' ? (
            <T muted size={13} style={{ marginTop: 2 }}>
              {picking === 'end' ? `From ${label(a)} — now tap the last day (up to ${maxSpan} days)` : b ? `${label(a)} – ${label(b)}` : 'Tap the first day'}
            </T>
          ) : null}
          <Row style={{ justifyContent: 'space-between', marginTop: 12 }}>
            <Button small variant="link" title="‹ Prev" disabled={!canPrev} accessibilityLabel="Previous month"
              onPress={() => setView(({ y, m }) => (m ? { y, m: m - 1 } : { y: y - 1, m: 11 }))} />
            <T w="bold">{monthName}</T>
            <Button small variant="link" title="Next ›" accessibilityLabel="Next month"
              onPress={() => setView(({ y, m }) => (m < 11 ? { y, m: m + 1 } : { y: y + 1, m: 0 }))} />
          </Row>
          <View style={{ flexDirection: 'row', marginTop: 6 }}>
            {WEEKDAYS.map((w, i) => <T key={i} muted w="semibold" size={12} style={{ flex: 1, textAlign: 'center' }}>{w}</T>)}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 4 }}>
            {days.map((d, i) => {
              if (!d) return <View key={i} style={{ width: `${100 / 7}%`, height: 42 }} />;
              const s = iso(d);
              const disabled = s < min || (!!max && s > max) || (!!spanLimit && s > spanLimit);
              const end_ = b ?? a;
              const inRange = s >= a && s <= end_;
              const edge = s === a || s === end_;
              return (
                <Pressable
                  key={i}
                  disabled={disabled}
                  onPress={() => tap(s)}
                  accessibilityRole="button"
                  accessibilityLabel={d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
                  accessibilityState={{ selected: inRange, disabled }}
                  aria-selected={inRange}
                  style={[{ width: `${100 / 7}%`, height: 42, alignItems: 'center', justifyContent: 'center' }, web && ({ cursor: disabled ? 'default' : 'pointer' } as any)]}
                >
                  <View style={{
                    position: 'absolute', top: 3, bottom: 3, left: s === a ? '12%' : 0, right: s === end_ ? '12%' : 0,
                    backgroundColor: inRange ? t.accentSoft : 'transparent',
                    borderTopLeftRadius: s === a ? 18 : 0, borderBottomLeftRadius: s === a ? 18 : 0,
                    borderTopRightRadius: s === end_ ? 18 : 0, borderBottomRightRadius: s === end_ ? 18 : 0,
                  }} />
                  <View style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: edge ? t.accent : 'transparent' }}>
                    <T w={edge ? 'bold' : 'medium'} color={edge ? t.accentText : disabled ? t.lineStrong : t.text}>{d.getDate()}</T>
                  </View>
                </Pressable>
              );
            })}
          </View>
          <Row style={{ justifyContent: 'flex-end', marginTop: 12 }}>
            <Button small variant="link" title="Cancel" onPress={onClose} />
            <Button small variant="primary" title="Done" testID="calendar-done" onPress={() => { onDone(a, b ?? a); onClose(); }} />
          </Row>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
