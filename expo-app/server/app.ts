// HTTP routes. Written against the web-standard Request/Response, so the same handler can run on
// Node (server/index.ts) or be moved to a serverless/edge runtime later.
import type { Db } from './db';
import {
  ApiError, buildIcs, createEvent, eventPayload, finalize, previewOf, removeResponse, saveAvailability,
  setDeadline, updateDetails,
} from './logic';

const ID = '([A-Za-z0-9_-]{4,32})';
const CORS = {
  // The admin token travels in a header (never a cookie), so allowing any origin is safe and lets
  // the iOS/Android apps and the Expo dev server call the API.
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Token',
  'Access-Control-Max-Age': '86400',
};

const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS },
  });

const MAX_BODY = 256 * 1024; // the biggest real request (a full grid of slots) is ~20 KB

async function readJson(req: Request): Promise<Record<string, unknown>> {
  if (Number(req.headers.get('content-length') || 0) > MAX_BODY) throw new ApiError(413, 'Request too large.');
  // Count bytes as they arrive: a chunked upload has no content-length to check up front.
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel().catch(() => {});
        throw new ApiError(413, 'Request too large.');
      }
      chunks.push(value);
    }
  }
  const text = Buffer.concat(chunks).toString('utf8');
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(400, 'Invalid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError(400, 'Expected a JSON object.');
  return data as Record<string, unknown>;
}

/** The site's public address, for links in emails and calendar files. PUBLIC_URL (or Render's
 *  RENDER_EXTERNAL_URL) wins; otherwise the Host header. X-Forwarded-Host is never trusted, so a
 *  request can't make emails link to someone else's site. */
export function baseUrl(req: Request) {
  const pub = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
  if (pub) return pub;
  const url = new URL(req.url);
  const proto = req.headers.get('x-forwarded-proto')?.split(',')[0].trim() === 'https' ? 'https' : url.protocol.replace(':', '');
  return `${proto}://${url.host}`;
}

/** Handles /api/*; returns null for anything else (the web app). */
export async function handleApi(db: Db, req: Request): Promise<Response | null> {
  const url = new URL(req.url);
  const p = url.pathname;
  if (!p.startsWith('/api/')) return null;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const admin = req.headers.get('x-admin-token');
  let m: RegExpMatchArray | null;
  try {
    if (req.method === 'GET') {
      if (p === '/api/health') {
        await db.query('SELECT 1');
        return json({ ok: true, db: db.kind.split(' ')[0] });
      }
      if ((m = p.match(new RegExp(`^/api/events/${ID}/?$`)))) return json(await eventPayload(db, m[1], admin));
      if ((m = p.match(new RegExp(`^/api/events/${ID}/invite\\.ics$`)))) {
        const { body, filename } = await buildIcs(db, m[1], url.searchParams.get('start'), baseUrl(req));
        return new Response(body, {
          headers: {
            'Content-Type': 'text/calendar; charset=utf-8',
            'Content-Disposition': `attachment; filename="${filename}.ics"`,
            'Cache-Control': 'no-store',
            ...CORS,
          },
        });
      }
    } else if (req.method === 'POST') {
      if (p === '/api/events') return json(await createEvent(db, await readJson(req)), 201);
      if ((m = p.match(new RegExp(`^/api/events/${ID}/(availability|finalize|deadline|remove|details)$`)))) {
        const [, id, action] = m;
        const body = await readJson(req);
        switch (action) {
          case 'availability': return json(await saveAvailability(db, id, body));
          case 'finalize': return json(await finalize(db, id, body, admin, baseUrl(req)));
          case 'deadline': return json(await setDeadline(db, id, body, admin));
          case 'remove': return json(await removeResponse(db, id, body, admin));
          case 'details': return json(await updateDetails(db, id, body, admin));
        }
      }
    }
    throw new ApiError(404, 'Not found');
  } catch (e) {
    if (e instanceof ApiError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server.' }, 500);
  }
}

const escAttr = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** The web app is a single page; for event links, put the event's name in the title and the
 *  link-preview tags, so a link pasted in a group chat shows "When are you free for …?". */
export async function personalizeIndex(db: Db, html: string, pathname: string, base: string) {
  const m = pathname.match(new RegExp(`^/e/${ID}/?$`));
  let title = 'Count Me In · Find a time for everyone';
  let desc = 'No accounts, no back-and-forth. Create an event, share the link, pick the best time.';
  if (m) {
    const ev = await previewOf(db, m[1]);
    if (ev) {
      title = ev.locked ? `${ev.title} · it's happening` : `When are you free for ${ev.title}?`;
      desc = ev.locked ? `${ev.organizer} locked in the time. Open the link to add it to your calendar.`
        : `${ev.organizer} is finding a time that works for everyone. Tap to add when you're free — no sign-up.`;
    }
  }
  const tags = `<meta property="og:title" content="${escAttr(title)}"><meta property="og:description" content="${escAttr(desc)}">` +
    `<meta property="og:type" content="website"><meta property="og:url" content="${escAttr(base + pathname)}">` +
    `<meta name="description" content="${escAttr(desc)}"><meta name="twitter:card" content="summary">`;
  // Replacement functions, not strings: a "$&" in an event title must stay literal text.
  return html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escAttr(title)}</title>`)
    .replace('</head>', () => `${tags}</head>`);
}
