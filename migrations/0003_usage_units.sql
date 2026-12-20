-- Shop the look per item: reverse image search (Cloud Vision) is billed per crop, so the ledger gains
-- kind 'vision' and a units column (crops in one call). Caps sum units; every older row is 1 unit.
-- SQLite can't widen a CHECK in place, so the table is rebuilt. Nothing references usage.
PRAGMA defer_foreign_keys = true;

CREATE TABLE usage_new (
  id INTEGER PRIMARY KEY,
  agency_id INTEGER NOT NULL REFERENCES agencies (id),
  user_id INTEGER REFERENCES users (id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('stage', 'shop', 'vision')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'ok', 'error', 'unknown')),
  cost_usd REAL NOT NULL DEFAULT 0,
  style TEXT,
  room TEXT,
  created_at INTEGER NOT NULL,
  units INTEGER NOT NULL DEFAULT 1 CHECK (units >= 1)
);
INSERT INTO usage_new (id, agency_id, user_id, kind, status, cost_usd, style, room, created_at, units)
  SELECT id, agency_id, user_id, kind, status, cost_usd, style, room, created_at, 1 FROM usage;
DROP TABLE usage;
ALTER TABLE usage_new RENAME TO usage;

CREATE INDEX usage_agency_time ON usage (agency_id, kind, created_at);
CREATE INDEX usage_time ON usage (created_at);
CREATE INDEX usage_agency_created ON usage (agency_id, created_at);
