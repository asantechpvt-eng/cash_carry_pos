-- AsanTech POS — 234: Manufacturing date (MFG) on GRN batches (owner Dec 12, 2026)
-- ============================================================================
-- Owner: "sticker template s manufacturing date ni ahi jisy mfg khty hn" —
-- printed stickers from templates show no manufacturing date, and the
-- sticker designer has no MFG tick/field either. There was no MFG
-- stored anywhere (no mfg_date on any table), so this migration adds
-- it where the expiry already lives: retail_grn_items (the GRN line)
-- and stock_batches (the pile the sticker prints from). A GRN line
-- with no MFG typed defaults to the GRN date at parse time (the app
-- layer, lib/retail-stock.ts parseGrnBody) — the column itself stays
-- nullable so legacy batches simply have no MFG, like legacy
-- NULL-expiry batches. Same product + batch + expiry + MFG merges
-- into one batch, mirroring the expiry merge rule.
-- ============================================================================

ALTER TABLE retail_grn_items ADD COLUMN IF NOT EXISTS mfg_date date;
ALTER TABLE stock_batches ADD COLUMN IF NOT EXISTS mfg_date date;

INSERT INTO _meta.schema_version (version, description)
VALUES (234, 'Manufacturing date (MFG) on GRN lines + stock batches (owner Dec 12 sticker MFG)')
ON CONFLICT (version) DO NOTHING;
