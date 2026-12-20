-- Anonymous kit events. Historical aggregate tables remain intact.
CREATE TABLE IF NOT EXISTS shipsite_events (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL,
  props TEXT NOT NULL, occurred_at TEXT NOT NULL, sid TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS shipsite_events_time ON shipsite_events(occurred_at);
