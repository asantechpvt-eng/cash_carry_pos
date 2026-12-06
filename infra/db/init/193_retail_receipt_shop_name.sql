-- ============================================================================
-- AsanTech POS — 193: Retail slip shop name (owner order Dec 3, 2026:
-- "slip k upar alkareem cash and carry likha ho chota kr k")
-- ============================================================================
-- The retail slip's header name has always been tenants.name — the
-- SAME field as the app/sidebar display name ("Business Name" in
-- Settings, "Asan POS Billing + Inventory Management Software" for
-- the cashcarry tenant). The owner wants the slip to carry the
-- SHOP's own name ("Alkareem Cash and Carry") in a small size,
-- without renaming the tenant everywhere else.
--
-- So the slip gets its OWN name setting, on the FIXED-COLUMN
-- tenant_settings table (003), following the 143 pattern:
--   retail_receipt_shop_name text
--     The name printed at the top of every retail slip. NULL =
--     today's behaviour (tenants.name, large), so tenants that
--     never open the setting see no change at all. When set, the
--     slip prints this name instead, in a smaller size. An empty
--     string saved through the API clears back to NULL (the
--     resolver treats blank as unset).
--
-- tenants.name is untouched: the app header, sidebar and platform
-- keep the Business Name exactly as today.
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_receipt_shop_name text;

INSERT INTO _meta.schema_version (version, description)
VALUES (193, 'Retail slip shop name (owner Dec 3): tenant_settings gains retail_receipt_shop_name (NULL = tenants.name at today''s size; when set, the retail slip prints this name small at the top instead). tenants.name / Business Name untouched.')
ON CONFLICT (version) DO NOTHING;
