-- First-party funnel record: visits and schedules created, for the conversion
-- check and the truthful last-7-days line on the pricing page.
-- Applied with: npx wrangler d1 migrations apply DB --env preview --remote  (and --env production).

-- One visit per session per UTC day (session key = the kit's sid when consent
-- allows linking, otherwise a hash of the visitor IP; no cookie is required).
CREATE TABLE IF NOT EXISTS shipsite_page_views (
  session_key TEXT NOT NULL,
  day TEXT NOT NULL,
  path TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_key, day)
);

-- The funnel's tool events that mark a real result (task_complete).
CREATE TABLE IF NOT EXISTS shipsite_funnel_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  session_key TEXT NOT NULL,
  path TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_funnel_name_time ON shipsite_funnel_events(name, created_at);
