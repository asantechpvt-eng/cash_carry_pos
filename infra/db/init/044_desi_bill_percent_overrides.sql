-- ============================================================================
-- AsanTech POS — 044: Per-bill service / tax percent overrides (Desi till)
-- ============================================================================
-- Builds on 043 (schema v43). The Desi till lets the cashier adjust
-- THIS bill's service-charge percent and tax percent (the tenant
-- defaults still rule every other bill). The applied overrides are
-- recorded on the order itself:
--
--   service_percent_override — the percent every percent-type service
--                     charge on this order was priced at. NULL = the
--                     tenant's configured rates were used.
--   tax_percent_override     — the single tax rate every line on
--                     this order was priced at (each line's
--                     tax-inclusive flag is untouched — the override
--                     changes the rate, never the mode). NULL = each
--                     line's own tax-profile rate was used.
--
-- Written ONLY by the order path when the client (the Desi till, and
-- only the Desi till) sends the override; every other order source
-- leaves both NULL and is computed exactly as before. The receipt
-- reads them back (orders.service_breakdown also carries the applied
-- rate on an overridden order) so a reprint matches the original
-- bill; reports keep reconciling from the stored totals as always.
-- No RLS change — orders already carries the tenant policy.

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS service_percent_override numeric(6,3) NULL;

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS tax_percent_override numeric(6,3) NULL;

-- Range CHECKs, added only when not already present (named
-- explicitly so a re-run of this file is a no-op).
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'orders_service_percent_override_check'
           AND conrelid = 'orders'::regclass
    ) THEN
        ALTER TABLE orders
            ADD CONSTRAINT orders_service_percent_override_check
            CHECK (service_percent_override IS NULL
                   OR (service_percent_override >= 0 AND service_percent_override <= 100));
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'orders_tax_percent_override_check'
           AND conrelid = 'orders'::regclass
    ) THEN
        ALTER TABLE orders
            ADD CONSTRAINT orders_tax_percent_override_check
            CHECK (tax_percent_override IS NULL
                   OR (tax_percent_override >= 0 AND tax_percent_override <= 100));
    END IF;
END $$;

INSERT INTO _meta.schema_version (version, description)
VALUES (44, 'Per-bill percent overrides (Desi till): orders.service_percent_override + orders.tax_percent_override (numeric(6,3) NULL, CHECK 0..100) — the service-charge percent / tax percent a single bill was priced at when the Desi till cashier adjusted it; NULL = tenant defaults / per-line profile rates, exactly the pre-044 behaviour for every other order source')
ON CONFLICT (version) DO NOTHING;
