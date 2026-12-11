// Small key-value store: AsyncStorage on iOS/Android, localStorage on the web.
// Everything is loaded into memory once at startup (loadStore), so screens can read synchronously.
import AsyncStorage from '@react-native-async-storage/async-storage';

const cache = new Map<string, string>();
let loaded: Promise<void> | null = null;

export function loadStore(): Promise<void> {
  loaded ??= (async () => {
    try {
      const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith('gs:'));
      const pairs = await AsyncStorage.multiGet(keys);
      for (const [k, v] of pairs) if (v != null) cache.set(k, v);
    } catch {
      // private browsing / storage disabled: run without memory
    }
  })();
  return loaded;
}

export const store = {
  get(key: string): string | null {
    return cache.has(key) ? cache.get(key)! : null;
  },
  set(key: string, value: string) {
    cache.set(key, value);
    AsyncStorage.setItem(key, value).catch(() => {});
  },
  remove(key: string) {
    cache.delete(key);
    AsyncStorage.removeItem(key).catch(() => {});
  },
  keys(): string[] {
    return [...cache.keys()];
  },
};
