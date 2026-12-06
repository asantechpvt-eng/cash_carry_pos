-- ============================================================================
-- AsanTech POS — 154: Bakery + Department Store business types
-- (Bakery + Department Store pack, Phase B/D1, Step 1)
-- ============================================================================
-- Builds on 001–143. Teaches the platform TWO new business types on the
-- shared retail engine (spec §2.1):
--
--   tenants.business_type — 'restaurant' (default), 'retail',
--   'desi_restaurant', or now 'bakery' (one shop + its own karkhana)
--   and 'department_store' (a multi-branch chain).
--
-- Both new types ARE the retail engine: the gate in
-- lib/business-type.ts passes the retail family through for them and
-- forces restaurant-only keys OFF + desi keys OFF — exactly the retail
-- row of the gate, plus their own keys. Their feature keys are
-- code-only in lib/feature-keys.ts, exactly like the retail keys in
-- 035 and the desi keys in 042 (there is no feature-key registry
-- table to seed; "seeding" for a new family is the gate plus the
-- explicit OFF rows offRowsForBusinessType writes at onboarding):
--   bakery_karkhana, bakery_advance_orders (bakery only)
--   departments, multi_branch (bakery + department_store for
--   departments; multi_branch department_store only).
--
-- CHECK CONSTRAINT APPROACH: migration 035 added business_type with
-- an UNNAMED inline CHECK, 042 replaced it with the explicitly named
-- tenants_business_type_check. The same discovery DO block 042 used
-- drops every business_type CHECK by its actual name, then the named
-- constraint is recreated with all five values — so a future
-- migration can address it directly.
--
-- Platform plumbing, following 035/042:
--   * provision_tenant(...) — SAME 9-argument signature, recreated
--     with the validation list widened to the five values. New
--     tenants still get exactly one branch ("Main Branch"), as today.
--   * platform_list_tenants() — NOT recreated: its shape already
--     returns business_type as plain text (035), so the new types
--     list correctly with no change.
--   * platform_set_tenant_business_type(...) — recreated with the
--     five-value validation.
--
-- BRANCHES RLS — VERIFIED ALREADY HARDENED, NO CHANGE SHIPPED:
-- The spec (§1.2/§5) warned the branches policy was still the
-- Phase-0 placeholder USING (true) from 001 and asked D1 to harden
-- it after verifying no flow depends on the permissive policy. The
-- verification (see goals/.../bakery-department-store/d1/
-- branches-rls-verification.md) found 002 ALREADY replaced that
-- placeholder with the tenant-isolation shape
-- (tenant_id = NULLIF(current_setting('app.tenant_id', true),
-- '')::uuid) for branches, roles, users, user_credentials and
-- audit_log — and every branch read in the app runs either inside
-- withTenant (app.tenant_id set) or inside a SECURITY DEFINER
-- function owned by the migration/table owner (provision_tenant's
-- branch INSERT, platform_list_tenants' branches_count), which
-- reads past RLS by design. So there is nothing left to harden:
-- this migration re-asserts the 002 policy idempotently (DROP +
-- CREATE with the identical hardened shape) so the pack's intent is
-- on the record, with zero behavioural change. If a future audit
-- finds a flow reading branches with no tenant context, it will
-- read zero rows (the fail-closed shape), never another tenant's.
--
-- BAKERY SETTINGS — PULLED FORWARD FROM THE D5 SETTINGS STEP (file 161):
-- Onboarding must store the bakery's karkhana on/off (default ON)
-- and default shelf-life days (default 7) in D1, but the spec
-- tabled those two tenant_settings columns in the D5 settings step (file 161).
-- Rather than leave onboarding with nowhere to store them, the two
-- columns land HERE (154) with the spec's defaults; the D5
-- settings migration then adds only the remaining three columns
-- (bakery_auto_transfer_on_complete, dept_scheme_scope,
-- dept_loyalty_scope). Pure-helper resolvers live in
-- lib/bakery-settings.ts, following lib/retail-wave1-settings.ts.
--
-- Existing tenants: untouched — no row changes value; the widened
-- CHECK only permits the new values going forward.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- (a) Widen the tenants.business_type CHECK to the five values.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT c.conname
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE t.relname = 'tenants'
           AND n.nspname = 'public'
           AND c.contype = 'c'
           AND pg_get_constraintdef(c.oid) ILIKE '%business_type%'
    LOOP
        EXECUTE format('ALTER TABLE tenants DROP CONSTRAINT %I', r.conname);
    END LOOP;
END $$;

-- Belt-and-braces: the known name from 042, in case the discovery
-- above ran against a schema where the constraint was already
-- partially handled. IF EXISTS makes this a no-op when already dropped.
ALTER TABLE tenants DROP CONSTRAINT IF EXISTS tenants_business_type_check;

ALTER TABLE tenants
    ADD CONSTRAINT tenants_business_type_check
        CHECK (business_type IN ('restaurant', 'retail', 'desi_restaurant', 'bakery', 'department_store'));

-- ----------------------------------------------------------------------------
-- (b) provision_tenant: same 9-arg signature, five-value validation.
--     Body otherwise identical to 042 (one "Main Branch" per tenant).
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
DECLARE
    v_tenant uuid;
    v_branch uuid;
    v_role   uuid;
    v_user   uuid;
BEGIN
    IF COALESCE(p_business_type, 'restaurant') NOT IN ('restaurant', 'retail', 'desi_restaurant', 'bakery', 'department_store') THEN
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
-- (c) platform_list_tenants: NOT recreated — see header. The 035 shape
--     already returns business_type as text, so the new types list
--     correctly with no change.
-- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- (d) platform_set_tenant_business_type: five-value validation.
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
    IF p_business_type NOT IN ('restaurant', 'retail', 'desi_restaurant', 'bakery', 'department_store') THEN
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

-- ----------------------------------------------------------------------------
-- (e) branches RLS — re-assert the hardened 002 policy (see header:
--     already hardened; this is an idempotent no-op, not a change).
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS branches_tenant_isolation ON branches;
CREATE POLICY branches_tenant_isolation ON branches
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- (f) Bakery settings columns, pulled forward from spec 162 (see
--     header): karkhana on/off (default ON) + default shelf-life
--     days for finished goods (default 7). The D5 settings
--     migration adds only the remaining three columns.
-- ----------------------------------------------------------------------------
ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS bakery_karkhana_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS bakery_shelf_life_default_days integer NOT NULL DEFAULT 7
        CHECK (bakery_shelf_life_default_days > 0 AND bakery_shelf_life_default_days <= 365);

INSERT INTO _meta.schema_version (version, description)
VALUES (154, 'Bakery + Department Store business types (Phase B/D1): tenants.business_type CHECK widened to restaurant/retail/desi_restaurant/bakery/department_store; provision_tenant + platform_set_tenant_business_type recreated with five-value validation; branches RLS re-asserted (already hardened in 002 — idempotent no-op, verified in d1/branches-rls-verification.md); tenant_settings gains bakery_karkhana_enabled (default true) + bakery_shelf_life_default_days (default 7, pulled forward from the D5 settings step (file 161) so onboarding can store them in D1); new feature keys are code-only in lib/feature-keys.ts (bakery_karkhana, bakery_advance_orders, departments, multi_branch)')
ON CONFLICT (version) DO NOTHING;
