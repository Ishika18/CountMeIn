// "Best times": the ranked options, with Lock in for the organizer.
import { View } from 'react-native';
import { Button, Card, H2, Hint, Row, T } from '@/components/ui';
import { calendarLinks } from '@/lib/calendar';
import { whoLine } from '@/lib/attendance';
import { durationLabel, fmtRange, yourTime } from '@/lib/format';
import { openUrl } from '@/lib/platform';
import type { EventData } from '@/lib/api';
import { useTheme } from '@/theme';

export function BestTimes({ ev, wide, lockIn }: { ev: EventData; wide: boolean; lockIn: (start: number | null) => void }) {
  const t = useTheme();
  const tz = ev.tz;
  const f = ev.final;
  const n = ev.responses.length;
  const dur = durationLabel(ev.duration_min);
  return (
    <Card testID="best" style={wide && f ? { flex: 1, minWidth: 0 } : undefined}>
      <H2>Best times</H2>
      {ev.suggestions.length && !f ? (
        <Hint style={{ marginTop: 2 }}>{ev.is_admin ? 'Lock one in to tell everyone.' : `${ev.organizer} will pick the final time.`}</Hint>
      ) : null}
      <View style={{ marginTop: 10 }}>
        {!ev.suggestions.length ? (
          <View style={{ alignItems: 'center', padding: 20 }}>
            <T muted style={{ textAlign: 'center' }}>
              {`Nobody has a free stretch of ${ev.min_stay_min ? `at least ${durationLabel(ev.min_stay_min)}` : `the full ${dur}`} yet.\nAsk people to add more times, or make the event shorter.`}
            </T>
          </View>
        ) : null}
        {ev.suggestions.length && ev.suggestions[0].count < n ? (
          <Hint size={14} style={{ marginBottom: 4 }}>No time works for everyone yet. These are the closest.</Hint>
        ) : null}
        {ev.suggestions.map((s, i) => {
          const isFinal = !!f && f.start === s.start;
          const isTop = i === 0 && !f;
          const yt = yourTime(s.start, s.end, tz);
          return (
            <View key={s.start} testID={`sugg-${i}`} style={{
              flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14,
              borderTopWidth: i ? 1 : 0, borderTopColor: t.line,
            }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Row wrap>
                  <T w="semibold" size={15}>{fmtRange(s.start, s.end, tz)}</T>
                  {isFinal ? <Tag text="Final" bg={t.goodSoft} fg={t.good} /> : null}
                </Row>
                {yt ? <T w="semibold" size={12.5} color={t.accent}>{yt}</T> : null}
                <T muted size={13} style={{ marginTop: 2 }}>
                  {whoLine(s, tz)}
                </T>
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
}

function Tag({ text, bg, fg }: { text: string; bg: string; fg: string }) {
  return (
    <View style={{ backgroundColor: bg, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 2 }}>
      <T w="bold" size={12} color={fg}>{text}</T>
    </View>
  );
}
