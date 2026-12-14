// The time grid. Two kinds:
//  - "edit": your own availability. Web: drag across cells (mouse or finger). Phones: tap a cell,
//    or press-and-hold then drag to paint a block; a quick swipe still scrolls the page.
//    Tap a day's header to select/clear the whole day.
//  - "heat": everyone's availability as a heatmap. Tap (or hover, on the web) to see who's free.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Platform, Pressable, ScrollView, View, type GestureResponderEvent, type LayoutChangeEvent, type NativeSyntheticEvent,
  type NativeScrollEvent,
} from 'react-native';
import {
  GestureDetector, ScrollView as GHScrollView, useCompetingGestures, usePanGesture, useTapGesture,
} from 'react-native-gesture-handler';
import type { Grid as GridData } from '@/lib/api';
import { dayParts, minuteLabel, nowSec } from '@/lib/format';
import { mix, useTheme } from '@/theme';
import { T } from './ui';

const web = Platform.OS === 'web';
const CELL_H = web ? 20 : 24;
const GAP = 3;
const LABEL_W = 42;
const HEAD_H = 52;
const HScroll: any = web ? ScrollView : GHScrollView;

// Every side set explicitly: the per-side widths above would otherwise win over borderWidth.
const box = (w: number, c: string, r: number) => ({
  borderTopWidth: w, borderBottomWidth: w, borderLeftWidth: w, borderRightWidth: w,
  borderTopColor: c, borderBottomColor: c, borderLeftColor: c, borderRightColor: c,
  borderTopLeftRadius: r, borderTopRightRadius: r, borderBottomLeftRadius: r, borderBottomRightRadius: r,
});

const Cell = memo(function Cell({ bg, hour, first, last, outlined, dashed, w }: {
  bg: string; hour: boolean; first: boolean; last: boolean; outlined: string | null; dashed: string | null; w: number;
}) {
  const t = useTheme();
  return (
    <View
      style={{
        width: w, height: CELL_H, backgroundColor: bg,
        borderTopWidth: hour && !first ? 1 : 0, borderTopColor: t.lineStrong,
        borderBottomWidth: last ? 0 : 1, borderBottomColor: mix(t.line, t.cell, 0.5),
        borderTopLeftRadius: first ? 6 : 0, borderTopRightRadius: first ? 6 : 0,
        borderBottomLeftRadius: last ? 6 : 0, borderBottomRightRadius: last ? 6 : 0,
        ...(outlined ? box(2, outlined, 3) : null),
        ...(dashed ? { ...box(1.5, dashed, 2), borderStyle: 'dashed' as const } : null),
      }}
    />
  );
});

export interface GridProps {
  grid: GridData;
  slotMin: number;
  kind: 'edit' | 'heat';
  // edit
  mine?: Set<number>;
  ghostOn?: Set<number> | null;
  ghostOff?: Set<number> | null;
  locked?: boolean;
  /** Called once a tap or drag is finished, with the new selection. */
  onChange?: (next: Set<number>) => void;
  onDayToggle?: (col: number) => void;
  // heat
  counts?: Map<number, number>;
  total?: number;
  allHighlight?: boolean;
  selected?: number | null;
  onSelect?: (slot: number) => void;
  // both
  onDragActive?: (active: boolean) => void;
  testID?: string;
}

