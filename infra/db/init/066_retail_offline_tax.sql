-- ============================================================================
-- AsanTech POS — 066: Retail offline idempotency + stored GST (Wave 3 j1/i1)
-- ============================================================================
-- Builds on 001–065.
--
-- client_ref (offline billing, j1): the counter generates a UUID per
-- bill BEFORE attempting the sale POST and keeps it in its device-
-- local outbox (lib/retail-offline.ts). The sale API accepts it; a
-- submission whose client_ref already exists for this tenant returns
-- the ORIGINAL sale — no second stock deduction, no second credit
-- ledger row, no second loyalty earn/redeem — because all of those
-- happen inside createRetailSale, which is never re-entered for a
-- known client_ref (the store checks first, inside the transaction).
-- The partial UNIQUE index makes the guarantee structural, not just
-- procedural: two racing submissions cannot both insert.
--
-- Stored GST (i1): tax_paisa on the sale + per line, and the rate
-- the tax was computed at, snapshotted at sale time so the sales-tax
-- report (per period, per rate) never has to re-derive history from
-- settings that may have changed since. All zero when the tenant's
-- retail_gst_on_bills_enabled setting (065) is off — existing bills
-- are unchanged.
--
-- Total identity: 037's CHECK (total = subtotal - discount) is
-- replaced. With GST OFF or tax-INCLUSIVE pricing the identity is
-- unchanged (tax is inside the total); with tax-EXCLUSIVE pricing
-- the tax is added on top: total = subtotal - discount + tax_paisa.
-- The new CHECK accepts exactly those two shapes.
-- ============================================================================

ALTER TABLE retail_sales
    ADD COLUMN IF NOT EXISTS client_ref text,
    ADD COLUMN IF NOT EXISTS tax_paisa bigint NOT NULL DEFAULT 0
        CHECK (tax_paisa >= 0),
    ADD COLUMN IF NOT EXISTS tax_rate_percent numeric(6,3) NOT NULL DEFAULT 0
        CHECK (tax_rate_percent >= 0 AND tax_rate_percent <= 100),
    ADD COLUMN IF NOT EXISTS tax_inclusive boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS tax_authority text NOT NULL DEFAULT 'FBR'
        CHECK (tax_authority IN ('FBR', 'PRA', 'SRB', 'KPRA', 'BRA'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_retail_sales_tenant_client_ref
    ON retail_sales (tenant_id, client_ref) WHERE client_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_retail_sales_tenant_tax
    ON retail_sales (tenant_id, created_at) WHERE tax_paisa > 0;

ALTER TABLE retail_sale_items
    ADD COLUMN IF NOT EXISTS tax_paisa bigint NOT NULL DEFAULT 0
        CHECK (tax_paisa >= 0);

-- Replace the 037 total identity with the GST-aware one (see header).
DO $$
DECLARE cname text;
BEGIN
  SELECT conname INTO cname FROM pg_constraint
   WHERE conrelid = 'retail_sales'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%total_paisa = subtotal_paisa - discount_paisa%';
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE retail_sales DROP CONSTRAINT %I', cname);
  END IF;
END $$;

ALTER TABLE retail_sales
    ADD CONSTRAINT retail_sales_total_with_tax_check
    CHECK (total_paisa = subtotal_paisa - discount_paisa
           OR total_paisa = subtotal_paisa - discount_paisa + tax_paisa);

INSERT INTO _meta.schema_version (version, description)
VALUES (66, 'Retail offline idempotency + stored GST (Wave 3): retail_sales.client_ref (partial UNIQUE per tenant), tax_paisa / tax_rate_percent / tax_inclusive / tax_authority snapshots, retail_sale_items.tax_paisa, GST-aware total CHECK (total = subtotal - discount, or + tax_paisa for tax-exclusive)')
ON CONFLICT (version) DO NOTHING;
