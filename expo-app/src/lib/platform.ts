// Things that work differently on the web and on phones: copy, share, confirm, open links.
import * as Clipboard from 'expo-clipboard';
import * as WebBrowser from 'expo-web-browser';
import { Alert, Linking, Platform, Share } from 'react-native';

export const isWeb = Platform.OS === 'web';

export async function copyText(text: string): Promise<boolean> {
  try {
    await Clipboard.setStringAsync(text);
    return true;
  } catch {}
  if (isWeb && typeof document !== 'undefined') {
    // Older/embedded browsers that block the Clipboard API still allow execCommand('copy').
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {}
    ta.remove();
    return ok;
  }
  return false;
}

const touchWeb = () => isWeb && typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;

/** Open the share sheet (phones), otherwise copy. Returns 'shared' | 'copied' | 'cancelled' | 'failed'. */
export async function shareOrCopy(opts: { title: string; text: string; url: string; copy?: string }) {
  if (!isWeb) {
    try {
      // iOS shows `url` as a rich link; Android only reads `message`.
      const r = await Share.share(
        Platform.OS === 'ios' ? { message: opts.text, url: opts.url, title: opts.title } : { message: `${opts.text} ${opts.url}`, title: opts.title },
      );
      return r.action === Share.dismissedAction ? 'cancelled' : 'shared';
    } catch {
      return (await copyText(opts.copy ?? `${opts.text} ${opts.url}`)) ? 'copied' : 'failed';
    }
  }
  const nav: any = typeof navigator !== 'undefined' ? navigator : null;
  if (nav?.share && touchWeb()) {
    try {
      await nav.share({ title: opts.title, text: opts.text, url: opts.url });
      return 'shared';
    } catch (e: any) {
      if (e?.name === 'AbortError') return 'cancelled';
    }
  }
  return (await copyText(opts.copy ?? `${opts.text} ${opts.url}`)) ? 'copied' : 'failed';
}

/** Yes/no question. Alert on phones, the browser's confirm() on the web. */
export function confirmAsync(title: string, message: string, ok = 'OK', destructive = false): Promise<boolean> {
  if (isWeb) return Promise.resolve(typeof window !== 'undefined' ? window.confirm(`${title}\n\n${message}`) : true);
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: ok, style: destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) }),
  );
}

/** External links (calendar pages, .ics files): new tab on the web, in-app browser or the OS on phones. */
export async function openUrl(url: string, opts: { inApp?: boolean } = {}) {
  if (isWeb) {
    window.open(url, '_blank', 'noopener');
    return;
  }
  if (opts.inApp) {
    await WebBrowser.openBrowserAsync(url).catch(() => Linking.openURL(url));
    return;
  }
  await Linking.openURL(url).catch(() => WebBrowser.openBrowserAsync(url));
}
