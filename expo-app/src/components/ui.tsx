// Building blocks shared by both screens.
import type { HostInstance, ScrollViewInstance, TextInputInstance } from 'react-native';
import React, { forwardRef, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo, ActivityIndicator, Animated, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  useWindowDimensions, type PressableProps, type StyleProp, type TextInputProps, type TextProps, type TextStyle, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { avatarColor, font, mix, useTheme } from '@/theme';
import { initials } from '@/lib/format';

const web = Platform.OS === 'web';

/** Phones: the page uses the full width (sections instead of floating cards) and controls fill their rows. */
export const NARROW = 560;
export const useNarrow = () => useWindowDimensions().width < NARROW;

/** Toggle buttons: the pressed state for screen readers on phones (selected) and on the web (aria-pressed). */
export const pressedProps = (on: boolean): any => (web ? { 'aria-pressed': on } : { accessibilityState: { selected: on } });
export const pressed = pressedProps;

// ------------------------------------------------------------------ text

type Weight = keyof typeof font;
export function T({ w = 'regular', size, color, muted, style, ...rest }: TextProps & { w?: Weight; size?: number; color?: string; muted?: boolean }) {
  const t = useTheme();
  return (
    <Text
      {...rest}
      style={[{ fontFamily: font[w], color: color ?? (muted ? t.muted : t.text), fontSize: size ?? 15, lineHeight: (size ?? 15) * 1.45 }, style]}
    />
  );
}

export const H1 = (p: TextProps) => <T w="bold" size={26} accessibilityRole="header" {...p} style={[{ letterSpacing: -0.5, lineHeight: 32 }, p.style]} />;
export const H2 = (p: TextProps) => <T w="bold" size={18} accessibilityRole="header" {...p} style={[{ letterSpacing: -0.2, lineHeight: 24 }, p.style]} />;
export const Hint = (p: TextProps & { size?: number }) => <T muted size={p.size ?? 13} {...p} />;
export const Kicker = ({ color, ...p }: TextProps & { color?: string }) => {
  const t = useTheme();
  return <T w="semibold" size={13} color={color ?? t.muted} {...p} style={[{ marginBottom: 4 }, p.style]} />;
};

// ------------------------------------------------------------------ layout

export function Card({ style, children, bleed = true, ...rest }: { style?: StyleProp<ViewStyle>; children?: React.ReactNode; bleed?: boolean } & React.ComponentProps<typeof View>) {
  const t = useTheme();
  // On phones a card runs edge to edge (cancelling the page's side padding): more room for the content, and no box inside a box.
  const flush = useNarrow() && bleed;
  return (
    <View
      {...rest}
      style={[{
        backgroundColor: t.card, borderColor: t.line, borderWidth: 1, borderRadius: 16, padding: 20, marginBottom: 16,
      }, flush && { marginHorizontal: -16, borderRadius: 0, borderLeftWidth: 0, borderRightWidth: 0, paddingHorizontal: 16, paddingVertical: 18, marginBottom: 12 }, style]}
    >
      {children}
    </View>
  );
}

export function Row({ style, children, gap = 8, wrap }: { style?: StyleProp<ViewStyle>; children?: React.ReactNode; gap?: number; wrap?: boolean }) {
  return <View style={[{ flexDirection: 'row', alignItems: 'center', gap, flexWrap: wrap ? 'wrap' : 'nowrap' }, style]}>{children}</View>;
}

export function Num({ n, done }: { n: number | string; done?: boolean }) {
  const t = useTheme();
  return (
    <View accessibilityLabel={done ? `Step ${n}, done` : undefined}
      style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: done ? t.good : t.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
      <T w="extrabold" size={12} color={done ? t.goodText : t.accent} style={{ lineHeight: 16 }}>{n}</T>
    </View>
  );
}

// ------------------------------------------------------------------ buttons

type Variant = 'default' | 'primary' | 'good' | 'link' | 'danger';
export interface BtnProps extends Omit<PressableProps, 'style' | 'children'> {
  title: string;
  variant?: Variant;
  small?: boolean;
  block?: boolean;
  icon?: string;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  color?: string;
  /** On the web, render a real link (middle-click, copy link, open in new tab all work). */
  href?: string;
  /** With href: download the file instead of opening it in a new tab. */
  download?: boolean;
}

export const Button = forwardRef<HostInstance, BtnProps>(function Button(
  { title, variant = 'default', small, block, icon, loading, style, textStyle, disabled, color, href, download, ...rest }, ref,
) {
  const t = useTheme();
  const v = {
    default: { bg: t.card, border: t.lineStrong, fg: t.text },
    primary: { bg: t.accent, border: t.accent, fg: t.accentText },
    good: { bg: t.good, border: t.good, fg: t.goodText },
    link: { bg: 'transparent', border: 'transparent', fg: color ?? t.muted },
    danger: { bg: t.card, border: t.danger, fg: t.danger },
  }[variant];
  const off = disabled || loading;
  return (
    <Pressable
      ref={ref}
      accessibilityRole={web && href ? 'link' : 'button'}
      accessibilityState={{ disabled: !!off }}
      aria-disabled={!!off}
      disabled={off}
      {...(web && href ? { href, hrefAttrs: download ? { download: true } : { target: '_blank', rel: 'noopener noreferrer' } } : null)}
      {...rest}
      {...(web && href ? { onPress: undefined } : null)}
      style={({ pressed, hovered }: any) => [
        {
          flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
          backgroundColor: v.bg, borderColor: hovered && variant === 'default' && !off ? t.muted : v.border,
          borderWidth: variant === 'link' ? 0 : 1,
          paddingVertical: block ? 13 : small ? 7 : 10, paddingHorizontal: variant === 'link' ? 6 : small ? 12 : 18,
          borderRadius: small ? 10 : 12, minHeight: small && web ? 36 : 44,
          opacity: off ? 0.5 : pressed ? 0.85 : 1,
          transform: [{ translateY: pressed && !off ? 1 : 0 }],
        },
        block && { alignSelf: 'stretch' },
        web && ({ cursor: off ? 'default' : 'pointer', userSelect: 'none' } as any),
        style,
      ]}
    >
      {loading ? <ActivityIndicator size="small" color={v.fg} /> : null}
      {icon ? <T size={small ? 13 : 15} color={v.fg}>{icon}</T> : null}
      <T w={variant === 'link' ? 'semibold' : 'bold'} size={block ? 16 : small ? 13 : 14} color={v.fg} numberOfLines={1} style={[{ lineHeight: 20 }, textStyle]}>
        {title}
      </T>
    </Pressable>
  );
});

/** grow: on phones the chip stretches to fill its row; with a number, that many chips per row. */
export function Chip({ label, pressed, onPress, testID, grow }: { label: string; pressed?: boolean; onPress: () => void; testID?: string; grow?: boolean | number }) {
  const t = useTheme();
  const narrow = useNarrow();
  const fill = narrow && grow ? { flexGrow: 1, flexBasis: typeof grow === 'number' ? `${Math.floor(100 / grow) - 4}%` as const : undefined } : null;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      {...pressedProps(!!pressed)}
      style={({ hovered }: any) => [{
        paddingVertical: 6, paddingHorizontal: narrow && grow ? 10 : 13, borderRadius: 999, borderWidth: 1, minHeight: web ? 34 : 40, justifyContent: 'center', alignItems: 'center',
        borderColor: pressed || hovered ? t.accent : t.lineStrong, backgroundColor: pressed ? t.accent : t.card,
      }, fill, web && ({ cursor: 'pointer', userSelect: 'none' } as any)]}
    >
      <T w="medium" size={14} color={pressed ? t.accentText : t.text} numberOfLines={1} style={{ lineHeight: 18 }}>{label}</T>
    </Pressable>
  );
}

