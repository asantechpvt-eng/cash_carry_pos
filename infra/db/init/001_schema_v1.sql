-- ============================================================================
-- AsanTech POS — Database schema v1 (Phase 0 Foundation)
-- ============================================================================
-- Scope of v1: identity & tenancy ONLY.
--   tenants, branches, roles, users, user_credentials, audit_log
-- Menu / orders / payments tables arrive in Phase 1+ migrations.
--
-- Standing rules (Technical Blueprint §3):
--   * Every tenant-owned table carries tenant_id uuid NOT NULL with a
--     foreign key to tenants(id), and has Row Level Security (RLS) enabled.
--   * All money is stored as integer paisa (no money columns exist in v1).
--   * audit_log is append-only by convention: never UPDATE or DELETE rows.
--
-- RLS NOTE (Phase 0 placeholder): the policies below are PERMISSIVE
-- (USING true) so local development and schema checks work before the auth
-- layer exists. They are placeholders ONLY and MUST be tightened when the
-- auth layer lands (Phase 0 auth step): the real policy will compare
-- tenant_id against a per-session setting, e.g.
--   USING (tenant_id = current_setting('app.tenant_id')::uuid)
-- Tenant-isolation tests run against the tightened policies before launch.
-- ============================================================================

-- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- _meta: schema version tracking
-- ----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS _meta;

CREATE TABLE IF NOT EXISTS _meta.schema_version (
    version     integer PRIMARY KEY,
    description text        NOT NULL,
    applied_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO _meta.schema_version (version, description)
VALUES (1, 'Phase 0 v1: tenants, branches, roles, users, user_credentials, audit_log')
ON CONFLICT (version) DO NOTHING;

-- ----------------------------------------------------------------------------
-- tenants — one row per restaurant business (the tenant itself, so this
-- table has no tenant_id column; its id IS the tenant id used everywhere else)
-- ----------------------------------------------------------------------------
CREATE TABLE tenants (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name       text        NOT NULL,
    slug       text        NOT NULL UNIQUE,
    status     text        NOT NULL DEFAULT 'active'
               CHECK (status IN ('active', 'suspended', 'closed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- branches — a tenant's physical outlets
-- ----------------------------------------------------------------------------
CREATE TABLE branches (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    code       text,
    address    text,
    phone      text,
    is_active  boolean     NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);
CREATE INDEX idx_branches_tenant ON branches (tenant_id);

ALTER TABLE branches ENABLE ROW LEVEL SECURITY;
-- PHASE-0 PLACEHOLDER POLICY (permissive dev) — tighten with auth layer.
CREATE POLICY branches_tenant_isolation ON branches
    USING (true) WITH CHECK (true);

-- ----------------------------------------------------------------------------
-- roles — per-tenant role definitions (owner, manager, cashier, waiter, ...)
-- ----------------------------------------------------------------------------
CREATE TABLE roles (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name        text        NOT NULL,
    permissions jsonb       NOT NULL DEFAULT '{}'::jsonb,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);
CREATE INDEX idx_roles_tenant ON roles (tenant_id);

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
-- PHASE-0 PLACEHOLDER POLICY (permissive dev) — tighten with auth layer.
CREATE POLICY roles_tenant_isolation ON roles
    USING (true) WITH CHECK (true);

-- ----------------------------------------------------------------------------
-- users — people who log in (owner, managers, cashiers, waiters, riders)
-- Credentials live in user_credentials, never on this table.
-- ----------------------------------------------------------------------------
CREATE TABLE users (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id    uuid        REFERENCES branches (id) ON DELETE SET NULL,
    role_id      uuid        REFERENCES roles (id) ON DELETE SET NULL,
    full_name    text        NOT NULL,
    email        text,
    phone        text,
    is_active    boolean     NOT NULL DEFAULT true,
    last_login_at timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_users_tenant ON users (tenant_id);
CREATE INDEX idx_users_branch ON users (branch_id);
-- Email is unique per tenant (the same person may exist in two tenants).
CREATE UNIQUE INDEX uq_users_tenant_email
    ON users (tenant_id, email) WHERE email IS NOT NULL;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
-- PHASE-0 PLACEHOLDER POLICY (permissive dev) — tighten with auth layer.
CREATE POLICY users_tenant_isolation ON users
    USING (true) WITH CHECK (true);

-- ----------------------------------------------------------------------------
-- user_credentials — password and till PIN, stored ONLY as hashes.
-- The plain password/PIN is never stored anywhere (Blueprint §7).
-- password_hash: argon2id/bcrypt hash from the auth layer.
-- pin_hash: hash of the short numeric PIN used for till unlock and
-- supervisor approvals (discount/refund/void).
-- ----------------------------------------------------------------------------
CREATE TABLE user_credentials (
    user_id            uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    tenant_id          uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    password_hash      text,
    pin_hash           text,
    failed_login_count integer     NOT NULL DEFAULT 0,
    locked_until       timestamptz,
    password_changed_at timestamptz,
    pin_changed_at     timestamptz,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_user_credentials_tenant ON user_credentials (tenant_id);

ALTER TABLE user_credentials ENABLE ROW LEVEL SECURITY;
-- PHASE-0 PLACEHOLDER POLICY (permissive dev) — tighten with auth layer.
CREATE POLICY user_credentials_tenant_isolation ON user_credentials
    USING (true) WITH CHECK (true);

-- ----------------------------------------------------------------------------
-- audit_log — append-only record of sensitive actions:
-- logins, discounts, refunds, voids, price changes, settings changes.
-- actor_user_id is nullable so system events can be logged too.
-- ----------------------------------------------------------------------------
CREATE TABLE audit_log (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id     uuid        REFERENCES branches (id) ON DELETE SET NULL,
    actor_user_id uuid        REFERENCES users (id) ON DELETE SET NULL,
    action        text        NOT NULL,  -- e.g. 'login', 'discount.approved', 'order.void'
    entity_type   text,                  -- e.g. 'order', 'user', 'settings'
    entity_id     text,
    details       jsonb       NOT NULL DEFAULT '{}'::jsonb,
    ip_address    inet,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_log_tenant_time ON audit_log (tenant_id, created_at DESC);
CREATE INDEX idx_audit_log_actor ON audit_log (actor_user_id);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
-- PHASE-0 PLACEHOLDER POLICY (permissive dev) — tighten with auth layer.
CREATE POLICY audit_log_tenant_isolation ON audit_log
    USING (true) WITH CHECK (true);
