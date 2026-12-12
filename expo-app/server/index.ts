// Count Me In server: the JSON API + the exported web app (dist/) from one Node process.
//   npm run server            → http://localhost:8787
// Settings (env): PORT, HOST, DATABASE_URL (else embedded PGlite in PGLITE_DIR), WEB_DIR,
// PUBLIC_URL, SMTP_* / OUTBOX_DIR for email alerts.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { openDb } from './db';
import { baseUrl, handleApi, personalizeIndex } from './app';
import { flushEmails } from './email';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const WEB_DIR = path.resolve(process.env.WEB_DIR || 'dist');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.ttf': 'font/ttf',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
  '.map': 'application/json', '.txt': 'text/plain; charset=utf-8',
};

// ---- abuse limits: per client IP, in memory (fine for one instance; use a shared store if you run many)
const LIMITS = {
  post: { n: Number(process.env.RATE_LIMIT_POSTS_PER_MIN ?? 60), ms: 60_000 },
  create: { n: Number(process.env.RATE_LIMIT_EVENTS_PER_HOUR ?? 20), ms: 3_600_000 },
};
const hits = new Map<string, number[]>();
function limited(key: string, { n, ms }: { n: number; ms: number }) {
  if (!n) return false; // 0 turns a limit off
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < ms);
  const over = list.length >= n;
  if (!over) list.push(now);
  hits.set(key, list);
  return over;
}
const sweep: any = setInterval(() => {
  const now = Date.now();
  for (const [k, list] of hits) if (!list.some((t) => now - t < LIMITS.create.ms)) hits.delete(k);
}, 600_000);
sweep.unref?.();

/** The client's address. Behind a proxy (Render, Fly, Railway…) the proxy appends the real
 *  address as the LAST entry of X-Forwarded-For; earlier entries are whatever the client sent. */
function clientIp(req: IncomingMessage) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return (process.env.TRUST_PROXY !== 'false' && fwd.length ? fwd[fwd.length - 1] : req.socket.remoteAddress) || '?';
}

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};
const HTML_HEADERS: Record<string, string> = {
  // The organizer page has buttons (lock in, remove a reply) that must not be clickable inside
  // someone else's frame.
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
};

function toRequest(req: IncomingMessage): Request {
  const host = req.headers.host || `localhost:${PORT}`;
  const url = `http://${host}${req.url || '/'}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else if (v != null) headers.set(k, v);
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  return new Request(url, {
    method: req.method,
    headers,
    body: hasBody ? (req as any) : undefined,
    // @ts-expect-error Node needs this to stream a request body
    duplex: hasBody ? 'half' : undefined,
  });
}

async function send(res: ServerResponse, r: Response) {
  const headers: Record<string, string> = { ...SECURITY_HEADERS };
  r.headers.forEach((v, k) => (headers[k] = v));
  if ((headers['content-type'] || '').startsWith('text/html')) Object.assign(headers, HTML_HEADERS);
  if (/^https:/.test(process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '')) {
    headers['Strict-Transport-Security'] = 'max-age=31536000';
  }
  const body = Buffer.from(await r.arrayBuffer());
  headers['content-length'] = String(body.length);
  res.writeHead(r.status, headers);
  res.end(body);
}

async function fileIfExists(p: string) {
  try {
    const s = await stat(p);
    return s.isFile() ? p : null;
  } catch {
    return null;
  }
}

async function main() {
  const db = await openDb();
  // Read on each request (it's tiny), so a rebuilt web app is picked up without a restart.
  const loadIndex = () => readFile(path.join(WEB_DIR, 'index.html'), 'utf8').catch(() => null);

  const server = createServer(async (req, res) => {
    try {
      let request: Request;
      let pathname: string;
      try {
        request = toRequest(req);
        pathname = decodeURIComponent(new URL(request.url).pathname);
      } catch {
        return await send(res, new Response('Bad request', { status: 400, headers: { 'Content-Type': 'text/plain' } }));
      }
      // Requests from this machine itself (tests, local use) aren't limited; proxied ones are.
      const loopback = !req.headers['x-forwarded-for'] && /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress || '');
      if (req.method === 'POST' && !loopback) {
        const ip = clientIp(req);
        const tooMany = limited(`post:${ip}`, LIMITS.post) ||
          (pathname === '/api/events' && limited(`create:${ip}`, LIMITS.create));
        if (tooMany) {
          return await send(res, new Response(JSON.stringify({ error: 'Too many requests. Please wait a minute and try again.' }), {
            status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '60', 'Access-Control-Allow-Origin': '*' },
          }));
        }
      }
      const api = await handleApi(db, request);
      if (api) return await send(res, api);
      if (req.method !== 'GET' && req.method !== 'HEAD') return await send(res, new Response('Not found', { status: 404 }));

      // Static files from the web build (never outside WEB_DIR).
      const file = path.resolve(WEB_DIR, '.' + pathname);
      if (file.startsWith(WEB_DIR + path.sep) && (await fileIfExists(file))) {
        const ext = path.extname(file);
        const immutable = pathname.startsWith('/_expo/') || pathname.startsWith('/assets/');
        return await send(res, new Response(await readFile(file), {
          headers: {
            'Content-Type': TYPES[ext] || 'application/octet-stream',
            'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
          },
        }));
      }
      // App routes → the single-page app.
      if (pathname === '/' || /^\/e\/[A-Za-z0-9_-]{4,32}\/?$/.test(pathname)) {
        const html = await loadIndex();
        if (!html) {
          return await send(res, new Response(
            'The web app has not been built yet. Run `npm run build:web` (or use `npm run dev` while developing).',
            { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
        }
        return await send(res, new Response(await personalizeIndex(db, html, pathname, baseUrl(request)), {
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
        }));
      }
      // Any other page a browser asks for: the app's own "this page doesn't exist" screen.
      if (/text\/html/.test(String(req.headers.accept || '')) && !pathname.startsWith('/api/')) {
        const html = await loadIndex();
        if (html) {
          return await send(res, new Response(await personalizeIndex(db, html, '/', baseUrl(request)), {
            status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
          }));
        }
      }
      return await send(res, new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } }));
    } catch (err) {
      console.error(err);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Something went wrong on the server.' }));
    }
  });

  // Slow or stalled uploads don't get to hold a connection open forever.
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;

  server.listen(PORT, HOST, () => {
    console.log(`Count Me In running → http://localhost:${PORT}  (database: ${db.kind})`);
    console.log(process.env.RESEND_API_KEY ? 'Email alerts: sending via the Resend API'
      : process.env.SMTP_HOST ? `Email alerts: sending via ${process.env.SMTP_HOST}`
      : 'Email alerts: RESEND_API_KEY / SMTP_HOST not set, so emails are saved to the outbox/ folder instead of sent');
  });
  const stop = async () => {
    server.close();
    await flushEmails(); // emails queued by a lock-in a moment ago still go out
    await db.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