/** A quiet line of facts: "By Alex · 2 h · Vancouver time". */
export function Meta({ items }: { items: string[] }) {
  return <T muted size={14}>{items.filter(Boolean).join('  ·  ')}</T>;
}

// ------------------------------------------------------------------ inputs

export interface FieldProps extends TextInputProps {
  label?: string;
  optional?: boolean;
  error?: string;
  hint?: string;
  big?: boolean;
  containerStyle?: StyleProp<ViewStyle>;
}

export const Field = forwardRef<TextInputInstance, FieldProps>(function Field({ label, optional, error, hint, big, containerStyle, style, ...rest }, ref) {
  const t = useTheme();
  const [focus, setFocus] = useState(false);
  return (
    <View style={containerStyle}>
      {label ? (
        <T w="semibold" size={13} style={{ marginBottom: 7 }}>
          {label}{optional ? <T size={13} muted> (optional)</T> : null}
        </T>
      ) : null}
      <TextInput
        ref={ref}
        placeholderTextColor={t.placeholder}
        accessibilityLabel={rest.accessibilityLabel ?? label ?? rest.placeholder}
        {...rest}
        onFocus={(e) => { setFocus(true); rest.onFocus?.(e); }}
        onBlur={(e) => { setFocus(false); rest.onBlur?.(e); }}
        style={[{
          fontFamily: big ? font.semibold : font.regular, fontSize: big ? 16 : 15, color: t.text,
          backgroundColor: t.card, borderWidth: 1, borderRadius: 10,
          borderColor: error ? t.danger : focus ? t.accent : t.lineStrong,
          paddingHorizontal: big ? 14 : 12, paddingVertical: big ? 12 : 10, minHeight: 44,
        },
        rest.multiline && { minHeight: 72, textAlignVertical: 'top' },
        web && ({ outlineStyle: 'none', boxShadow: focus ? `0 0 0 3px ${mix(t.accent, t.card, 0.82)}` : 'none' } as any),
        style]}
      />
      {hint ? <Hint style={{ marginTop: 6 }}>{hint}</Hint> : null}
      {error ? <T w="semibold" size={13} color={t.danger} style={{ marginTop: 6 }} accessibilityLiveRegion="polite">{error}</T> : null}
    </View>
  );
});

