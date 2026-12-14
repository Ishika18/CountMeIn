// The top card: title, who's organizing, deadline, "best so far", and the share/organizer controls.
import { Pressable, View } from 'react-native';
import { Button, Card, H1, Kicker, Meta, Row, T, toast } from '@/components/ui';
import { OrganizerSettings } from '@/components/OrganizerSettings';
import { eventLink, type EventData } from '@/lib/api';
import { city, durationLabel, fmtDayShort, fmtRange, fmtTime, relTime } from '@/lib/format';
import { copyText } from '@/lib/platform';
import type { useEvent } from '@/lib/useEvent';
import { useTheme } from '@/theme';

interface Props {
  ev: EventData;
  width: number;
  adminToken: string | null;
  refresh: ReturnType<typeof useEvent>['refresh'];
  pulse: boolean;
  lockIn: (start: number | null) => void;
  shareInvite: () => void;
  scrollTo: (key: string) => void;
}

export function EventHeader({ ev, width, adminToken, refresh, pulse, lockIn, shareInvite, scrollTo }: Props) {
  const t = useTheme();
  const tz = ev.tz;
  const top = ev.suggestions[0];
  return (
    <Card testID="header">
      <Kicker>{ev.is_admin ? 'Your event' : `${ev.organizer} invited you`}</Kicker>
      <H1 testID="event-title">{ev.title}</H1>
      <View style={{ marginTop: 2 }}>
        <Meta items={[`By ${ev.organizer}`, durationLabel(ev.duration_min) + (ev.min_stay_min ? ` · drop in for ${durationLabel(ev.min_stay_min)}+` : ''), `${city(tz)} time`]} />
      </View>
      {ev.notes ? <T style={{ marginTop: 12 }}>{ev.notes}</T> : null}
      {ev.respond_by && !ev.final ? (
        <T w="semibold" size={14} muted={ev.respond_by <= ev.now} testID="deadline" style={{ marginTop: 10 }}>
          {ev.respond_by > ev.now
            ? `Reply by ${fmtDayShort(ev.respond_by, tz)}, ${fmtTime(ev.respond_by, tz)} · ${relTime(ev.respond_by - ev.now)} left`
            : `Replies closed ${fmtDayShort(ev.respond_by, tz)}, ${fmtTime(ev.respond_by, tz)}`}
        </T>
      ) : null}
      {top && !ev.final && ev.responses.length >= 2 ? (
        <View testID="best-peek" style={{ marginTop: 16, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 12, backgroundColor: t.accentSoft }}>
          <T w="semibold" size={12} color={t.accent} style={{ textTransform: 'uppercase', letterSpacing: 0.6 }}>Best so far</T>
          <T w="bold" size={17} style={{ marginTop: 2 }}>{fmtRange(top.start, top.end, tz)}</T>
          <T size={13} muted>{top.count === top.total ? 'Everyone can make it' : `${top.count} of ${top.total} can make it`}</T>
          <Row style={{ marginTop: 8, marginLeft: -6 }}>
            {ev.is_admin ? <Button small variant="primary" title="Lock in" onPress={() => lockIn(top.start)} testID="peek-lock" style={{ marginLeft: 6 }} /> : null}
            <Button small variant="link" color={t.accent} title="All options ↓" onPress={() => scrollTo('best')} />
          </Row>
        </View>
      ) : null}
      {ev.is_admin ? (
        <View style={{ flexDirection: width < 520 ? 'column' : 'row', gap: 8, marginTop: 18 }}>
          <Pressable onPress={() => copyText(eventLink(ev.id)).then((ok) => ok && toast('🔗 Link copied — send it to the group!'))} style={{ flex: 1 }} accessibilityLabel="Link to share" accessibilityRole="button">
            <View style={{ borderWidth: 1, borderColor: t.lineStrong, backgroundColor: t.cell, borderRadius: 10, paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' }}>
              <T muted size={14} numberOfLines={1} selectable testID="share-link">{eventLink(ev.id)}</T>
            </View>
          </Pressable>
          <View style={pulse ? { borderRadius: 14, shadowColor: t.accent, shadowOpacity: 0.7, shadowRadius: 14, shadowOffset: { width: 0, height: 0 } } : null}>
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
}
