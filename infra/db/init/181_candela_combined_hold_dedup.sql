-- ============================================================================
-- 181 — Candela combined: dedup server holds by bill id.
-- ============================================================================
-- A hold POST whose response is lost mid-flight leaves the bill open
-- on the counter while the server row already exists. The counter
-- then retries the same bill (syncHolds pushes the pending local
-- hold with the SAME bill id), and the old create path inserted a
-- second row — one bill held twice, resumable twice.
--
--   bill_id — generated from the stored bill JSON (bill->>'id'),
--   so it can never drift from the payload the API validates.
--   A unique index on (tenant_id, bill_id) makes the retry
--   conflict instead of duplicating; the API returns the existing
--   row on conflict (200) instead of inserting.
--
-- Any duplicate rows a lost response already made are dropped first
-- (newest kept). The cap of 2 stays API-enforced (count-then-insert),
-- never a table constraint — the offline pending-sync path must
-- still be able to keep a local hold when the server is full.
-- ============================================================================

ALTER TABLE retail_held_receipts
    ADD COLUMN IF NOT EXISTS bill_id text
    GENERATED ALWAYS AS (bill->>'id') STORED;

DELETE FROM retail_held_receipts a
  USING retail_held_receipts b
  WHERE a.tenant_id = b.tenant_id
    AND a.bill_id = b.bill_id
    AND a.bill_id IS NOT NULL
    AND a.created_at < b.created_at;

CREATE UNIQUE INDEX IF NOT EXISTS uq_retail_held_receipts_tenant_bill
    ON retail_held_receipts (tenant_id, bill_id);

INSERT INTO _meta.schema_version (version, description)
VALUES (181, 'Candela combined hold dedup: retail_held_receipts gains generated bill_id (bill->>id) + unique index (tenant_id, bill_id) so a hold POST retried after a lost response returns the existing row instead of double-creating')
ON CONFLICT (version) DO NOTHING;
