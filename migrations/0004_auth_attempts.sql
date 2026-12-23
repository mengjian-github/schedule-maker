-- Google sign-in attempts: one row per /api/auth/google/start, consumed
-- exactly once at the callback by an atomic UPDATE ... WHERE state = ? AND
-- consumed_at IS NULL. The browser proof is a SHA-256 digest (never the raw
-- nonce) and the plan is the safe same-site return the sign-in resumes.
-- Applied with: npx wrangler d1 migrations apply DB --env preview --remote
-- (and --env production).

CREATE TABLE IF NOT EXISTS auth_attempts (
  state TEXT PRIMARY KEY,
  proof_digest TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_auth_attempts_expiry ON auth_attempts(expires_at);
