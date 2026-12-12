// Talking to the Count Me In server.
import Constants from 'expo-constants';
import { Platform } from 'react-native';

export interface Grid { minutes: number[]; days: { date: string; slots: (number | null)[] }[] }
export interface Person { name: string; slots: number[] }
/** Someone free for only part of an option, with their longest free stretch in it. */
export interface PartStay { name: string; start: number; end: number }
/** Who can come to a time: `free` are counted as coming (whole time, or in a drop-in event at least
 *  the minimum stay), `busy` aren't, `part` lists everyone free for only part of it (counted or not). */
export interface Attendance { count: number; full: number; total: number; free: string[]; busy: string[]; part: PartStay[] }
export interface Suggestion extends Attendance { start: number; end: number }
export interface EventData {
  id: string;
  title: string;
  organizer: string;
  notes: string;
  duration_min: number;
  min_stay_min: number; // drop-in: free this long counts as coming (0 = everyone stays the whole time)
  tz: string;
  slot_min: number;
  grid: Grid;
  responses: Person[];
  suggestions: Suggestion[];
  final: (Attendance & { start: number; end: number }) | null;
  respond_by: number | null;
  closed_reason: string | null;
  now: number;
  is_admin: boolean;
  email_alerts: { count: number; sending: boolean; limit_reached?: boolean } | null;
}

const trim = (u: string) => u.replace(/\/+$/, '');

/** Where the API lives.
 *  - EXPO_PUBLIC_API_URL when set (always set it for App Store / Play Store builds).
 *  - Web: the same site that served the page.
 *  - iOS/Android while developing: the computer running `npm run dev` (port 8787). */
export const API_URL: string = (() => {
  const env = process.env.EXPO_PUBLIC_API_URL;
  if (env) return trim(env);
  const devPort = process.env.EXPO_PUBLIC_DEV_API_PORT || '8787';
  if (Platform.OS === 'web') {
    // Built site: same origin. `npm run dev`: the page comes from Expo (8081), the API from 8787.
    return __DEV__ && typeof location !== 'undefined' ? `${location.protocol}//${location.hostname}:${devPort}` : '';
  }
  const host = Constants.expoConfig?.hostUri?.split(':')[0];
  return `http://${host || 'localhost'}:${devPort}`;
})();

/** Base for links people share (the web app). */
export function webUrl(): string {
  if (Platform.OS === 'web' && typeof location !== 'undefined') return location.origin;
  return trim(process.env.EXPO_PUBLIC_WEB_URL || API_URL);
}

export const eventLink = (id: string) => `${webUrl()}/e/${id}`;
export const icsUrl = (id: string, start?: number) =>
  `${API_URL || webUrl()}/api/events/${id}/invite.ics${start ? `?start=${start}` : ''}`;

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; adminToken?: string | null } = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.adminToken) headers['X-Admin-Token'] = opts.adminToken;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError("Couldn't reach the server. Check your connection and try again — nothing was lost.", 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status);
  return data as T;
}
