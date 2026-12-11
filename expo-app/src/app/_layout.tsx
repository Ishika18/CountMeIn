import { useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import { Stack, type ErrorBoundaryProps } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import * as SystemUI from 'expo-system-ui';
import { useFonts } from 'expo-font';
import { PlusJakartaSans_400Regular } from '@expo-google-fonts/plus-jakarta-sans/400Regular';
import { PlusJakartaSans_500Medium } from '@expo-google-fonts/plus-jakarta-sans/500Medium';
import { PlusJakartaSans_600SemiBold } from '@expo-google-fonts/plus-jakarta-sans/600SemiBold';
import { PlusJakartaSans_700Bold } from '@expo-google-fonts/plus-jakarta-sans/700Bold';
import { PlusJakartaSans_800ExtraBold } from '@expo-google-fonts/plus-jakarta-sans/800ExtraBold';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Button, Card, H2, T, ToastHost } from '@/components/ui';
import { loadStore } from '@/lib/storage';
import { useTheme } from '@/theme';

SplashScreen.preventAutoHideAsync().catch(() => {});

// Opening an event link straight from a chat still leaves the home screen underneath,
// so Android's back button goes there instead of closing the app.
export const unstable_settings = { initialRouteName: 'index' };

/** Something crashed while drawing a screen: say so and offer a way out, instead of a blank app. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: t.bg, justifyContent: 'center', padding: 20 }}>
      <Card style={{ alignItems: 'center', paddingVertical: 32 }}>
        <T size={40}>😵</T>
        <H2 style={{ textAlign: 'center', marginTop: 8 }}>Something went wrong on this screen.</H2>
        <T muted size={13} style={{ textAlign: 'center', marginTop: 6 }}>{error.message}</T>
        <Button variant="primary" title="Try again" style={{ marginTop: 18 }} onPress={retry} />
      </Card>
    </View>
  );
}

export default function RootLayout() {
  const t = useTheme();
  const [fontsLoaded, fontError] = useFonts({
    PlusJakartaSans_400Regular, PlusJakartaSans_500Medium, PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold, PlusJakartaSans_800ExtraBold,
  });
  const [storeReady, setStoreReady] = useState(false);
  useEffect(() => { loadStore().finally(() => setStoreReady(true)); }, []);
  const ready = (fontsLoaded || !!fontError) && storeReady;
  useEffect(() => { if (ready) SplashScreen.hideAsync().catch(() => {}); }, [ready]);

  useEffect(() => {
    // Root background (behind screens, transitions and the keyboard) follows light/dark mode.
    SystemUI.setBackgroundColorAsync(t.bg).catch(() => {});
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.body.style.backgroundColor = t.bg;
      document.documentElement.style.colorScheme = t.bg === '#121117' ? 'dark' : 'light';
    }
  }, [t.bg]);

  if (!ready) return <View style={{ flex: 1, backgroundColor: t.bg }} />;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <View style={{ flex: 1, backgroundColor: t.bg }}>
          <StatusBar style="auto" />
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }} />
          <ToastHost />
        </View>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
