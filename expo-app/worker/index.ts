// Count Me In on Cloudflare Workers: the same API (server/app.ts) and web app (dist/) as the Node
// server in server/index.ts, deployed with `wrangler deploy` (or automatically on every push to
// GitHub with Workers Builds; see README "Cloudflare").
//
// - Static files in dist/ are served by Cloudflare directly. The Worker only runs for "/",
//   "/e/<id>" and "/api/*" (wrangler.jsonc → assets.run_worker_first), and for 404s.
// - Database: DATABASE_URL (a secret) or a Hyperdrive binding named HYPERDRIVE, which pools
//   connections near the database and makes every query much faster.
// - Email: Cloudflare Email Service through the EMAIL binding once EMAIL_FROM is set, or
//   RESEND_API_KEY (see server/email.ts). SMTP isn't available on Workers.
import pg from 'pg';
import { baseUrl, handleApi, personalizeIndex } from '../server/app';
import { SCHEMA, type Db } from '../server/schema';
import { emailsInFlight, useCloudflareEmail, type CloudflareEmail } from '../server/email';

interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  EMAIL?: CloudflareEmail;
  DATABASE_URL?: string;
  HYPERDRIVE?: { connectionString: string };
  PUBLIC_URL?: string;
  RATE_LIMIT_POSTS_PER_MIN?: string;
  RATE_LIMIT_EVENTS_PER_HOUR?: string;
}
interface Ctx { waitUntil(p: Promise<unknown>): void }

pg.types.setTypeParser(20, (v: string) => Number(v)); // BIGINT → number (unix seconds fit easily)

let schemaReady = false;

/** One connection per request (Workers can't share sockets between requests); opened only when a
 *  query actually runs, and closed after the response is sent. */
function requestDb(env: Env): Db {
  const url = env.HYPERDRIVE?.connectionString || (env.DATABASE_URL || '').trim();
  let client: Promise<pg.Client> | null = null;
  const open = async () => {
    if (!url) throw new Error('DATABASE_URL is not set. Add it as a secret: Worker → Settings → Variables and Secrets.');
    const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
    const c = new pg.Client({ connectionString: url, ssl: /[?&]sslmode=/.test(url) || local ? undefined : true });
    await c.connect();
    if (!schemaReady) {
      // Once per Worker instance; the lock keeps two fresh instances from racing on CREATE TABLE.
      await c.query(`SELECT pg_advisory_lock(727274); ${SCHEMA} SELECT pg_advisory_unlock(727274);`);
      schemaReady = true;
    }
    return c;
  };
  const conn = () => (client ??= open());
  return {
    kind: env.HYPERDRIVE ? 'postgres (hyperdrive)' : 'postgres',
    async query(sql, params = []) {
      const r = await (await conn()).query(sql, params as any[]);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
    async exec(sql) { await (await conn()).query(sql); },
    async close() {
      if (client) await client.then((c) => c.end()).catch(() => {});
      client = null;
    },
  };
}

// ---- abuse limits: per client IP, per Worker instance (Cloudflare runs many, so these are loose).
const hits = new Map<string, number[]>();
function limited(key: string, n: number, ms: number) {
  if (!n) return false; // 0 turns a limit off
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < ms);
  const over = list.length >= n;
  if (!over) list.push(now);
  hits.set(key, list);
  if (hits.size > 10_000) hits.clear();
  return over;
}

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000',
};
const HTML_HEADERS: Record<string, string> = {
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
};

function withHeaders(r: Response) {
  const out = new Response(r.body, r);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if ((out.headers.get('content-type') || '').startsWith('text/html')) {
    for (const [k, v] of Object.entries(HTML_HEADERS)) out.headers.set(k, v);
  }
  return out;
}

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

async function route(req: Request, env: Env, db: Db): Promise<Response> {
  const url = new URL(req.url);
  const pathname = decodeURIComponent(url.pathname);

  if (req.method === 'POST') {
    // Cloudflare sets CF-Connecting-IP to the visitor's real address; it can't be faked from outside.
    const ip = req.headers.get('cf-connecting-ip') || '?';
    const tooMany = limited(`post:${ip}`, Number(env.RATE_LIMIT_POSTS_PER_MIN ?? 60), 60_000) ||
      (pathname === '/api/events' && limited(`create:${ip}`, Number(env.RATE_LIMIT_EVENTS_PER_HOUR ?? 20), 3_600_000));
    if (tooMany) {
      return new Response(JSON.stringify({ error: 'Too many requests. Please wait a minute and try again.' }), {
        status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '60', 'Access-Control-Allow-Origin': '*' },
      });
    }
  }

  const api = await handleApi(db, req);
  if (api) return api;
  if (req.method !== 'GET' && req.method !== 'HEAD') return text('Not found', 404);

  const isPage = pathname === '/' || /^\/e\/[A-Za-z0-9_-]{4,32}\/?$/.test(pathname);
  const wantsHtml = /text\/html/.test(req.headers.get('accept') || '') && !pathname.startsWith('/api/');
  if (isPage || wantsHtml) {
    // "/" from the asset store is dist/index.html (asking for /index.html would redirect to "/").
    const index = await env.ASSETS.fetch(new Request(new URL('/', url)));
    if (!index.ok) return text('The web app has not been built yet. Run `npm run build:web` before deploying.', 503);
    const html = await personalizeIndex(db, await index.text(), isPage ? pathname : '/', baseUrl(req));
    return new Response(html, {
      status: isPage ? 200 : 404, // any other page: the app's own "this page doesn't exist" screen
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
    });
  }
  return text('Not found', 404);
}

export default {
  async fetch(req: Request, env: Env, ctx: Ctx): Promise<Response> {
    useCloudflareEmail(env.EMAIL);
    const db = requestDb(env);
    let res: Response;
    try {
      res = await route(req, env, db);
    } catch (err) {
      console.error(err);
      res = new Response(JSON.stringify({ error: 'Something went wrong on the server.' }), {
        status: 500, headers: { 'Content-Type': 'application/json' },
      });
    }
    // Emails queued by a lock-in keep going after the reply; then the database connection closes.
    const emails = emailsInFlight();
    ctx.waitUntil((async () => {
      if (emails) await emails;
      await db.close();
    })());
    return withHeaders(res);
  },
};
