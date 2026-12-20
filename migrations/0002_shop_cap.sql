-- Per-agency monthly cap on shop-the-look searches. NULL = use the SHOP_MONTHLY_CAP default (wrangler vars).
ALTER TABLE agencies ADD COLUMN monthly_shop_cap INTEGER CHECK (monthly_shop_cap IS NULL OR monthly_shop_cap >= 0);
-- Daily spend sums scan by status + time; this keeps the atomic reservation cheap as the ledger grows.
CREATE INDEX usage_agency_created ON usage (agency_id, created_at);
