// Small helpers shared by the Node server (index.ts), the Cloudflare Worker and the API.

export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Headers added to every response; HTML pages must also not be clickable inside someone else's
 *  frame (the organizer page has buttons like "lock in"). */
export function securityHeaders(contentType: string | null, hsts: boolean): Record<string, string> {
  const out: Record<string, string> = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' };
  if (hsts) out['Strict-Transport-Security'] = 'max-age=31536000';
  if ((contentType || '').startsWith('text/html')) {
    out['X-Frame-Options'] = 'DENY';
    out['Content-Security-Policy'] = "frame-ancestors 'none'";
  }
  return out;
}

/** Per-client-IP request limiter, in memory. `n` of 0 turns a limit off. */
export function rateLimiter(maxKeys = 10_000) {
  const hits = new Map<string, number[]>();
  return (key: string, n: number, ms: number) => {
    if (!n) return false;
    const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => now - t < ms);
    const over = list.length >= n;
    if (!over) list.push(now);
    hits.set(key, list);
    if (hits.size > maxKeys) hits.clear();
    return over;
  };
}

/** Whether a POST from `ip` to `pathname` is over the limits (events/hour and posts/min, both overridable by env). */
export function tooManyPosts(limited: ReturnType<typeof rateLimiter>, ip: string, pathname: string, env: Record<string, string | undefined>) {
  return limited(`post:${ip}`, Number(env.RATE_LIMIT_POSTS_PER_MIN ?? 60), 60_000) ||
    (pathname === '/api/events' && limited(`create:${ip}`, Number(env.RATE_LIMIT_EVENTS_PER_HOUR ?? 20), 3_600_000));
}

export const TOO_MANY = () => new Response(JSON.stringify({ error: 'Too many requests. Please wait a minute and try again.' }), {
  status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '60', 'Access-Control-Allow-Origin': '*' },
});
