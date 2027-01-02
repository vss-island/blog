-- One guaranteed drink per normalized name and per network/IP (forever), plus the
-- rolling daily global cap enforced by the rewards API.
-- Run once on existing databases before deploying the matching rewards.js:
--   wrangler d1 execute <database-name> --remote --file=cloudflare/migrations/001_pint_claim_caps.sql

ALTER TABLE pint_claims ADD COLUMN winner_key TEXT;
ALTER TABLE pint_claims ADD COLUMN ip_key TEXT;

UPDATE pint_claims
SET winner_key = lower(trim(winner_name))
WHERE winner_key IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_pint_claims_winner_key
    ON pint_claims(winner_key);

-- Existing rows keep ip_key NULL (SQLite allows multiple NULLs in a unique index) so old
-- claims do not all collide with each other or block future claims from a real hashed IP.
CREATE UNIQUE INDEX IF NOT EXISTS idx_pint_claims_ip_key
    ON pint_claims(ip_key);

CREATE INDEX IF NOT EXISTS idx_pint_claims_created_at
    ON pint_claims(created_at);
