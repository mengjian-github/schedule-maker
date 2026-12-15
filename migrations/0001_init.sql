-- Schedule Maker — the site's own tables (backend contract, .shipsite/plan/backend-contract.md).
-- Applied with: npx wrangler d1 migrations apply DB --env preview --remote  (and --env production).

CREATE TABLE IF NOT EXISTS sync_schedules (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  title TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sync_account ON sync_schedules(account_id);

CREATE TABLE IF NOT EXISTS sync_versions (
  schedule_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  PRIMARY KEY (schedule_id, version)
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL,
  email TEXT,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders_plans (
  id TEXT PRIMARY KEY,
  stripe_customer_id TEXT,
  tier TEXT NOT NULL,
  billing_period TEXT,
  status TEXT NOT NULL,
  account_id TEXT NOT NULL,
  event_id TEXT UNIQUE,
  updated_at TEXT NOT NULL
);

-- Platform fixed table: the Studio inbox reads the owner's contact messages.
CREATE TABLE IF NOT EXISTS shipsite_contact_messages (
  id TEXT PRIMARY KEY,
  name TEXT,
  email TEXT NOT NULL,
  message TEXT NOT NULL,
  path TEXT,
  created_at TEXT NOT NULL
);
