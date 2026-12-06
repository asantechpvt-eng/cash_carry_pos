-- ============================================================================
-- AsanTech POS — 035: Retail business type (Retail POS C1, step 1)
-- ============================================================================
-- Builds on 001–034. The retail pack's FOUNDATION — no retail tables,
-- no retail screens yet; this migration only teaches the platform
-- that a tenant is one of two business types:
--
--   tenants.business_type — 'restaurant' (the default; every tenant
--   that exists today) or 'retail' (any retail shop — cash & carry,
--   kiryana, general store, supermarket, wholesale and the like).
--
-- WHY THIS COLUMN IS THE PRIMARY RETAIL GATE: tenant feature rows
-- (013) are ABSENCE-MEANS-ENABLED — a tenant with no row for a key
-- has that feature ON. Gating retail on feature keys alone would
-- therefore leak every retail module into every restaurant (no
-- retail rows exist for them, so retail would read as enabled).
-- The app's rule (lib/business-type.ts, enforced in lib/features.ts
-- and the tenant AppShell) is: business_type is checked FIRST —
-- a restaurant tenant can never have a retail feature effectively
-- on, and a retail tenant can never have the restaurant-only
-- features (kds / waiter / rider / reservations) effectively on,
-- whatever tenant_features rows say. The four retail feature keys
-- (retail_counter, retail_catalog, udhaar, wholesale — code-only in
-- lib/feature-keys.ts, exactly like "reservations" in 025) only
-- switch modules WITHIN a retail tenant.
--
-- Platform plumbing, following the existing patterns:
--   * provision_tenant(...) gains a 9th parameter p_business_type
--     (default 'restaurant'), exactly as 015 added the optional PIN
--     parameter: the old 8-argument signature is dropped first so
--     existing 8-argument callers resolve via the DEFAULT.
--   * platform_list_tenants() gains the business_type column (the
--     return shape changes, so the function is dropped and
--     recreated, as 011 did for auth_lookup).
--   * platform_set_tenant_business_type(...) — the edit door for an
--     existing tenant, modelled on platform_set_tenant_status (011).
--
-- Existing tenants: the column DEFAULT backfills 'restaurant' for
-- every current row — no tenant's data, features or flow changes.
-- ============================================================================

ALTER TABLE tenants
    ADD COLUMN IF NOT EXISTS business_type text NOT NULL DEFAULT 'restaurant'
        CHECK (business_type IN ('restaurant', 'retail'));

-- ----------------------------------------------------------------------------
-- provision_tenant: record the business type at onboarding.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS provision_tenant(text, text, text, integer, text, text, text, text);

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
DECLARE
    v_tenant uuid;
    v_branch uuid;
    v_role   uuid;
    v_user   uuid;
BEGIN
    IF COALESCE(p_business_type, 'restaurant') NOT IN ('restaurant', 'retail') THEN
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

    RETURN QUERY SELECT v_tenant, v_branch, v_user;
END $$;
REVOKE ALL ON FUNCTION provision_tenant(text, text, text, integer, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provision_tenant(text, text, text, integer, text, text, text, text, text) TO pos_app;

-- ----------------------------------------------------------------------------
-- platform_list_tenants: same aggregates as 011, plus business_type.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS platform_list_tenants();

CREATE FUNCTION platform_list_tenants()
RETURNS TABLE (
  tenant_id         uuid,
  name              text,
  slug              text,
  status            text,
  business_type     text,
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
    SELECT t.id, t.name, t.slug, t.status, t.business_type, t.plan_name,
           t.monthly_fee_paisa, t.created_at,
           (SELECT count(*)::int FROM branches b WHERE b.tenant_id = t.id),
           (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id),
           (SELECT count(*)::int FROM orders o WHERE o.tenant_id = t.id AND o.status = 'paid')
      FROM tenants t
     ORDER BY t.created_at;
$$;
REVOKE ALL ON FUNCTION platform_list_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_tenants() TO pos_app;

-- ----------------------------------------------------------------------------
-- platform_set_tenant_business_type: flip an existing tenant's type.
-- Returns null (no row) when the tenant does not exist.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION platform_set_tenant_business_type(
  p_tenant_id     uuid,
  p_business_type text
)
RETURNS TABLE (tenant_id uuid, business_type text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_business_type NOT IN ('restaurant', 'retail') THEN
        RAISE EXCEPTION 'invalid business type: %', p_business_type
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN QUERY
    UPDATE tenants t
       SET business_type = p_business_type, updated_at = now()
     WHERE t.id = p_tenant_id
    RETURNING t.id, t.business_type;
END $$;
REVOKE ALL ON FUNCTION platform_set_tenant_business_type(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_set_tenant_business_type(uuid, text) TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (35, 'Retail business type (Retail POS C1 step 1): tenants.business_type (restaurant default / retail) as the PRIMARY retail gate ahead of absence-means-enabled feature rows; provision_tenant gains p_business_type, platform_list_tenants returns it, platform_set_tenant_business_type added; retail feature keys are code-only in lib/feature-keys.ts')
ON CONFLICT (version) DO NOTHING;
