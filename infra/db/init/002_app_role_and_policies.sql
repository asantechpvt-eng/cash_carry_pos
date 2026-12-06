-- ============================================================================
-- AsanTech POS — 002: app role, hardened RLS policies, login lookup function
-- ============================================================================
-- Builds on 001_schema_v1.sql. Three jobs:
--
--   1. ROLE `pos_app` — the ONLY role the application connects with.
--      LOGIN, NOSUPERUSER, NOBYPASSRLS: Row Level Security always applies
--      to it, so tenant isolation holds even if app code has a bug.
--
--   2. REAL POLICIES — replaces 001's permissive Phase-0 placeholders
--      (USING true) with tenant checks against the per-transaction setting
--      `app.tenant_id` (set by packages/db `withTenant()` via
--      set_config('app.tenant_id', ..., true) — transaction-local, so it
--      can never leak between pooled connections).
--      NULLIF(..., '') makes an unset setting evaluate to NULL (no rows)
--      instead of raising a uuid cast error.
--
--   3. FUNCTION `auth_lookup(email)` — SECURITY DEFINER. Login is the one
--      moment the tenant is not yet known, so this function is the single
--      sanctioned cross-tenant read: it returns the credential row for ONE
--      exact email address and nothing else. Owned by the migration user
--      (table owner), so it reads past RLS inside the function only.
--
-- PASSWORD HANDLING (deploy time):
--   The role is created with the placeholder password below. At deploy
--   time the real password is generated on the server, stored ONLY in the
--   server .env as POS_APP_PASSWORD, and applied with a psql variable so
--   it never appears in this repo or in shell history:
--
--     psql "$ADMIN_DATABASE_URL" -v pos_app_password="$POS_APP_PASSWORD" \
--       -c "ALTER ROLE pos_app PASSWORD :'pos_app_password';"
--
--   This file also honours the same variable when applied manually:
--     psql "$ADMIN_DATABASE_URL" -v pos_app_password='...' -f 002_*.sql
--   When docker-entrypoint runs it automatically (fresh volume), no
--   variable is set and the placeholder stays until deploy replaces it.
-- ============================================================================

\if :{?pos_app_password}
\else
  \set pos_app_password 'PLACEHOLDER_pos_app_password_replace_at_deploy'
\endif

-- ----------------------------------------------------------------------------
-- 1. Application role (idempotent: safe to re-run)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pos_app') THEN
    CREATE ROLE pos_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;
ALTER ROLE pos_app PASSWORD :'pos_app_password';

-- The app may read/write tenant data (subject to RLS) and append audit rows.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  branches, roles, users, user_credentials, audit_log
TO pos_app;
-- tenants: read own row (name/branding) + rename; creation is platform-level.
GRANT SELECT, UPDATE ON tenants TO pos_app;
-- audit_log.id is an identity column backed by a sequence.
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pos_app;

-- ----------------------------------------------------------------------------
-- 2. Real tenant-isolation policies (replace 001 placeholders)
-- ----------------------------------------------------------------------------

-- tenants has no tenant_id column: a tenant may only see its own row.
DROP POLICY IF EXISTS tenants_tenant_isolation ON tenants;
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenants_tenant_isolation ON tenants
  USING (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS branches_tenant_isolation ON branches;
CREATE POLICY branches_tenant_isolation ON branches
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS roles_tenant_isolation ON roles;
CREATE POLICY roles_tenant_isolation ON roles
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS users_tenant_isolation ON users;
CREATE POLICY users_tenant_isolation ON users
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS user_credentials_tenant_isolation ON user_credentials;
CREATE POLICY user_credentials_tenant_isolation ON user_credentials
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS audit_log_tenant_isolation ON audit_log;
CREATE POLICY audit_log_tenant_isolation ON audit_log
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- 3. auth_lookup — the single sanctioned cross-tenant read (login only)
-- ----------------------------------------------------------------------------
-- NOTE: email is unique per tenant, not globally. If the same email exists
-- in two tenants this returns the first match; tenant-scoped email+slug
-- login disambiguation is a later-phase concern.
CREATE OR REPLACE FUNCTION auth_lookup(p_email text)
RETURNS TABLE (
  user_id       uuid,
  tenant_id     uuid,
  full_name     text,
  email         text,
  is_active     boolean,
  password_hash text,
  pin_hash      text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id, u.tenant_id, u.full_name, u.email, u.is_active,
         c.password_hash, c.pin_hash
  FROM users u
  JOIN user_credentials c ON c.user_id = u.id
  WHERE lower(u.email) = lower(p_email)
    AND u.is_active
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION auth_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_lookup(text) TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (2, 'pos_app role, hardened RLS tenant policies, auth_lookup()')
ON CONFLICT (version) DO NOTHING;
