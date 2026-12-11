// Adds a safety check on top of app.json (which holds the real config).
// The phone apps have the server's address built in at build time (EXPO_PUBLIC_API_URL, set in
// eas.json). Stop a cloud build that still has the placeholder, rather than shipping an app that
// talks to a server you don't own.
import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const api = process.env.EXPO_PUBLIC_API_URL || '';
  if (process.env.EAS_BUILD && (!/^https?:\/\//.test(api) || api.includes('YOUR-SERVICE'))) {
    throw new Error(
      `EXPO_PUBLIC_API_URL is "${api || 'not set'}". Put your server's address (e.g. https://count-me-in-abc1.onrender.com) ` +
      'in eas.json → build.base.env.EXPO_PUBLIC_API_URL before building the iOS/Android apps.',
    );
  }
  return config as ExpoConfig;
};
