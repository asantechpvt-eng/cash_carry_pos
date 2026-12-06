-- ============================================================================
-- 184 — Retail decimal returns (Candela completion T1, owner order Nov 30, 2026:
-- unit selling incl. sell-by-amount "50 ki cheeni").
-- ============================================================================
-- Sale lines carry numeric(14,3) qty (kg/litre fractional selling,
-- sell-by-amount), but migration 173 created the return qty columns as
-- integer, so returning a fractional line (0.345 kg) fails with 22P02
-- ("A value has the wrong format"). Widen both columns to numeric(14,3):
-- a widening cast, existing whole-qty rows keep their exact values,
-- CHECK (qty > 0) survives.
-- ============================================================================

ALTER TABLE retail_sale_return_items
  ALTER COLUMN qty TYPE numeric(14,3) USING qty::numeric(14,3);
ALTER TABLE retail_sale_return_batches
  ALTER COLUMN qty TYPE numeric(14,3) USING qty::numeric(14,3);

INSERT INTO _meta.schema_version (version, description)
VALUES (184, 'Retail decimal returns (Candela completion T1): retail_sale_return_items.qty + retail_sale_return_batches.qty integer -> numeric(14,3) so fractional kg/litre lines (sell-by-amount) can be returned; widening cast only')
ON CONFLICT (version) DO NOTHING;
