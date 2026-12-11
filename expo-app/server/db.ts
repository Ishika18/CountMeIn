// Storage: Postgres everywhere.
//  - DATABASE_URL set (Neon, Supabase, Render, Railway, any Postgres) → node-postgres pool.
//  - DATABASE_URL unset → PGlite, a real Postgres compiled to WebAssembly that runs inside this
//    process and keeps its files in PGLITE_DIR (default ./.data/pglite). Nothing to install.
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export type Row = Record<string, any>;
export interface Db {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
  kind: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id              TEXT PRIMARY KEY,
  admin_token     TEXT NOT NULL,
  title           TEXT NOT NULL,
  organizer       TEXT NOT NULL,
  organizer_email TEXT NOT NULL DEFAULT '',
  notes           TEXT NOT NULL DEFAULT '',
  duration_min    INTEGER NOT NULL,
  start_date      TEXT NOT NULL,          -- YYYY-MM-DD in the event's time zone
  end_date        TEXT NOT NULL,
  day_start       INTEGER NOT NULL,       -- hour, 0-23
  day_end         INTEGER NOT NULL,       -- hour, 1-24
  tz              TEXT NOT NULL,
  final_start     BIGINT,                 -- unix seconds, NULL until locked in
  respond_by      BIGINT,                 -- unix seconds; replies close then (NULL = no deadline)
  notified_start  BIGINT,                 -- the time everyone was last emailed about
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS responses (
  event_id   TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name_key   TEXT NOT NULL,               -- lower-cased name: one row per person
  name       TEXT NOT NULL,
  email      TEXT NOT NULL DEFAULT '',
  slots      JSONB NOT NULL,              -- list of unix-second slot starts
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (event_id, name_key)
);
ALTER TABLE events ADD COLUMN IF NOT EXISTS notify_count INTEGER NOT NULL DEFAULT 0;  -- emails sent rounds (spam cap)
`;

async function pgDb(url: string): Promise<Db> {
  const pg = (await import('pg')).default;
  pg.types.setTypeParser(20, (v: string) => Number(v)); // BIGINT → number (unix seconds fit easily)
  // TLS: an sslmode in the URL wins (Neon/Supabase URLs carry one). Otherwise a remote host gets
  // verified TLS; DB_SSL=no-verify for hosts with self-signed certs, DB_SSL=off for a private network.
  const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
  const mode = (process.env.DB_SSL || '').toLowerCase();
  const ssl = /[?&]sslmode=/.test(url) || local || mode === 'off' ? undefined
    : { rejectUnauthorized: mode !== 'no-verify' };
  const pool = new pg.Pool({
    connectionString: url,
    ssl,
    max: Number(process.env.DB_POOL_SIZE || 5),
    idleTimeoutMillis: 30_000,
  });
  // Serverless Postgres (Neon) closes idle connections when it scales to zero. Without a listener
  // that 'error' event would crash the process; the pool simply opens a new connection next time.
  pool.on('error', (e) => console.error('[db] idle connection closed:', e.message));
  return {
    kind: 'postgres',
    async query(sql, params = []) {
      const r = await pool.query(sql, params as any[]);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
    async exec(sql) { await pool.query(sql); },
    async close() { await pool.end(); },
  };
}

async function pgliteDb(dir: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir !== 'memory://') mkdirSync(dir, { recursive: true });
  const db = new PGlite(dir);
  await db.waitReady;
  // PGlite runs one query at a time; queue them so concurrent requests don't interleave.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };
  return {
    kind: `pglite (${dir})`,
    query: (sql, params = []) => serial(async () => {
      const r = await db.query<any>(sql, params as any[]);
      return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
    }),
    exec: (sql) => serial(async () => { await db.exec(sql); }),
    close: () => db.close(),
  };
}

export async function openDb(): Promise<Db> {
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url && process.env.RENDER && !process.env.ALLOW_PGLITE) {
    // Render's disk is wiped on every restart/spin-down: every event would silently disappear.
    console.error('DATABASE_URL is not set. On Render the local disk is wiped on every restart, so set ' +
      'DATABASE_URL to a hosted Postgres (e.g. Neon). Set ALLOW_PGLITE=1 to run anyway (data will be lost).');
    process.exit(1);
  }
  const db = url
    ? await pgDb(url)
    : await pgliteDb(process.env.PGLITE_DIR || path.resolve(process.cwd(), '.data/pglite'));
  if (url) {
    // Two instances starting together shouldn't race on CREATE TABLE.
    await db.exec(`SELECT pg_advisory_lock(727274); ${SCHEMA} SELECT pg_advisory_unlock(727274);`);
  } else {
    if (process.env.NODE_ENV === 'production') {
      console.warn(`[db] No DATABASE_URL: using the built-in database in ${process.env.PGLITE_DIR || '.data/pglite'}. ` +
        'Keep that folder on a persistent volume, or set DATABASE_URL.');
    }
    await db.exec(SCHEMA);
  }
  return db;
}