function TimeGridInner(p: GridProps) {
  const t = useTheme();
  const { grid, slotMin } = p;
  const nCols = grid.days.length;
  const nRows = grid.minutes.length;
  const [width, setWidth] = useState(0);
  const [atEnd, setAtEnd] = useState(true);
  const [live, setLive] = useState<Set<number> | null>(null); // the selection while a drag is in progress
  const contentW = useRef(0);
  const hscroll = useRef<any>(null);
  const scrollX = useRef(0);
  const colW = width ? Math.max(40, Math.min(84, Math.floor((width - LABEL_W - GAP * nCols) / nCols))) : 44;
  const step = colW + GAP;
  const now = nowSec();
  const isPast = (s: number | null) => s == null || s + slotMin * 60 <= now;
  const mine = live ?? p.mine ?? new Set<number>();

  // Typed times preview off to the side (e.g. the weekend on a phone)? Scroll sideways to show them.
  // Only when none of the changed days is already in view, so it never jumps around while you type.
  const ghostKey = [...(p.ghostOn ?? []), ...(p.ghostOff ?? [])].sort((a, b) => a - b).join(',');
  useEffect(() => {
    const changed = new Set<number>(ghostKey ? ghostKey.split(',').map(Number) : []);
    const viewW = width - LABEL_W;
    if (!changed.size || viewW <= 0 || contentW.current <= viewW + 4) return;
    const colsHit = grid.days.map((d, c) => (d.slots.some((x) => x != null && changed.has(x)) ? c : -1)).filter((c) => c >= 0);
    if (!colsHit.length) return;
    const x0 = scrollX.current;
    const inView = (c: number) => c * step >= x0 - 1 && c * step + colW <= x0 + viewW + 1;
    if (colsHit.some(inView)) return;
    const x = Math.max(0, Math.min(colsHit[0] * step - 8, contentW.current - viewW));
    hscroll.current?.scrollTo({ x, animated: true });
    scrollX.current = x;
  }, [ghostKey, width, step, colW, grid.days]);

  // Latest props for gesture callbacks (they're created once per render but may fire later).
  const latest = useRef(p);
  useLayoutEffect(() => { latest.current = p; });

  const drag = useRef<null | { r: number; c: number; add: boolean; base: Set<number>; x0: number; y0: number; px: number; py: number; last: string; cur: Set<number> }>(null);

  const cellAt = (x: number, y: number) => ({
    c: Math.max(0, Math.min(nCols - 1, Math.floor(x / step))),
    r: Math.max(0, Math.min(nRows - 1, Math.floor(y / CELL_H))),
  });
  const slotAt = (x: number, y: number) => {
    const { r, c } = cellAt(x, y);
    return { r, c, s: grid.days[c]?.slots[r] ?? null };
  };

  const startDrag = (x: number, y: number, px = 0, py = 0) => {
    const { r, c, s } = slotAt(x, y);
    if (s == null || isPast(s)) { drag.current = null; return; }
    const base = new Set(latest.current.mine);
    latest.current.onDragActive?.(true);
    drag.current = { r, c, add: !base.has(s), base, x0: x, y0: y, px, py, last: '', cur: base };
    paintTo(r, c);
  };
  const paintTo = (r1: number, c1: number) => {
    const d = drag.current;
    if (!d) return;
    const key = `${r1},${c1}`;
    if (key === d.last) return;
    d.last = key;
    const next = new Set(d.base);
    const [rA, rB] = [Math.min(d.r, r1), Math.max(d.r, r1)];
    const [cA, cB] = [Math.min(d.c, c1), Math.max(d.c, c1)];
    for (let c = cA; c <= cB; c++) {
      for (let r = rA; r <= rB; r++) {
        const s = grid.days[c].slots[r];
        if (s == null || isPast(s)) continue;
        if (d.add) next.add(s); else next.delete(s);
      }
    }
    d.cur = next;
    setLive(next);
  };
  const endDrag = () => {
    const d = drag.current;
    drag.current = null;
    latest.current.onDragActive?.(false);
    if (d) latest.current.onChange?.(d.cur);
    setLive(null);
  };
  const tapAt = (x: number, y: number) => {
    const { s } = slotAt(x, y);
    if (s == null) return;
    if (p.kind === 'heat') { latest.current.onSelect?.(s); return; }
    if (isPast(s) || latest.current.locked) return;
    const next = new Set(latest.current.mine);
    if (next.has(s)) next.delete(s); else next.add(s);
    latest.current.onChange?.(next);
  };

  const editable = p.kind === 'edit' && !p.locked;

  // ---- phones: gesture handler (tap = one cell, hold + drag = a block, swipe = scroll)
  const tap = useTapGesture({ runOnJS: true, maxDeltaX: 10, maxDeltaY: 10, onActivate: (e) => tapAt(e.x, e.y) });
  const pan = usePanGesture({
    runOnJS: true,
    enabled: editable,
    activateAfterLongPress: 180,
    onActivate: (e) => startDrag(e.x, e.y),
    onUpdate: (e) => { const { r, c } = cellAt(e.x, e.y); paintTo(r, c); },
    onFinalize: () => { if (drag.current) endDrag(); else latest.current.onDragActive?.(false); },
  });
  const gesture = useCompetingGestures(pan, tap);

  // ---- web: the responder system (mouse drag and touch drag), plus hover on the heatmap
  const down = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const responder = {
    onStartShouldSetResponder: () => p.kind === 'heat' || editable,
    onMoveShouldSetResponder: () => editable,
    onResponderTerminationRequest: () => p.kind === 'heat', // the heatmap lets the page scroll
    onResponderGrant: (e: GestureResponderEvent) => {
      const { locationX: x, locationY: y, pageX, pageY } = e.nativeEvent;
      if (p.kind === 'heat') { down.current = { x, y, px: pageX, py: pageY }; return; }
      startDrag(x, y, pageX, pageY);
      return true;
    },
    onResponderMove: (e: GestureResponderEvent) => {
      const d = drag.current;
      if (!d) return;
      const { r, c } = cellAt(d.x0 + (e.nativeEvent.pageX - d.px), d.y0 + (e.nativeEvent.pageY - d.py));
      paintTo(r, c);
    },
    onResponderRelease: (e: GestureResponderEvent) => {
      const h = down.current;
      down.current = null;
      if (p.kind === 'heat' && h && Math.abs(e.nativeEvent.pageX - h.px) < 10 && Math.abs(e.nativeEvent.pageY - h.py) < 10) tapAt(h.x, h.y);
      if (drag.current) endDrag();
    },
    onResponderTerminate: () => { down.current = null; if (drag.current) endDrag(); },
  };
  const hover = web && p.kind === 'heat'
    ? { onPointerMove: (e: any) => {
      const ne = e.nativeEvent;
      if (ne.pointerType && ne.pointerType !== 'mouse') return;
      const { s } = slotAt(ne.offsetX, ne.offsetY);
      if (s != null && s !== latest.current.selected) latest.current.onSelect?.(s);
    } }
    : {};

  const cols = useMemo(() => grid.days.map((d, c) => ({ d, c, parts: dayParts(d.date) })), [grid]);
  const endMin = grid.minutes[nRows - 1] + slotMin;
  const a11y = p.kind === 'edit'
    ? { accessible: true, accessibilityLabel: 'Your availability grid. Type your times in the box above, or use the day buttons to select whole days.' }
    : { accessible: true, accessibilityLabel: "Everyone's availability. The best times are listed below." };

  const overlayStyle = [{ position: 'absolute' as const, left: 0, top: 0, right: 0, bottom: 0 },
    web && ({ touchAction: editable ? 'none' : 'pan-x pan-y', cursor: editable ? 'pointer' : 'default', userSelect: 'none' } as any)];
  const overlay = web
    ? <View {...responder} {...hover} {...a11y} testID={p.testID ? `${p.testID}-cells` : undefined} style={overlayStyle} />
    : (
      <GestureDetector gesture={gesture}>
        <View {...a11y} collapsable={false} testID={p.testID ? `${p.testID}-cells` : undefined} style={overlayStyle} />
      </GestureDetector>
    );

  const cellsArea = (
    <View style={{ flexDirection: 'row', gap: GAP }}>
      {cols.map(({ d }) => (
        <View key={d.date} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          {d.slots.map((s, r) => {
            let bg = t.cell;
            let outlined: string | null = null;
            let dashed: string | null = null;
            if (s == null || isPast(s)) bg = t.cellPast;
            else if (p.kind === 'edit') {
              const on = mine.has(s);
              if (on && !live && p.ghostOff?.has(s)) { bg = mix(t.cell, t.goodCell, 0.4); dashed = t.danger; }
              else if (on) bg = t.goodCell;
              else if (!live && p.ghostOn?.has(s)) { bg = mix(t.cell, t.goodCell, 0.28); dashed = t.good; }
            } else {
              const n = p.counts?.get(s) || 0;
              const total = p.total || 0;
              if (total && n === total && n > 0 && p.allHighlight) bg = t.goodCell;
              else if (total && n) bg = mix(t.cell, t.accent, 0.15 + 0.65 * (n / total));
              if (p.selected === s) outlined = t.text;
            }
            return (
              <Cell key={r} bg={bg} hour={grid.minutes[r] % 60 === 0} first={r === 0} last={r === nRows - 1}
                outlined={outlined} dashed={dashed} w={colW} />
            );
          })}
        </View>
      ))}
      {overlay}
    </View>
  );

  const label = (m: number) => (
    <T w="semibold" size={11} muted maxFontSizeMultiplier={1.2} style={{ textAlign: 'right', paddingRight: 6, marginTop: -8, lineHeight: 14 }} numberOfLines={1}>{minuteLabel(m)}</T>
  );

  return (
    <View onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)} style={{ opacity: p.locked ? 0.55 : 1 }} testID={p.testID}>
      <View style={{ flexDirection: 'row' }}>
        {/* Time labels stay put while the days scroll sideways. */}
        <View style={{ width: LABEL_W, paddingTop: HEAD_H }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          {grid.minutes.map((m) => <View key={m} style={{ height: CELL_H }}>{m % 60 === 0 ? label(m) : null}</View>)}
          {endMin % 60 === 0 ? label(endMin) : null}
        </View>
        <HScroll
          ref={hscroll}
          horizontal
          showsHorizontalScrollIndicator
          scrollEnabled={!live}
          scrollEventThrottle={64}
          onScroll={(e: NativeSyntheticEvent<NativeScrollEvent>) => {
            const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
            scrollX.current = contentOffset.x;
            setAtEnd(contentOffset.x + layoutMeasurement.width >= contentSize.width - 4);
          }}
          onContentSizeChange={(w: number) => { contentW.current = w; setAtEnd(w <= width - LABEL_W + 4); }}
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingBottom: 14 }}
        >
          <View>
            <View style={{ flexDirection: 'row', gap: GAP, height: HEAD_H }}>
              {cols.map(({ d, c, parts }) => {
                const head = (
                  <View style={{ width: colW, alignItems: 'center' }}>
                    <T w="semibold" size={11} muted maxFontSizeMultiplier={1.2} style={{ textTransform: 'uppercase', letterSpacing: 0.5, lineHeight: 14 }}>{parts.dow}</T>
                    <T w="extrabold" size={17} maxFontSizeMultiplier={1.2} style={{ lineHeight: 21 }}>{parts.num}</T>
                    <T w="semibold" size={11} muted maxFontSizeMultiplier={1.2} style={{ lineHeight: 13 }}>{parts.mon}</T>
                  </View>
                );
                return p.kind === 'edit' && !p.locked ? (
                  <Pressable key={d.date} onPress={() => p.onDayToggle?.(c)} accessibilityRole="button"
                    accessibilityLabel={`Select or clear all of ${parts.dow} ${parts.mon} ${parts.num}`}
                    style={({ hovered }: any) => [{ borderRadius: 8, backgroundColor: hovered ? t.accentSoft : 'transparent', height: HEAD_H - 6 }, web && ({ cursor: 'pointer' } as any)]}>
                    {head}
                  </Pressable>
                ) : <View key={d.date}>{head}</View>;
              })}
            </View>
            {cellsArea}
          </View>
        </HScroll>
      </View>
      {!atEnd && width > 0 ? <T muted size={12} w="semibold" style={{ textAlign: 'right', marginTop: 2 }}>Scroll sideways for more days →</T> : null}
      {p.kind === 'edit' && !web && !p.locked ? <T muted size={12} style={{ marginTop: 4 }}>Tap a time, or press and hold, then drag to mark a block.</T> : null}
    </View>
  );
}

export const TimeGrid = memo(TimeGridInner);
