-- ============================================================================
-- AsanTech POS — 064: Retail salesman recovery assignment (Wave 2, e5)
-- ============================================================================
-- customers.retail_salesman_id assigns a credit customer to a staff
-- member (a users row) who follows up recovery of that customer's
-- outstanding balance. NULL = unassigned. The precedent is 039, which
-- added the retail credit profile columns (credit_limit_paisa,
-- customer_type) to the shared customers table the same way; the
-- customers RLS policy from 005 already covers the whole row.
--
-- Setting: tenant_settings.retail_salesman_recovery_enabled (default
-- true, inert while no customer has an assignment).
-- ============================================================================

ALTER TABLE customers
    ADD COLUMN IF NOT EXISTS retail_salesman_id uuid REFERENCES users (id) ON DELETE SET NULL;
CREATE INDEX idx_customers_retail_salesman
    ON customers (retail_salesman_id) WHERE retail_salesman_id IS NOT NULL;

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_salesman_recovery_enabled boolean NOT NULL DEFAULT true;

INSERT INTO _meta.schema_version (version, description)
VALUES (64, 'Retail salesman recovery (Wave 2 e5): customers.retail_salesman_id (nullable FK users) + tenant_settings.retail_salesman_recovery_enabled default true (inert without assignments)')
ON CONFLICT (version) DO NOTHING;
