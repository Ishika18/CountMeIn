// The event page: add your times, see everyone's, pick / lock in the best time.
import type { ScrollViewInstance, HostInstance } from 'react-native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Brand, Screen } from '@/components/Screen';
import { Button, Card, H2, T, toast } from '@/components/ui';
import { BestTimes } from '@/components/event/BestTimes';
import { EventHeader } from '@/components/event/EventHeader';
import { FinalCard } from '@/components/event/FinalCard';
import { GroupCard } from '@/components/event/GroupCard';
import { MyTimesCard } from '@/components/event/MyTimesCard';
import { api, eventLink, type EventData } from '@/lib/api';
import { city, fmtRange } from '@/lib/format';
import { confirmAsync, isWeb, shareOrCopy } from '@/lib/platform';
import { store } from '@/lib/storage';
import { useEvent } from '@/lib/useEvent';
import { useMyTimes } from '@/lib/useMyTimes';
import { useTheme } from '@/theme';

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
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const wide = width >= 900;
  const f = ev.final;
  const n = ev.responses.length;
  const scroll = useRef<ScrollViewInstance>(null);
  const ys = useRef<Record<string, number>>({});
  const saveBtn = useRef<HostInstance>(null);
  const [dragging, setDragging] = useState(false);
  const [saveBtnVisible, setSaveBtnVisible] = useState(true);
  const [pulse, setPulse] = useState(false);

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

  const m = useMyTimes(ev, {
    adminToken, refresh, scrollTo,
    onFirstReply: () => { scrollTo('header'); setPulse(true); setTimeout(() => setPulse(false), 2600); },
  });

  useEffect(() => { if (isWeb && typeof document !== 'undefined') document.title = `${ev.title} · Count Me In`; }, [ev.title]);

  // ------------------------------------------------------------ actions
  async function removeResponse(name: string) {
    if (!(await confirmAsync(`Remove ${name}'s reply?`, `Use this for duplicates or typo'd names. ${name} can reply again with the link.`, 'Remove', true))) return;
    try {
      await api(`/api/events/${ev.id}/remove`, { method: 'POST', body: { name }, adminToken });
      await refresh({ quiet: true, force: true });
      m.forget(name);
      toast(`Removed ${name}'s reply`);
    } catch (err: any) { toast(err.message); }
  }

  async function lockIn(start: number | null) {
    try {
      const res = await api<{ emailed: number }>(`/api/events/${ev.id}/finalize`, { method: 'POST', body: { start }, adminToken });
      const fresh = await refresh({ force: true, quiet: true });
      const sent = res.emailed || 0;
      const mailed = !sent ? '' : fresh.email_alerts && !fresh.email_alerts.sending
        ? ` ${sent} email${sent === 1 ? '' : 's'} saved to the server's outbox (email isn't set up).`
        : ` Calendar invite emailed to ${sent} ${sent === 1 ? 'person' : 'people'}.`;
      toast(start ? `🎉 Locked in!${mailed || ' Everyone with the link will see it.'}` : 'Unlocked — pick another time');
      // The final card sits right under the title: show both (wherever the lock was pressed).
      if (start) setTimeout(() => scroll.current?.scrollTo({ y: 0, animated: true }), 60);
    } catch (err: any) { toast(err.message); }
  }

  async function shareInvite() {
    const url = eventLink(ev.id);
    const text = f ? `"${ev.title}" is set for ${fmtRange(f.start, f.end, ev.tz, true)}.` : `When are you free for "${ev.title}"?`;
    const r = await shareOrCopy({ title: ev.title, text, url, copy: url });
    if (r === 'copied') toast('🔗 Link copied — send it to the group!');
    else if (r === 'failed') toast(url);
  }

  async function tellGroup() {
    const r = await shareOrCopy({
      title: ev.title,
      text: `📅 "${ev.title}" is set for ${fmtRange(f!.start, f!.end, ev.tz, true)} (${city(ev.tz)} time). Add it to your calendar:`,
      url: eventLink(ev.id),
    });
    if (r === 'copied') toast('📣 Message copied — paste it in the group chat');
  }

  if (!m.ready) return <Screen><Brand /><ActivityIndicator style={{ marginTop: 40 }} /></Screen>;

  const best = <BestTimes ev={ev} wide={wide} lockIn={lockIn} />;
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
        <View onLayout={(e) => (ys.current.header = e.nativeEvent.layout.y)}>
          <EventHeader ev={ev} width={width} adminToken={adminToken} refresh={refresh} pulse={pulse}
            lockIn={lockIn} shareInvite={shareInvite} scrollTo={scrollTo} />
        </View>
        {f ? <View onLayout={(e) => (ys.current.final = e.nativeEvent.layout.y)}><FinalCard ev={ev} width={width} lockIn={lockIn} tellGroup={tellGroup} /></View> : null}
        <View
          style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 16 : 0, alignItems: wide ? 'flex-start' : 'stretch' }}
          onLayout={(e) => {
            ys.current.mycard = e.nativeEvent.layout.y;
            ys.current.mygrid = e.nativeEvent.layout.y + (ys.current.mygridLocal ?? 0);
          }}
        >
          {f ? null : (
            <MyTimesCard ev={ev} m={m} wide={wide} width={width} saveBtnRef={saveBtn}
              onGridLayout={(y) => (ys.current.mygridLocal = y)} onDragActive={setDragging} />
          )}
          <GroupCard ev={ev} wide={wide} onRemove={removeResponse} shareInvite={shareInvite} />
          {/* Locked in: nothing left to fill in, so the heatmap and the ranked times sit side by side. */}
          {f && wide && n ? best : null}
        </View>
        {n && !(f && wide) ? <View onLayout={(e) => (ys.current.best = e.nativeEvent.layout.y)}>{best}</View> : null}
      </Screen>
      {m.dirty && !m.closed && !saveBtnVisible ? (
        <SaveBar text={m.dirtyText.bar} saving={m.saving} onSave={m.save} bottom={insets.bottom + 16} />
      ) : null}
    </View>
  );
}

/** Floating "Save my times" bar, for when the real Save button has scrolled out of view. */
function SaveBar({ text, saving, onSave, bottom }: { text: string; saving: boolean; onSave: () => void; bottom: number }) {
  const t = useTheme();
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom, alignItems: 'center', paddingHorizontal: 16 }}>
      <View testID="savebar" style={{
        flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14, width: '100%', maxWidth: 480,
        backgroundColor: t.card, borderRadius: 16, borderWidth: 1, borderColor: t.line, paddingVertical: 10, paddingLeft: 16, paddingRight: 10,
        shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 20, shadowOffset: { width: 0, height: 8 }, elevation: 8,
      }}>
        <T w="semibold" size={14} style={{ flex: 1 }} numberOfLines={1}>{text}</T>
        <Button small variant="primary" title="Save my times" onPress={onSave} loading={saving} testID="savebar-save" />
      </View>
    </View>
  );
}
