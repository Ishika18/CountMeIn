// Loads an event and keeps it fresh (every 15 s while the screen is visible), announcing
// new replies or a locked-in time that arrive while you're looking.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { api, type EventData } from './api';
import { toast } from '@/components/ui';

export function useEvent(id: string, adminToken: string | null) {
  const [ev, setEv] = useState<EventData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const evRef = useRef<EventData | null>(null);
  const snap = useRef('');
  // A different event (or organizer link): forget the old one (adjusting state while rendering).
  const [loadedFor, setLoadedFor] = useState(`${id}|${adminToken}`);
  if (loadedFor !== `${id}|${adminToken}`) {
    setLoadedFor(`${id}|${adminToken}`);
    setEv(null); setError(null);
  }

  const refresh = useCallback(async ({ force = false, quiet = false } = {}) => {
    const next = await api<EventData>(`/api/events/${id}`, { adminToken });
    const snapshot = JSON.stringify([next.responses, next.final, next.suggestions, next.is_admin, next.respond_by, next.closed_reason, next.title, next.notes]);
    const prev = evRef.current;
    if (prev && !quiet && snap.current) {
      const had = new Set(prev.responses.map((r) => r.name.toLocaleLowerCase()));
      const fresh = next.responses.filter((r) => !had.has(r.name.toLocaleLowerCase())).map((r) => r.name);
      if (next.final && !prev.final && !next.is_admin) toast('🎉 The time has been locked in!');
      else if (fresh.length) toast(`👋 ${fresh.join(', ')} just replied`);
    }
    if (!force && snapshot === snap.current) {
      evRef.current = { ...next };
      return evRef.current;
    }
    snap.current = snapshot;
    evRef.current = next;
    setEv(next);
    return next;
  }, [id, adminToken]);

  useEffect(() => {
    let alive = true;
    snap.current = ''; evRef.current = null;
    refresh({ force: true }).catch((e) => alive && setError(e.message));
    const timer = setInterval(() => {
      const hidden = Platform.OS === 'web' ? typeof document !== 'undefined' && document.hidden : AppState.currentState !== 'active';
      if (!hidden && evRef.current) refresh().catch(() => {});
    }, 15000);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active' && evRef.current) refresh().catch(() => {}); });
    return () => { alive = false; clearInterval(timer); sub.remove(); };
  }, [refresh]);

  return { ev, error, refresh, evRef };
}
