// "It's happening": the locked-in time, calendar buttons, and (for the organizer) who got the email.
import { Platform, View } from 'react-native';
import { Button, Card, Hint, Kicker, Row, T } from '@/components/ui';
import { icsUrl, type EventData } from '@/lib/api';
import { finalWhoLine } from '@/lib/attendance';
import { calendarLinks } from '@/lib/calendar';
import { fmtDayLong, fmtHours, fmtRange, yourTime } from '@/lib/format';
import { isWeb, openUrl } from '@/lib/platform';
import { mix, useTheme } from '@/theme';

interface Props {
  ev: EventData;
  width: number;
  lockIn: (start: number | null) => void;
  tellGroup: () => void;
}

export function FinalCard({ ev, width, lockIn, tellGroup }: Props) {
  const t = useTheme();
  const tz = ev.tz;
  const f = ev.final!;
  const closed = ev.closed_reason;
  const links = calendarLinks(ev, f.start, f.end);
  const yt = yourTime(f.start, f.end, tz);
  const a = ev.email_alerts;
  // Phones: Google on its own row, the rest side by side, instead of a ragged wrap.
  const calGrow = width < 560 ? { flexGrow: 1, flexBasis: '40%' as const } : undefined;
  const calMain = width < 560 ? { flexGrow: 1, flexBasis: '100%' as const } : undefined;
  return (
    <Card testID="final" style={{ borderColor: mix(t.card, t.good, 0.55) }}>
      <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <View style={{ flex: 1 }}>
          <Kicker color={t.good}>It&apos;s happening</Kicker>
          <View testID="final-when" accessibilityLabel={fmtRange(f.start, f.end, tz, true)}>
            <T w="bold" size={24} style={{ letterSpacing: -0.4, lineHeight: 30 }}>{fmtDayLong(f.start, tz)}</T>
            <T w="bold" size={20} style={{ lineHeight: 26 }} color={t.good}>{fmtHours(f.start, f.end, tz)}</T>
          </View>
          {yt ? <T w="semibold" size={14} color={t.accent}>{yt}</T> : null}
        </View>
      </Row>
      {ev.responses.length ? (
        <T muted size={14} style={{ marginTop: 6 }}>
          {finalWhoLine(f, tz)}
        </T>
      ) : null}
      <Row wrap style={{ marginTop: 14 }}>
        <Button variant="good" title="Add to Google Calendar" href={links.google} onPress={() => openUrl(links.google)} style={calMain} />
        <Button title="Outlook" href={links.outlook} onPress={() => openUrl(links.outlook)} style={calGrow} />
        {Platform.OS !== 'android' ? <Button title={isWeb ? 'Apple / .ics' : 'Apple Calendar'} href={icsUrl(ev.id)} download onPress={() => openUrl(icsUrl(ev.id))} style={calGrow} /> : null}
        {ev.is_admin ? <Button title="Tell the group" onPress={tellGroup} testID="tell-group" style={calGrow} /> : null}
        {ev.is_admin ? <Button variant="link" title="Change time" onPress={() => lockIn(null)} testID="unlock" /> : null}
      </Row>
      {a ? (
        <Hint style={{ marginTop: 12 }}>
          {!a.count ? 'Nobody left an email, so send the time to the group yourself.'
            : a.limit_reached ? "Invites were already emailed for several earlier times, so this one wasn't. Use \"Tell the group\" to share it."
            : !a.sending ? `${a.count} ${a.count === 1 ? 'person' : 'people'} left an email, but email isn't set up on this server, so the invites were saved to its outbox folder.`
            : `${a.count} ${a.count === 1 ? 'person' : 'people'} got an email with a calendar invite.${ev.responses.length > a.count ? ' Tell the rest yourself.' : ''}`}
        </Hint>
      ) : null}
      {closed ? <Hint style={{ marginTop: 10 }} testID="closed-note">Replies are closed now that the time is locked in.</Hint> : null}
    </Card>
  );
}
