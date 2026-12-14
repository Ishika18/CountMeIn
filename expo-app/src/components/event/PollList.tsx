// "Or just answer the top times": Yes / No rows for the best options so far.
import { Pressable, View } from 'react-native';
import { AvatarStack, Button, Hint, Row, T, pressed } from '@/components/ui';
import type { EventData } from '@/lib/api';
import { fmtRange, hoursLabel, yourTime } from '@/lib/format';
import { isWeb } from '@/lib/platform';
import type { MyTimes } from '@/lib/useMyTimes';
import { mix, useTheme } from '@/theme';

export function PollList({ ev, m }: { ev: EventData; m: MyTimes }) {
  const t = useTheme();
  const tz = ev.tz;
  const f = ev.final;
  const { savedOnce, pollOpts, answerOf, answerPoll, otherSlots, collapsed, setShowAll } = m;
  return (
    <View style={{ gap: 8, marginTop: 14 }} testID="poll">
      <T size={14} muted>{savedOnce ? 'Your answers to the top times:' : 'Or just answer the top times so far:'}</T>
      <View style={{ borderTopWidth: 1, borderTopColor: t.line }}>
      {pollOpts.map((o) => {
        const ans = answerOf(o.start);
        const yt = yourTime(o.start, o.end, tz);
        return (
          <View key={o.start} accessibilityLabel={fmtRange(o.start, o.end, tz)} testID={`poll-${o.start}`}
            style={{
              borderBottomWidth: 1, borderBottomColor: t.line, paddingVertical: 12, gap: 12,
              flexDirection: 'row', alignItems: 'center',
            }}>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <T w="bold" size={15} color={ans === 'no' ? t.muted : t.text}>{fmtRange(o.start, o.end, tz)}</T>
              {yt ? <T w="semibold" size={12.5} color={t.accent}>{yt}</T> : null}
              <Row gap={0} style={{ marginTop: 2 }}>
                <AvatarStack names={o.free} max={4} size={20} />
                <T muted size={12.5} style={{ flexShrink: 1 }}>{o.count === o.total ? 'Everyone so far' : `${o.count} of ${o.total} can make it`}{ans === 'part' ? ' · you marked part of it' : ''}</T>
              </Row>
            </View>
            <Row gap={6}>
              <YesNo label="Yes" context={fmtRange(o.start, o.end, tz)} on={ans === 'yes'} kind="yes" onPress={() => answerPoll(o.start, 'yes')} />
              <YesNo label="No" context={fmtRange(o.start, o.end, tz)} on={ans === 'no'} kind="no" onPress={() => answerPoll(o.start, 'no')} />
            </Row>
          </View>
        );
      })}
      </View>
      <Row wrap style={{ justifyContent: 'space-between' }}>
        <Hint size={12.5}>{otherSlots() ? `+ ${hoursLabel(otherSlots())} at other times` : ''}</Hint>
        {!f ? <Button small variant="link" color={t.accent} title={collapsed ? 'Show the grid' : 'Hide the grid'} onPress={() => setShowAll(collapsed)} testID="poll-toggle" /> : null}
      </Row>
    </View>
  );
}

function YesNo({ label, context, on, kind, onPress }: { label: string; context: string; on: boolean; kind: 'yes' | 'no'; onPress: () => void }) {
  const t = useTheme();
  const bg = on ? (kind === 'yes' ? t.good : mix(t.card, t.danger, 0.12)) : t.card;
  const border = on ? (kind === 'yes' ? t.good : t.danger) : t.lineStrong;
  const fg = on ? (kind === 'yes' ? t.goodText : t.danger) : t.text;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" {...pressed(on)} accessibilityLabel={`${label}, ${context}`}
      style={[{ minWidth: 50, minHeight: 42, borderRadius: 10, borderWidth: 1, borderColor: border, backgroundColor: bg, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 }, isWeb && ({ cursor: 'pointer' } as any)]}>
      <T w="semibold" size={14} color={fg}>{label}</T>
    </Pressable>
  );
}
