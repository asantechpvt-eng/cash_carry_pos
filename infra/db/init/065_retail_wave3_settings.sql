-- ============================================================================
-- AsanTech POS — 065: Retail Wave 3 settings (weighing scales, GST on bills,
-- provincial tax authority)
-- ============================================================================
-- Builds on 001–064. tenant_settings is a FIXED-COLUMN table, so the
-- Wave 3 settings are real columns, following the Wave 1/2 pattern:
--   retail_scale_barcode_enabled  boolean NOT NULL DEFAULT false
--     Weight-embedded barcode parsing at the counter (lib/
--     retail-scale-barcode.ts). OFF by default: a tenant that does
--     not use a weighing scale sees no change at all.
--   retail_scale_barcode_prefix   text NOT NULL DEFAULT '22'
--     The 2-digit EAN prefix the tenant's scale prints. The layout
--     is the documented fixed one (2-digit prefix, 5-digit item
--     code, 5-digit weight in grams, 1 check digit = 13 digits);
--     only the prefix is configurable.
--   retail_gst_on_bills_enabled   boolean NOT NULL DEFAULT false
--     When ON, the sale transaction computes per-line GST from the
--     tenant's retail GST settings (040: retail_gst_rate +
--     retail_tax_inclusive) and stores it (066). OFF by default so
--     existing tenants' bills do not change by a paisa.
--   retail_tax_authority          text NOT NULL DEFAULT 'FBR'
--     The provincial/federal authority label used on the receipt
--     tax line and the sales-tax report (FBR | PRA | SRB | KPRA |
--     BRA). A LABEL only — see 067 for the FBR honesty rule.
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_scale_barcode_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS retail_scale_barcode_prefix text NOT NULL DEFAULT '22',
    ADD COLUMN IF NOT EXISTS retail_gst_on_bills_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS retail_tax_authority text NOT NULL DEFAULT 'FBR'
        CHECK (retail_tax_authority IN ('FBR', 'PRA', 'SRB', 'KPRA', 'BRA'));

INSERT INTO _meta.schema_version (version, description)
VALUES (65, 'Retail Wave 3 settings: tenant_settings gains retail_scale_barcode_enabled (default false), retail_scale_barcode_prefix (default 22), retail_gst_on_bills_enabled (default false), retail_tax_authority (default FBR, one of FBR/PRA/SRB/KPRA/BRA)')
ON CONFLICT (version) DO NOTHING;
