-- ============================================================================
-- AsanTech POS — 060: Retail stock-health report settings (Wave 1, c6/c7)
-- ============================================================================
-- retail_dead_stock_days   — a product with stock on hand and no sale
--                            for this many days is reported as dead
--                            stock (default 90).
-- retail_forecast_lead_days — supplier lead time used by the
--                            rule-based suggested reorder calculation
--                            (default 7). The suggestion is a plain
--                            sales-velocity rule, not a prediction.
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_dead_stock_days integer NOT NULL DEFAULT 90
        CHECK (retail_dead_stock_days >= 1 AND retail_dead_stock_days <= 3650),
    ADD COLUMN IF NOT EXISTS retail_forecast_lead_days integer NOT NULL DEFAULT 7
        CHECK (retail_forecast_lead_days >= 0 AND retail_forecast_lead_days <= 365);

INSERT INTO _meta.schema_version (version, description)
VALUES (60, 'Retail stock-health settings (Wave 1 c6/c7): tenant_settings.retail_dead_stock_days default 90, retail_forecast_lead_days default 7')
ON CONFLICT (version) DO NOTHING;
