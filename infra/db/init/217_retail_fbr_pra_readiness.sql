-- ============================================================================
-- AsanTech POS — 217: FBR / PRA report structure + readiness settings
-- (owner Dec 9, 2026 "han bna do", Nimbus copy 5/5)
-- ============================================================================
-- Structure-ready only. There are still NO FBR/PRA credentials in this
-- build, no submission endpoint is called, and no FBR invoice number
-- or QR is produced. These columns only record the registration
-- details the owner will provide (NTN/STRN already exist from 010)
-- so activation later is a connection step, not a rebuild:
--   tax_business_name     registered business name for tax filing
--   tax_business_address  registered business address
--   fbr_environment       'sandbox' (default) | 'production' — a
--                         placeholder choice only; it switches
--                         nothing while credentials are absent
--   pra_enabled           owner intent to file with PRA
--   pra_registration_no   PRA registration number, once issued
-- Plus an index for the invoice-wise FBR/PRA reports (completed
-- bills by authority label + date).
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS tax_business_name text,
    ADD COLUMN IF NOT EXISTS tax_business_address text,
    ADD COLUMN IF NOT EXISTS fbr_environment text NOT NULL DEFAULT 'sandbox'
        CHECK (fbr_environment IN ('sandbox', 'production')),
    ADD COLUMN IF NOT EXISTS pra_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS pra_registration_no text;

CREATE INDEX IF NOT EXISTS idx_retail_sales_tenant_authority_created
    ON retail_sales (tenant_id, tax_authority, created_at DESC)
    WHERE status = 'completed';

INSERT INTO _meta.schema_version (version, description)
VALUES (217, 'Retail FBR/PRA readiness (owner Dec 9 Nimbus copy 5/5): tenant_settings tax_business_name/tax_business_address/fbr_environment(sandbox|production placeholder)/pra_enabled/pra_registration_no (NTN/STRN from 010 reused); invoice-wise FBR/PRA tax report index. Structure only — no credentials, no submission.')
ON CONFLICT (version) DO NOTHING;
