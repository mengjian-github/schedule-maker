-- The auth bridge (lib/shipsite-auth.mjs, mounted in worker.mjs) writes the
-- session rows this site's own session routes read: one row per signed-in
-- browser, the raw cookie token never stored, only its SHA-256 hex digest.
-- The legacy `sessions` table (0001_init.sql) keeps working rows untouched.
-- Applied with: npx wrangler d1 migrations apply DB --env preview --remote
-- (and --env production).

CREATE TABLE IF NOT EXISTS shipsite_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  user_sub TEXT NOT NULL,
  user_email TEXT,
  user_name TEXT,
  user_picture TEXT,
  plan TEXT,
  subscription INTEGER,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_shipsite_sessions_token
  ON shipsite_sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_shipsite_sessions_expiry
  ON shipsite_sessions(expires_at);
