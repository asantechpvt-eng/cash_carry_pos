-- ============================================================================
-- AsanTech POS — 058: Retail bin locations on stock batches (Wave 1, c5)
-- ============================================================================
-- A free-text bin code (shelf / rack position) per stock batch, shown
-- on the Stock screen and printed as a small line on the existing
-- barcode label layout when set. NULL = no bin recorded.
-- ============================================================================

ALTER TABLE stock_batches
    ADD COLUMN IF NOT EXISTS bin_code text;

INSERT INTO _meta.schema_version (version, description)
VALUES (58, 'Retail bin locations (Wave 1 c5): stock_batches.bin_code text NULL — shelf/rack code per batch, shown on Stock screen and label print when set')
ON CONFLICT (version) DO NOTHING;
