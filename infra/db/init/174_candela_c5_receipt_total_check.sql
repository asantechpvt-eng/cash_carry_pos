-- ============================================================================
-- 174 — Candela C5: receipt adjustment is part of the stored total identity.
-- ============================================================================
-- The C5 receipt adjustment (173) is applied AFTER tax: the stored
-- total_paisa is the ADJUSTED payable (subtotal - discount [+ tax]
-- + receipt_adjustment_paisa). Migration 066's CHECK only allowed the
-- two un-adjusted identities, so ANY sale with a non-zero adjustment
-- failed the INSERT with 23514 — the sale POST 400'd ("A value is
-- outside its allowed range") and the bill never completed. Caught by
-- the C5 staging drive (drive 1, Nov 22): the probe sale (Rs 150
-- bill, adjustment -Rs 10) 400'd while the DB showed 0 new sales.
--
-- The widened CHECK keeps both 066 branches and adds the adjustment
-- to each (inclusive: total = subtotal - discount + adj; exclusive:
-- total = subtotal - discount + tax + adj). Existing rows all carry
-- receipt_adjustment_paisa = 0 (173 backfill), so the new CHECK holds
-- for every row already stored. The server still rejects an
-- adjustment that would make the payable negative (400 before the
-- INSERT), and total_paisa >= 0 is enforced by its own CHECK.
-- ============================================================================

ALTER TABLE retail_sales DROP CONSTRAINT IF EXISTS retail_sales_total_with_tax_check;
-- The 037 original identity ALSO survives under its auto-generated
-- name (066's DO block dropped only one of the two matching
-- constraints), so it must go too — the widened CHECK below subsumes
-- it exactly (with adjustment 0 and tax 0, branch 1 IS the 037
-- identity). Found by listing the live constraints during the drive-2
-- diagnosis: the sale still 400'd after the first half of this fix.
ALTER TABLE retail_sales DROP CONSTRAINT IF EXISTS retail_sales_check1;
ALTER TABLE retail_sales
    ADD CONSTRAINT retail_sales_total_with_tax_check
    CHECK (total_paisa = subtotal_paisa - discount_paisa + receipt_adjustment_paisa
           OR total_paisa = subtotal_paisa - discount_paisa + tax_paisa + receipt_adjustment_paisa);

INSERT INTO _meta.schema_version (version, description)
VALUES (174, 'Candela C5 receipt adjustment in the stored total identity: retail_sales total CHECK now allows total = subtotal - discount (+ tax) + receipt_adjustment_paisa (was 066 identity only; a non-zero adjustment 400d every sale)')
ON CONFLICT (version) DO NOTHING;
