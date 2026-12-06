-- ============================================================================
-- AsanTech POS — 042: Desi Restaurant business type (Desi Restaurant Pack Phase 1, Step A)
-- ============================================================================
-- Builds on 001–041. Teaches the platform a THIRD business type:
--
--   tenants.business_type — 'restaurant' (default), 'retail', or now
--   'desi_restaurant' (a desi restaurant — karahi / handi / BBQ /
--   tandoor house in the KKR pattern). One platform dashboard adds
--   all three types; the gate decides which suite a tenant sees.
--
-- WHY THE GATE MATTERS FOR DESI TOO: tenant feature rows (013) are
-- ABSENCE-MEANS-ENABLED — a tenant with no row for a key has that
-- feature ON. The desi pack keys (desi_kitchen_sections,
-- desi_signature, desi_special_orders, desi_buffet — code-only in
-- lib/feature-keys.ts, exactly like the retail keys in 035) would
-- therefore read as ON for every existing restaurant and retail
-- tenant if gated on feature rows alone. The app's rule
-- (lib/business-type.ts, enforced in lib/features.ts) is:
-- business_type is checked FIRST —
--   * retail          → restaurant-only keys OFF + desi keys OFF
--   * restaurant      → retail keys OFF + desi keys OFF
--   * desi_restaurant → retail keys OFF; restaurant-core and the
--                       desi pack pass through to their stored rows.
-- A desi tenant is a restaurant at its core (till / menu / KDS /
-- waiter all apply — restaurantSuiteAllowed is true for it), plus
-- the desi pack on top. It never sees retail, and no non-desi tenant
-- ever sees the desi pack.
--
-- CHECK CONSTRAINT APPROACH: migration 035 added business_type with
-- an UNNAMED inline CHECK — PostgreSQL auto-named it
-- tenants_business_type_check. Rather than trusting that name
-- alone, the DO block below discovers EVERY check constraint on
-- tenants whose definition mentions business_type (via pg_constraint
-- + pg_get_constraintdef) and drops it by its actual name, then a
-- belt-and-braces DROP CONSTRAINT IF EXISTS for the known auto name
-- runs as well. The replacement constraint is then added with an
-- explicit name so future migrations can address it directly.
--
-- Platform plumbing, following 035:
--   * provision_tenant(...) — SAME 9-argument signature, recreated
--     with the validation list widened to the three values.
--   * platform_list_tenants() — NOT recreated: its shape already
--     returns business_type as plain text (035), so a desi tenant's
--     row flows through unchanged. Recreating it would be churn
--     with no behavioural difference.
--   * platform_set_tenant_business_type(...) — recreated with the
--     three-value validation.
--
-- Existing tenants: untouched — no row changes value; the widened
-- CHECK only permits the new value going forward.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- (a) Widen the tenants.business_type CHECK to include 'desi_restaurant'.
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

-- Belt-and-braces: the known auto-generated name from 035, in case the
-- discovery above ran against a schema where the constraint was already
-- partially handled. IF EXISTS makes this a no-op when already dropped.
ALTER TABLE tenants DROP CONSTRAINT IF EXISTS tenants_business_type_check;

ALTER TABLE tenants
    ADD CONSTRAINT tenants_business_type_check
        CHECK (business_type IN ('restaurant', 'retail', 'desi_restaurant'));

-- ----------------------------------------------------------------------------
-- (b) provision_tenant: same 9-arg signature, three-value validation.
--     Body otherwise identical to 035.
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

    RETURN QUERY SELECT v_tenant, v_branch, v_user;
END $$;
REVOKE ALL ON FUNCTION provision_tenant(text, text, text, integer, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provision_tenant(text, text, text, integer, text, text, text, text, text) TO pos_app;

-- ----------------------------------------------------------------------------
-- (c) platform_list_tenants: NOT recreated — see header. The 035 shape
--     already returns business_type as text, so desi tenants list
--     correctly with no change.
-- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- (d) platform_set_tenant_business_type: three-value validation.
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
    IF p_business_type NOT IN ('restaurant', 'retail', 'desi_restaurant') THEN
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
VALUES (42, 'Desi Restaurant business type (Desi Restaurant Pack Phase 1 Step A): tenants.business_type CHECK widened to include desi_restaurant (existing tenants unchanged); provision_tenant + platform_set_tenant_business_type recreated with three-value validation; platform_list_tenants unchanged (already returns business_type text); desi feature keys are code-only in lib/feature-keys.ts, gated by business_type in lib/business-type.ts')
ON CONFLICT (version) DO NOTHING;
