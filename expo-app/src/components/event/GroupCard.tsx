// "Everyone's availability": who replied, and the heatmap of when people are free.
import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { TimeGrid } from '@/components/Grid';
import { Avatar, Button, Card, H2, Hint, Row, T, pressed } from '@/components/ui';
import type { EventData } from '@/lib/api';
import { fmtDayShort, fmtTime } from '@/lib/format';
import { isWeb } from '@/lib/platform';
import { findResponse } from '@/lib/useMyTimes';
import { mix, useTheme } from '@/theme';

interface Props {
  ev: EventData;
  wide: boolean;
  onRemove: (name: string) => void;
  shareInvite: () => void;
}

export function GroupCard({ ev, wide, onRemove, shareInvite }: Props) {
  const t = useTheme();
  const tz = ev.tz;
  const f = ev.final;
  const n = ev.responses.length;
  const [focusPerson, setFocusPerson] = useState<string | null>(null); // show just this person's times
  const [cell, setCell] = useState<number | null>(null);
  const focus = focusPerson ? findResponse(ev.responses, focusPerson) : undefined;
  const shown = useMemo(() => (focus ? [focus] : ev.responses), [focus, ev.responses]);
  const counts = useMemo(() => {
    const c = new Map<number, number>();
    for (const r of shown) for (const s of r.slots) c.set(s, (c.get(s) || 0) + 1);
    return c;
  }, [shown]);
  const cellFree = cell != null ? ev.responses.filter((r) => r.slots.includes(cell)).map((r) => r.name) : [];
  const cellBusy = cell != null ? ev.responses.filter((r) => !r.slots.includes(cell)).map((r) => r.name) : [];
  return (
    <Card style={wide ? [{ flex: 1, minWidth: 0 }, isWeb && !f && ({ position: 'sticky', top: 16 } as any)] : undefined} testID="groupcard">
      <H2>Everyone&apos;s availability</H2>
      <Hint style={{ marginBottom: 12 }} testID="resp-count">
        {!n ? 'Nobody has replied yet.'
          : focus ? `Only ${focus.name}'s times. Tap again for everyone.`
          : `${n} ${n === 1 ? 'reply' : 'replies'}${n > 1 ? ' · tap a name to see just theirs' : ''}`}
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
                  <Pressable onPress={() => onRemove(r.name)} accessibilityRole="button" accessibilityLabel={`Remove ${r.name}'s reply`} hitSlop={8}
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
        <View style={{ alignItems: 'center', paddingVertical: 24, paddingHorizontal: 16 }} testID="group-empty">
          <Hint style={{ textAlign: 'center' }}>Everyone&apos;s free times will show up here.</Hint>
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
      <View style={{ minHeight: 40, marginTop: 10 }} testID="cell-info">
        {cell == null ? <Hint>{isWeb ? 'Hover or tap' : 'Tap'} a time to see who&apos;s free.</Hint>
          : !n ? <Hint><T w="bold" size={13}>{fmtDayShort(cell, tz)}, {fmtTime(cell, tz)}</T> — no responses yet.</Hint>
          : (
            <Hint>
              <T w="bold" size={13}>{fmtDayShort(cell, tz)}, {fmtTime(cell, tz)}</T> · <T w="bold" size={13}>{cellFree.length} of {n}</T> free
              {cellFree.length ? `\nFree: ${cellFree.join(', ')}` : ''}{cellBusy.length ? `\nNot free: ${cellBusy.join(', ')}` : ''}
            </Hint>
          )}
      </View>
      </>
      )}
    </Card>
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
