import React, { forwardRef } from 'react';
import type { HostInstance, ScrollViewInstance, TextInputInstance } from 'react-native';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View, type ScrollViewProps } from 'react-native';
import { ScrollView as GHScrollView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import Svg, { Path, Rect } from 'react-native-svg';
import { useTheme } from '@/theme';
import { T } from './ui';

export function Logo({ size = 32 }: { size?: number }) {
  const t = useTheme();
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.31, backgroundColor: t.accent, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size * 0.6} height={size * 0.6} viewBox="0 0 24 24" fill="none" stroke={t.accentText} strokeWidth={2.2} strokeLinecap="round">
        <Rect x={3} y={4} width={18} height={17} rx={3} />
        <Path d="M3 9.5h18M8 2.5v3M16 2.5v3M8.5 15l2.2 2.2L15.5 13" />
      </Svg>
    </View>
  );
}

export function Brand() {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel="Count Me In home"
      {...(Platform.OS === 'web' ? { href: '/' } : null)}
      onPress={(e: any) => {
        // A real link on the web (new tab / copy link work); a plain click stays in the app.
        if (e?.metaKey || e?.ctrlKey || e?.shiftKey) return;
        e?.preventDefault?.();
        if (router.canDismiss()) router.dismissAll();
        else router.replace('/');
      }}
      style={[{ flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'flex-start', marginBottom: 22 }, Platform.OS === 'web' && ({ cursor: 'pointer' } as any)]}
    >
      <Logo />
      <T w="bold" size={15}>Count Me In</T>
    </Pressable>
  );
}

// Phones: the gesture-handler ScrollView, so the grid's press-and-drag can take over from scrolling.
const Scroller: any = Platform.OS === 'web' ? ScrollView : GHScrollView;

/** Scrolling page, centered and width-limited on big screens, clear of notches and home bars. */
export const Screen = forwardRef<ScrollViewInstance, ScrollViewProps & { maxWidth?: number; children: React.ReactNode; footer?: React.ReactNode }>(
  function Screen({ maxWidth = 600, children, footer, contentContainerStyle, ...rest }, ref) {
    const t = useTheme();
    const insets = useSafeAreaInsets();
    return (
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === 'android' ? 'padding' : undefined}>
        <Scroller
          ref={ref}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          automaticallyAdjustKeyboardInsets
          {...rest}
          contentContainerStyle={[{
            paddingTop: insets.top + 20, paddingBottom: insets.bottom + 120, paddingHorizontal: 16,
            width: '100%', maxWidth, alignSelf: 'center',
          }, contentContainerStyle]}
        >
          {children}
        </Scroller>
        {/* Phones: keep scrolling content from running under the clock and battery. */}
        {Platform.OS !== 'web' && insets.top > 0 ? (
          <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: insets.top, backgroundColor: t.bg }} />
        ) : null}
        {footer}
      </KeyboardAvoidingView>
    );
  },
);