/** A dropdown that works the same everywhere: tap → a sheet with the options. */
export function Select<V extends string | number>({ value, options, onChange, label, placeholder, active, testID, compact, grow }: {
  value: V | null; options: { value: V; label: string }[]; onChange: (v: V) => void; label: string;
  placeholder?: string; active?: boolean; testID?: string; compact?: boolean; grow?: boolean;
}) {
  const t = useTheme();
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  return (
    <>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${current?.label ?? placeholder ?? ''}`}
        onPress={() => setOpen(true)}
        style={[{
          flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          borderWidth: 1, borderColor: active ? t.accent : t.lineStrong, borderRadius: compact ? 999 : 10,
          paddingHorizontal: compact ? (narrow && grow ? 10 : 13) : 12, paddingVertical: compact ? 6 : 10, minHeight: compact ? (web ? 34 : 40) : 44, backgroundColor: t.card,
        }, compact && narrow && grow && { flexGrow: 1, justifyContent: 'center' }, web && ({ cursor: 'pointer' } as any)]}
      >
        <T w={compact ? 'medium' : 'regular'} size={compact ? 14 : 15} color={active ? t.accent : current || compact ? t.text : t.placeholder} numberOfLines={1}>
          {current?.label ?? placeholder ?? 'Choose…'}
        </T>
        <T muted size={11}>▼</T>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 24 }} onPress={() => setOpen(false)} accessibilityLabel="Close">
          <Pressable style={{ backgroundColor: t.card, borderRadius: 16, maxHeight: '75%', width: '100%', maxWidth: 380, alignSelf: 'center', overflow: 'hidden' }} onPress={() => {}}>
            <View style={{ padding: 16, borderBottomWidth: 1, borderBottomColor: t.line }}>
              <T w="bold" size={16}>{label}</T>
            </View>
            <ScrollView
              ref={scrollRef}
              onLayout={() => scrollRef.current?.scrollTo({ y: Math.max(0, idx * 48 - 96), animated: false })}
            >
              {options.map((o) => {
                const sel = o.value === value;
                return (
                  <Pressable
                    key={String(o.value)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: sel }}
                    aria-selected={sel}
                    onPress={() => { onChange(o.value); setOpen(false); }}
                    style={({ hovered }: any) => [{ height: 48, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: sel ? t.accentSoft : hovered ? t.cell : 'transparent' }]}
                  >
                    <T w={sel ? 'bold' : 'regular'} color={sel ? t.accent : t.text}>{o.label}</T>
                    {sel ? <T color={t.accent}>✓</T> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

/** A section that opens and closes ("Add a note", "Organizer settings"). */
export function Disclosure({ title, icon, aside, open, onToggle, children, testID, muted }: {
  title: string; icon?: string; aside?: string; open: boolean; onToggle: () => void; children: React.ReactNode; testID?: string; muted?: boolean;
}) {
  const t = useTheme();
  return (
    <View>
      <Pressable testID={testID} onPress={onToggle} accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open}
        style={[{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 }, web && ({ cursor: 'pointer' } as any)]}>
        <T size={10} color={muted ? t.muted : t.accent} style={{ transform: [{ rotate: open ? '90deg' : '0deg' }] }}>▶</T>
        {icon ? <T>{icon}</T> : null}
        <T w="semibold" size={14} color={muted ? t.muted : t.accent} style={{ flexShrink: 0 }}>{title}</T>
        {aside ? <Hint style={{ flexShrink: 1, flex: 1 }} numberOfLines={1}>{aside}</Hint> : null}
      </Pressable>
      {open ? children : null}
    </View>
  );
}

// ------------------------------------------------------------------ avatars

export function Avatar({ name, size = 24, ring }: { name: string; size?: number; ring?: boolean }) {
  const t = useTheme();
  return (
    <View
      accessibilityLabel={name}
      style={{
        width: size, height: size, borderRadius: size / 2, backgroundColor: avatarColor(name, t),
        alignItems: 'center', justifyContent: 'center', borderWidth: ring ? 2 : 0, borderColor: t.card,
      }}
    >
      <T w="extrabold" size={size * 0.4} color={t.avText} style={{ lineHeight: size * 0.5 }}>{initials(name)}</T>
    </View>
  );
}

export function AvatarStack({ names, max = 5, size = 26 }: { names: string[]; max?: number; size?: number }) {
  const t = useTheme();
  const shown = names.slice(0, max);
  const label = names.length > max ? `${shown.join(', ')} and ${names.length - max} more` : shown.join(', ');
  return (
    <View accessible accessibilityLabel={label} style={{ flexDirection: 'row', marginRight: 8 }}>
      {shown.map((n, i) => (
        <View key={n} style={{ marginLeft: i ? -size * 0.27 : 0 }}><Avatar name={n} size={size} ring /></View>
      ))}
      {names.length > max ? (
        <View style={{ marginLeft: -size * 0.27, width: size, height: size, borderRadius: size / 2, backgroundColor: t.cell, borderWidth: 2, borderColor: t.card, alignItems: 'center', justifyContent: 'center' }}>
          <T w="extrabold" size={size * 0.36} muted>+{names.length - max}</T>
        </View>
      ) : null}
    </View>
  );
}

// ------------------------------------------------------------------ toast

type ToastFn = (msg: string) => void;
let showToast: ToastFn = () => {};
export const toast: ToastFn = (msg) => showToast(msg);

export function ToastHost() {
  const t = useTheme();
  const [msg, setMsg] = useState('');
  const anim = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const insets = useSafeAreaInsets();
  useEffect(() => {
    showToast = (m) => {
      setMsg(m);
      if (!web) AccessibilityInfo.announceForAccessibility(m);
      Animated.timing(anim, { toValue: 1, duration: 180, useNativeDriver: !web }).start();
      if (timer.current) clearTimeout(timer.current);
      // Long messages stay long enough to read.
      timer.current = setTimeout(() => Animated.timing(anim, { toValue: 0, duration: 220, useNativeDriver: !web }).start(), Math.max(2600, m.length * 55));
    };
    return () => { showToast = () => {}; };
  }, [anim]);
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.toast, { top: 16 + insets.top, opacity: anim, transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [-12, 0] }) }] }]}
    >
      <View accessibilityLiveRegion="polite" accessibilityRole={'alert' as any} style={{ backgroundColor: t.toastBg, borderRadius: 12, paddingVertical: 11, paddingHorizontal: 16, maxWidth: 460 }}>
        <T w="semibold" size={14} color={t.toastText} testID="toast">{msg}</T>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  toast: { position: 'absolute', left: 16, right: 16, alignItems: 'center', zIndex: 1000 },
});
