// "When are you free?": name and email, typing times, answering the poll, the grid, and Save.
import { useRef, type RefObject } from 'react';
import { View, type TextInputInstance } from 'react-native';
import { TimeGrid } from '@/components/Grid';
import { Button, Card, Field, H2, Hint, Row, T } from '@/components/ui';
import { PollList } from '@/components/event/PollList';
import type { EventData } from '@/lib/api';
import { city, viewerTz } from '@/lib/format';
import { isWeb } from '@/lib/platform';
import type { MyTimes } from '@/lib/useMyTimes';
import { useTheme } from '@/theme';

interface Props {
  ev: EventData;
  m: MyTimes;
  wide: boolean;
  width: number;
  saveBtnRef: RefObject<any>;
  onGridLayout: (y: number) => void;
  onDragActive: (dragging: boolean) => void;
}

export function MyTimesCard({ ev, m, wide, width, saveBtnRef, onGridLayout, onDragActive }: Props) {
  const t = useTheme();
  const tz = ev.tz;
  const emailRef = useRef<TextInputInstance>(null);
  const {
    closed, mine, clearUndo, clearAll, name, setName, onNameBlur, email, emailBad, onEmailChange, nameRef, quickRef, save, saving,
    quick, quickView, quickText, onQuickText, quickUndo, undoQuick, applyQuick, pollOn, gridShown, ghostOn, ghostOff,
    onGridChange, onDayToggle, dirty, dirtyText, status,
  } = m;
  return (
    <Card style={wide ? { flex: 1, minWidth: 0 } : undefined} testID="mycard">
      <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 }}>
        <View style={{ flex: 1 }}>
          <H2>When are you free?</H2>
          <Hint>Times shown in {city(tz)} time{viewerTz !== tz ? ` (you're in ${city(viewerTz)})` : ''}</Hint>
        </View>
        {!closed && (mine.size || clearUndo) ? <Button small variant="link" title={clearUndo ? '↩ Undo clear' : 'Clear all'} onPress={clearAll} testID="clear" /> : null}
      </Row>
      {closed ? (
        <View style={{ marginBottom: 12 }} testID="closed-note">
          <T size={14} muted>
            {closed}
            {ev.final ? '' : ev.is_admin ? ' You can reopen replies or extend the deadline in Organizer settings above.'
              : ev.respond_by && ev.respond_by <= ev.now ? ` Message ${ev.organizer} if you still need to reply — they can reopen it.` : ''}
          </T>
        </View>
      ) : (
        <View>
          {/* Name + email */}
          <View style={{ marginBottom: 8 }}>
            <View style={{ flexDirection: width < 560 ? 'column' : 'row', gap: 8 }}>
              <Field ref={nameRef} testID="name" placeholder="Your name" maxLength={60} autoCapitalize="words" autoComplete="given-name"
                containerStyle={width < 560 ? undefined : { flex: 1 }}
                textContentType="givenName" value={name} returnKeyType={isWeb ? 'done' : 'next'} accessibilityLabel="Your name"
                onChangeText={setName} onBlur={onNameBlur} submitBehavior={isWeb ? undefined : 'submit'}
                onSubmitEditing={isWeb ? save : () => emailRef.current?.focus()} />
              <Field ref={emailRef} testID="email" placeholder="Email (optional)" maxLength={254} keyboardType="email-address" autoCapitalize="none"
                autoComplete="email" textContentType="emailAddress" autoCorrect={false} value={email} accessibilityLabel="Your email (optional)"
                error={emailBad ? "That email doesn't look right (or leave it blank)." : undefined}
                onChangeText={onEmailChange} onSubmitEditing={isWeb ? save : undefined} returnKeyType="done"
                accessibilityHint="Get a calendar invite when the time is locked in. Nobody else sees it."
                containerStyle={width < 560 ? undefined : { flex: 1 }} />
            </View>
          </View>
          {/* Type it / answer the poll / grid */}
          <View style={{ marginBottom: 14 }}>
            <View style={{ gap: 8 }}>
              <Field ref={quickRef} testID="quick-text" multiline maxLength={400} value={quickText}
                placeholder="Type when you're free, e.g. weekdays after 6, Sat 10–2" accessibilityLabel="Type when you're free"
                accessibilityHint="Write it like a text: weekdays after 6 except Friday, every other Monday evening, not next week, Sat 10 to 2"
                onChangeText={onQuickText}
                blurOnSubmit={false}
                onKeyPress={isWeb ? (e: any) => {
                  if (e.nativeEvent.key === 'Enter' && !e.nativeEvent.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault?.(); applyQuick('add'); }
                } : undefined}
                style={{ minHeight: 44 }} />
              {quick && quickView ? (
                <View style={{ gap: 8 }} testID="quick-out">
                  <Row wrap gap={6}>
                    {quick.understood.map((u, i) => (
                      <View key={i} style={{ flexDirection: 'row', gap: 5, alignItems: 'center', paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999, backgroundColor: u.neg ? t.cell : t.goodSoft }}>
                        <T w="bold" size={12} color={u.neg ? t.muted : t.good}>{u.neg ? '✕' : '✓'}</T>
                        <T w="semibold" size={13} color={u.neg ? t.muted : t.text}>{u.neg ? 'Not ' : ''}{u.text}</T>
                      </View>
                    ))}
                  </Row>
                  {quickView.notes.map((n, i) => <T key={i} size={13} w={n.warn ? 'semibold' : 'regular'} color={n.warn ? t.danger : t.muted}>{n.text}</T>)}
                  <Row wrap>
                    <Button small variant="primary" title={quickView.button} testID="quick-apply" disabled={(!quick.usable.size && !quickView.removed) || quickView.same} onPress={() => applyQuick('add')} />
                    {quickView.showReplace ? <Button small variant="link" title="Replace all my times instead" onPress={() => applyQuick('replace')} /> : null}
                    {quickUndo ? <Button small variant="link" title="Undo" onPress={undoQuick} /> : null}
                    <Hint>{quickView.count}</Hint>
                  </Row>
                </View>
              ) : null}
              {pollOn ? <PollList ev={ev} m={m} /> : null}
            </View>
          </View>
          {gridShown ? (
            <View style={{ marginBottom: 16 }} onLayout={(e) => onGridLayout(e.nativeEvent.layout.y)}>
              <TimeGrid
                testID="my-grid" kind="edit" grid={ev.grid} slotMin={ev.slot_min} mine={mine} locked={!!closed}
                ghostOn={ghostOn} ghostOff={ghostOff}
                onChange={onGridChange} onDayToggle={onDayToggle} onDragActive={onDragActive}
              />
              <Hint size={12} style={{ marginTop: 10 }}>{isWeb ? 'Drag over' : 'Swipe over'} the times you&apos;re free, or tap a day for all of it.</Hint>
            </View>
          ) : null}
          {/* Save, after the grid it saves */}
          <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
            <View ref={saveBtnRef} collapsable={false} style={width < 560 ? { flex: 1 } : undefined}>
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
}
