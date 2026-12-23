-- Migration: 20260701000001_store_receipts
-- Description: App Store / Google Play receipt tokens for subscription reconciliation (#1437).
--   * store_receipts — receipt tokens a user has submitted, keyed by store + token.
--   * subscriptions.provider — which system granted the row, so store reconciliation
--     only ever changes rows it owns (never a Stripe subscription).

-- up migration
CREATE TABLE IF NOT EXISTS store_receipts (
  id            UUID PRIMARY KEY,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform      TEXT NOT NULL CHECK (platform IN ('apple_iap', 'google_play')),
  receipt_token TEXT NOT NULL,
  product_id    TEXT NOT NULL,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (platform, receipt_token)
);

CREATE INDEX IF NOT EXISTS idx_store_receipts_user_id ON store_receipts (user_id);

ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS provider TEXT;

CREATE TRIGGER update_store_receipts_updated_at BEFORE UPDATE ON store_receipts FOR EACH ROW EXECUTE PROCEDURE update_updated_at_column();

-- down migration
DROP TRIGGER IF EXISTS update_store_receipts_updated_at ON store_receipts;
DROP INDEX IF EXISTS idx_store_receipts_user_id;
DROP TABLE IF EXISTS store_receipts;
ALTER TABLE subscriptions DROP COLUMN IF EXISTS provider;
