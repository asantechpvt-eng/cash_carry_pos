-- ============================================================================
-- AsanTech POS — 014: Tax-inclusive pricing
-- ============================================================================
-- Builds on 001–013. One small, additive change:
--
--   tax_profiles.prices_include_tax — when true, the prices of items on
--   this profile are what the customer pays, tax INCLUDED (the common
--   Pakistani retail convention: "Rs 380" on the menu means Rs 380 at
--   the till). The billing engine then EXTRACTS the tax from the price
--   (net = round_half_up(gross x 100 / (100 + rate))) instead of adding
--   it on top. When false (the default), behaviour is exactly as before:
--   tax is added on top of the price.
--
-- Default false = zero behaviour change for every existing tenant until
-- a profile is explicitly flipped. No RLS change — tax_profiles already
-- carries the tenant isolation policy.

ALTER TABLE tax_profiles
    ADD COLUMN IF NOT EXISTS prices_include_tax boolean NOT NULL DEFAULT false;

INSERT INTO _meta.schema_version (version, description)
VALUES (14, 'Tax-inclusive pricing: tax_profiles.prices_include_tax (engine extracts tax from the price when true; default false = tax added on top, unchanged)')
ON CONFLICT (version) DO NOTHING;
