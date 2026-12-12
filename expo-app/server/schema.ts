// Shared by the Node server (server/db.ts) and the Cloudflare Worker (worker/index.ts).
export type Row = Record<string, any>;
export interface Db {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
  kind: string;
}

export const SCHEMA = `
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
ALTER TABLE events ADD COLUMN IF NOT EXISTS min_stay_min INTEGER NOT NULL DEFAULT 0;  -- drop-in: free this long counts as coming (0 = whole time)
`;
