-- ============================================================================
-- AsanTech POS — 084: Desi / Fastfood Restaurant TEMPLATE (platform
-- tenant onboarding, Oct 2026)
-- ============================================================================
-- Owner order, 25 Oct 2026 (~05:13 PKT): when a new desi restaurant
-- is created from the platform admin panel, ALL its features come in
-- automatically — no hand-seeding afterwards.
--
-- THE TEMPLATE — verified 25 Oct 2026 from KKR's OWN live DB
-- asantech_pos_kkr (kkrrestaurant, the reference desi tenant).
-- Features + generic settings ONLY: no KKR branding or data is
-- copied (no receipt header "Asli Desi Zaika", no Hasilpur address,
-- no menu, no brand colour — brand_color stays NULL so the code
-- default KKR Orange #F97316 applies, lib/brand-color.ts).
--
--   tenants.template = 'desi_restaurant' (new column, NULL for every
--     existing tenant and every non-desi tenant created later).
--   tenant_features — EXACTLY these 24 rows (KKR's live rows):
--     ON  (20): accounting, ai, customers, desi_buffet,
--                desi_signature, desi_special_orders,
--                desi_kitchen_sections, desi_till_layout, feedback,
--                inventory, kds, loyalty, online_store, payroll,
--                promotions, reports, reservations, rider,
--                staff_self_orders, waiter.
--     OFF (4):  retail_catalog, retail_counter, udhaar, wholesale.
--     NOTE: desi_buffet + desi_special_orders are ON in KKR's live
--     rows even though lib/feature-keys.ts calls them
--     "registered-only Phase 2 keys" — KKR's live rows win; the
--     template writes them ON like KKR. desi_section_inventory has
--     NO row in KKR (absence-means-enabled for desi) — the template
--     writes NO row for it either.
--   tenant_settings — kitchen_mode 'paper' (KKR verified),
--     charges_dine_in_only true (KKR verified), desi_sticky_panel
--     true (column default true; set explicitly), currency PKR / Rs
--     (provision default), receipt_paper_width_mm 80 (KKR verified),
--     brand_color NULL (code default #F97316).
--   service_charges — ONE row: "Service Charge", percent, 8.000,
--     applies_to 'all', is_active true, sort_order 0 (verified
--     identical in KKR's DB and the shared DB). Inserted only if
--     the tenant has no service charge yet.
--   tax_profiles — seed NONE. KKR has ZERO tax_profiles rows in
--     both its own DB and the shared DB (its receipts show tax 0).
--     No GST 18% row is invented — see the spec doc's discrepancies.
--   Floors / tables — ONE floor "Main Hall" + 4 tables T1–T4 on
--     the Main Branch (the generic minimum; KKR itself has 3 floors
--     / 8 tables — Main Hall, Family Hall, Outdoor). No menu items,
--     categories, prices, suppliers or KKR data are seeded.
--
-- ATOMICITY: the whole template block lives INSIDE provision_tenant
-- (the same function = the same transaction as provisioning), so a
-- template tenant can never be half-applied. The route change that
-- goes with this migration (apps/app/app/api/platform/tenants/
-- route.ts) SKIPS seedBusinessTypeOffRows for desi_restaurant —
-- that seeder would otherwise write desi_special_orders +
-- desi_buffet OFF and flip the template's ON rows back off.
-- PL/pgSQL NOTE: the function carries `#variable_conflict
-- use_column` — its RETURNS TABLE names (tenant_id, …) are OUT
-- variables in scope, so the template block's bare `tenant_id`
-- references (ON CONFLICT target, WHERE clauses) would otherwise
-- raise ambiguous-column 42702. The directive resolves them to
-- the column; the pre-084 body has no ambiguous references.
-- Creation-only scope: the business-type SWITCH route is unchanged
-- — switching an existing tenant to desi does NOT apply the
-- template (see docs/desi-template-spec-oct25.md).
--
-- Canonical mirror: apps/app/lib/desi-template.ts exports the same
-- constants (feature lists, settings, service charge, floor/tables)
-- and the unit tests pin them; the SQL below must match them.
--
-- Existing tenants: untouched — the column is NULL for all of them
-- and the template block runs only for p_business_type =
-- 'desi_restaurant' at creation time.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- (a) tenants.template — which onboarding template stamped this tenant
--     ('desi_restaurant' or NULL = none / pre-template tenant).
-- ----------------------------------------------------------------------------
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS template text;

-- ----------------------------------------------------------------------------
-- (b) provision_tenant: same 9-arg signature, three-value validation
--     (as 042), PLUS the desi template block at the end — runs only
--     when p_business_type = 'desi_restaurant'.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION provision_tenant(
  p_name              text,
  p_slug              text,
  p_plan_name         text,
  p_monthly_fee_paisa integer,
  p_owner_name        text,
  p_owner_email       text,
  p_owner_password_hash text,
  p_owner_pin_hash    text DEFAULT NULL,
  p_business_type     text DEFAULT 'restaurant'
)
RETURNS TABLE (tenant_id uuid, branch_id uuid, owner_user_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
-- (084) The RETURNS TABLE names (tenant_id, branch_id,
-- owner_user_id) are PL/pgSQL OUT variables in scope for the whole
-- body — so a bare `tenant_id` reference in the template block
-- below (ON CONFLICT target, WHERE tenant_id = v_tenant) is
-- ambiguous (42702) between the OUT variable and the table column.
-- use_column resolves every such reference to the column, which is
-- what the template block means everywhere; the pre-084 body has
-- no ambiguous references, so its behaviour is unchanged.
DECLARE
    v_tenant uuid;
    v_branch uuid;
    v_role   uuid;
    v_user   uuid;
    v_floor  uuid;
BEGIN
    IF COALESCE(p_business_type, 'restaurant') NOT IN ('restaurant', 'retail', 'desi_restaurant') THEN
        RAISE EXCEPTION 'invalid business type: %', p_business_type
            USING ERRCODE = 'check_violation';
    END IF;

    INSERT INTO tenants (name, slug, status, plan_name, monthly_fee_paisa, business_type)
    VALUES (p_name, p_slug, 'active', p_plan_name, COALESCE(p_monthly_fee_paisa, 0),
            COALESCE(p_business_type, 'restaurant'))
    RETURNING id INTO v_tenant;

    INSERT INTO branches (tenant_id, name, code)
    VALUES (v_tenant, 'Main Branch', 'MAIN')
    RETURNING id INTO v_branch;

    INSERT INTO roles (tenant_id, name, permissions)
    VALUES (v_tenant, 'owner', '{"all": true}'::jsonb)
    RETURNING id INTO v_role;

    INSERT INTO users (tenant_id, branch_id, role_id, full_name, email)
    VALUES (v_tenant, v_branch, v_role, p_owner_name, p_owner_email)
    RETURNING id INTO v_user;

    INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
    VALUES (v_user, v_tenant, p_owner_password_hash, p_owner_pin_hash);

    INSERT INTO tenant_settings (tenant_id) VALUES (v_tenant);
    INSERT INTO storefront_settings (tenant_id, branch_id) VALUES (v_tenant, v_branch);

    -- ---------------------------------------------------------------
    -- Desi / Fastfood Restaurant TEMPLATE (084): only for a tenant
    -- created as desi_restaurant. Same transaction as the rows above.
    -- Mirrors apps/app/lib/desi-template.ts — keep the two in sync.
    -- ---------------------------------------------------------------
    IF COALESCE(p_business_type, 'restaurant') = 'desi_restaurant' THEN
        UPDATE tenants SET template = 'desi_restaurant' WHERE id = v_tenant;

        -- The 24 feature rows, exactly as KKR holds them (20 ON, 4 OFF).
        INSERT INTO tenant_features (tenant_id, feature_key, enabled, updated_at)
        VALUES
          (v_tenant, 'accounting',            true,  now()),
          (v_tenant, 'ai',                    true,  now()),
          (v_tenant, 'customers',             true,  now()),
          (v_tenant, 'desi_buffet',           true,  now()),
          (v_tenant, 'desi_signature',        true,  now()),
          (v_tenant, 'desi_special_orders',   true,  now()),
          (v_tenant, 'desi_kitchen_sections', true,  now()),
          (v_tenant, 'desi_till_layout',      true,  now()),
          (v_tenant, 'feedback',              true,  now()),
          (v_tenant, 'inventory',             true,  now()),
          (v_tenant, 'kds',                   true,  now()),
          (v_tenant, 'loyalty',               true,  now()),
          (v_tenant, 'online_store',          true,  now()),
          (v_tenant, 'payroll',               true,  now()),
          (v_tenant, 'promotions',            true,  now()),
          (v_tenant, 'reports',               true,  now()),
          (v_tenant, 'reservations',          true,  now()),
          (v_tenant, 'rider',                 true,  now()),
          (v_tenant, 'staff_self_orders',     true,  now()),
          (v_tenant, 'waiter',                true,  now()),
          (v_tenant, 'retail_catalog',        false, now()),
          (v_tenant, 'retail_counter',        false, now()),
          (v_tenant, 'udhaar',                false, now()),
          (v_tenant, 'wholesale',             false, now())
        ON CONFLICT (tenant_id, feature_key)
        DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now();

        -- Generic desi settings (KKR-verified). brand_color is left
        -- NULL on purpose — the code default #F97316 applies.
        UPDATE tenant_settings
           SET kitchen_mode = 'paper',
               charges_dine_in_only = true,
               desi_sticky_panel = true,
               currency_code = 'PKR',
               currency_symbol = 'Rs',
               receipt_paper_width_mm = 80,
               updated_at = now()
         WHERE tenant_id = v_tenant;

        -- The 8% service charge — only if the tenant has none yet.
        INSERT INTO service_charges
               (tenant_id, name, charge_type, value_percent, applies_to, is_active, sort_order)
        SELECT v_tenant, 'Service Charge', 'percent', 8.000, 'all', true, 0
         WHERE NOT EXISTS (
               SELECT 1 FROM service_charges WHERE tenant_id = v_tenant
             );

        -- Day-one dining structure: one floor + four tables.
        INSERT INTO floors (tenant_id, branch_id, name, sort_order)
        VALUES (v_tenant, v_branch, 'Main Hall', 0)
        RETURNING id INTO v_floor;

        INSERT INTO dining_tables (tenant_id, branch_id, floor_id, name, seats, sort_order)
        VALUES
          (v_tenant, v_branch, v_floor, 'T1', 4, 0),
          (v_tenant, v_branch, v_floor, 'T2', 4, 1),
          (v_tenant, v_branch, v_floor, 'T3', 4, 2),
          (v_tenant, v_branch, v_floor, 'T4', 4, 3);
    END IF;

    RETURN QUERY SELECT v_tenant, v_branch, v_user;
END $$;
REVOKE ALL ON FUNCTION provision_tenant(text, text, text, integer, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provision_tenant(text, text, text, integer, text, text, text, text, text) TO pos_app;

-- ----------------------------------------------------------------------------
-- (c) platform_list_tenants: same aggregates as 035, plus template.
--     DROP + CREATE (035's pattern) because the RETURNS TABLE shape
--     changes. The 035 definition is the latest — 011's version was
--     superseded by it.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS platform_list_tenants();

CREATE FUNCTION platform_list_tenants()
RETURNS TABLE (
  tenant_id         uuid,
  name              text,
  slug              text,
  status            text,
  business_type     text,
  template          text,
  plan_name         text,
  monthly_fee_paisa integer,
  created_at        timestamptz,
  branches_count    integer,
  users_count       integer,
  paid_orders_count integer
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT t.id, t.name, t.slug, t.status, t.business_type, t.template, t.plan_name,
           t.monthly_fee_paisa, t.created_at,
           (SELECT count(*)::int FROM branches b WHERE b.tenant_id = t.id),
           (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id),
           (SELECT count(*)::int FROM orders o WHERE o.tenant_id = t.id AND o.status = 'paid')
      FROM tenants t
     ORDER BY t.created_at;
$$;
REVOKE ALL ON FUNCTION platform_list_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_tenants() TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (84, 'Desi / Fastfood Restaurant template (084): tenants.template text NULL; provision_tenant recreates with a desi template block (template stamp, the 24 KKR-verified tenant_features rows — 20 ON / 4 retail OFF, desi_buffet + desi_special_orders ON like KKR, no desi_section_inventory row — paper kitchen mode + dine-in-only charges + sticky panel + PKR/Rs + 80mm settings, 8% Service Charge if none exists, Main Hall floor + tables T1–T4; no tax_profiles seeded — KKR has none); platform_list_tenants recreated adding the template column (035 shape + template)')
ON CONFLICT (version) DO NOTHING;
