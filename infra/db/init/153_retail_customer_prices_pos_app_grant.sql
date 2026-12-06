-- ============================================================================
-- AsanTech POS — 153: Grant pos_app on retail_customer_prices
-- ============================================================================
-- 139 created retail_customer_prices (per-customer price overrides)
-- with RLS but never granted anything to pos_app — the role the app
-- connects as. The sale transaction resolves overrides for every
-- customer-attached sale (lib/retail-sale-store.ts), so the first
-- such sale on live 500'd with "permission denied for table
-- retail_customer_prices". 141 (supplier_transactions) and 142
-- (retail_manual_profits) both granted SELECT, INSERT, UPDATE,
-- DELETE to pos_app on creation; this migration gives the 139 table
-- the same set, so the three Xona-parity tables match.
--
-- GRANT is idempotent in Postgres, and the schema_version row uses
-- ON CONFLICT DO NOTHING like every other migration, so re-applying
-- this file is safe.
-- ============================================================================

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_customer_prices TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (153, 'Grant SELECT, INSERT, UPDATE, DELETE on retail_customer_prices to pos_app (139 created the table with RLS but no grant, so customer-attached sales 500''d for the app role)')
ON CONFLICT (version) DO NOTHING;
