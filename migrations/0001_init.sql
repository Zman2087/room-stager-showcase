-- Room Stager: accounts, sessions, terms acceptance and the usage ledger.
-- No images are stored anywhere in this schema.

CREATE TABLE agencies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')),
  monthly_image_cap INTEGER NOT NULL DEFAULT 200 CHECK (monthly_image_cap >= 0),
  created_at INTEGER NOT NULL
);

-- One row per person. The access code is the sign-in credential; only its keyed SHA-256 is stored.
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  agency_id INTEGER NOT NULL REFERENCES agencies (id),
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  code_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at INTEGER NOT NULL,
  last_signin_at INTEGER
);

-- Only the SHA-256 of the session token is stored.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expires ON sessions (expires_at);

-- Evidence that a person accepted a version of the terms. Kept (user_id cleared) after account deletion.
CREATE TABLE terms_acceptances (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users (id) ON DELETE SET NULL,
  agency_id INTEGER NOT NULL REFERENCES agencies (id),
  terms_version TEXT NOT NULL,
  accepted_at INTEGER NOT NULL,
  ip_hash TEXT NOT NULL
);
CREATE INDEX terms_user_version ON terms_acceptances (user_id, terms_version);

-- Billing ledger: one row per paid call. 'pending' is reserved before the upstream call.
-- 'unknown' = the request died mid-call; it still counts toward spend caps.
CREATE TABLE usage (
  id INTEGER PRIMARY KEY,
  agency_id INTEGER NOT NULL REFERENCES agencies (id),
  user_id INTEGER REFERENCES users (id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('stage', 'shop')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'ok', 'error', 'unknown')),
  cost_usd REAL NOT NULL DEFAULT 0,
  style TEXT,
  room TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX usage_agency_time ON usage (agency_id, kind, created_at);
CREATE INDEX usage_time ON usage (created_at);

-- Sign-in throttling by keyed IP hash. Purged daily.
CREATE TABLE signin_attempts (
  ip_hash TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX signin_attempts_ip ON signin_attempts (ip_hash, at);
