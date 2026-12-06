-- ============================================================================
-- AsanTech POS — 015: Owner PIN at platform onboarding
-- ============================================================================
-- Builds on 001–014. One change:
--
--   provision_tenant(...) gains an OPTIONAL 8th parameter,
--   p_owner_pin_hash (bcrypt hash, default NULL), stored as the new
--   owner's user_credentials.pin_hash.
--
-- Why (audit F2): before this, no API anywhere wrote pin_hash, so an
-- owner onboarded through the platform could never set a PIN — and
-- every PIN-gated area (Reports, Accounting, Payroll) stayed locked
-- for them forever. The app now also offers a self-serve set/change
-- PIN flow (POST /api/auth/pin/set), so the onboarding PIN stays
-- optional: AsanTech may hand over a ready-to-use owner login, or the
-- owner sets their own PIN on first sign-in.
--
-- The old 7-argument signature is dropped first: with both present,
-- a 7-argument call would be ambiguous. Callers passing 7 arguments
-- resolve to the new function via the DEFAULT NULL.

DROP FUNCTION IF EXISTS provision_tenant(text, text, text, integer, text, text, text);

CREATE OR REPLACE FUNCTION provision_tenant(
  p_name              text,
  p_slug              text,
  p_plan_name         text,
  p_monthly_fee_paisa integer,
  p_owner_name        text,
  p_owner_email       text,
  p_owner_password_hash text,
  p_owner_pin_hash    text DEFAULT NULL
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
    INSERT INTO tenants (name, slug, status, plan_name, monthly_fee_paisa)
    VALUES (p_name, p_slug, 'active', p_plan_name, COALESCE(p_monthly_fee_paisa, 0))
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
REVOKE ALL ON FUNCTION provision_tenant(text, text, text, integer, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provision_tenant(text, text, text, integer, text, text, text, text) TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (15, 'Owner PIN at platform onboarding: provision_tenant gains optional p_owner_pin_hash (default NULL); pairs with the self-serve POST /api/auth/pin/set flow (RBAC completion, audit F2)')
ON CONFLICT (version) DO NOTHING;
