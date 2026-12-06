-- ============================================================================
-- AsanTech POS — 168: Phase 4 (complete stock + store solution)
--   per-branch price overrides · department tills · role/permission matrix
-- ============================================================================
-- Owner order 10 Nov 2026 ~04:38 PKT: resolve the three Phase 4 items BY
-- RESEARCH with sensible defaults as settings. Research notes:
-- hidden_files/bakery-department-store/complete-store-phase4/
-- research-notes-nov10.md
--
-- 1. Per-branch pricing (central-only by default). One new table
--    retail_branch_prices, mirroring retail_customer_prices (139) in
--    shape: tenant × branch × product × unit, unit NULL = base unit,
--    same partial unique index for the base-unit row, same
--    tenant_isolation RLS policy, same pos_app grant (139's grant was
--    missing until 153 — this table grants on creation, never again).
--    Unlike the customer table it carries TWO prices (retail +
--    wholesale, each nullable): a branch price list mirrors the
--    central list, so a branch may override just one side. A missing
--    side falls back to the central price for that side. Resolution
--    order in the sale transaction and the counter preview is
--    customer override → branch override → catalog → quantity tier.
-- 2. Department tills (reporting groups by default). departments gains a
--    nullable counter_no: a department bound to a counter sells ONLY its
--    own products at that counter. One counter belongs to at most one
--    department per branch (a chain-wide department binds its counter
--    number at every branch).
-- 3. Roles (full access by default). One new table
--    retail_role_permissions: tenant × role × module → allowed. NO ROW
--    means allowed; the owner role is never restricted (the server
--    ignores the matrix for owners). The master switches live in
--    tenant_settings, all default false, so today's behaviour is
--    byte-identical until the owner turns a feature on in Settings.
--
-- NUMBERING (overnight merge, Nov 2026): renumbered to 168 in merge
-- order — karkhana 163, P1 164, Phase 2 165, Phase 3 166,
-- Phase 1 167, Phase 4 168 (live max was 162; karkhana, P1 and
-- Phase 2 all claimed 163 and P1/Phase 3/Phase 4 all claimed 164
-- in their own branches).
--
-- Idempotent: CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS /
-- DROP POLICY IF EXISTS / ON CONFLICT DO NOTHING, like every migration.
-- ============================================================================

--- 1. Phase 4 master switches on tenant_settings (all OFF by default).
ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_branch_pricing_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS retail_department_tills_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS retail_roles_enabled boolean NOT NULL DEFAULT false;

--- 2. Per-branch price overrides. The table mirrors
--    retail_customer_prices (139) in shape — tenant × branch ×
--    product × unit, unit NULL = base unit, same partial unique
--    index for the base-unit row, same tenant_isolation RLS policy,
--    same pos_app grant (139's grant was missing until 153 — this
--    table grants on creation, never again) — but with TWO price
--    columns, not one: a branch price list mirrors the central list
--    (a retail price AND a wholesale price per item). Each is
--    nullable, so a branch may override just the retail price, just
--    the wholesale price, or both; a missing side falls back to the
--    central price for that side. At least one side must be set.
CREATE TABLE IF NOT EXISTS retail_branch_prices (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id             uuid NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    product_id            uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    unit_id               uuid REFERENCES product_units (id) ON DELETE CASCADE,
    retail_price_paisa    bigint CHECK (retail_price_paisa >= 0),
    wholesale_price_paisa bigint CHECK (wholesale_price_paisa >= 0),
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, branch_id, product_id, unit_id),
    CHECK (retail_price_paisa IS NOT NULL OR wholesale_price_paisa IS NOT NULL)
);
-- The UNIQUE above treats NULL unit_id as distinct in Postgres, so
-- one extra partial unique index pins "one base-unit price per
-- branch × product" (unit_id IS NULL rows) — same as 139.
CREATE UNIQUE INDEX IF NOT EXISTS idx_retail_branch_prices_base_unique
    ON retail_branch_prices (tenant_id, branch_id, product_id)
    WHERE unit_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_retail_branch_prices_branch
    ON retail_branch_prices (tenant_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_retail_branch_prices_product
    ON retail_branch_prices (tenant_id, product_id);

ALTER TABLE retail_branch_prices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_branch_prices_tenant_isolation ON retail_branch_prices;
CREATE POLICY retail_branch_prices_tenant_isolation ON retail_branch_prices
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON retail_branch_prices TO pos_app;

--- 3. Department tills: counter_no on departments.
ALTER TABLE departments
    ADD COLUMN IF NOT EXISTS counter_no integer CHECK (counter_no >= 1);
-- One counter belongs to at most one department per branch. A
-- chain-wide department (branch_id NULL) binds that counter number
-- at EVERY branch; a branch-specific department overrides it at its
-- own branch (the sale lookup orders branch-specific first, so the
-- binding is deterministic). Two indexes: the first pins one
-- department per (tenant, branch, counter); the second pins one
-- chain-wide department per (tenant, counter) — Postgres treats NULL
-- branch_id as distinct in the first, so the second is the real
-- guard for chain-wide rows. NULL counter_no rows are excluded from
-- both, so unbound departments are unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS uq_departments_tenant_branch_counter_no
    ON departments (tenant_id, branch_id, counter_no)
    WHERE counter_no IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_departments_tenant_chainwide_counter_no
    ON departments (tenant_id, counter_no)
    WHERE counter_no IS NOT NULL AND branch_id IS NULL;

--- 4. Role / permission matrix.
CREATE TABLE IF NOT EXISTS retail_role_permissions (
    tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    role       text NOT NULL,
    module     text NOT NULL,
    allowed    boolean NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, role, module)
);
CREATE INDEX IF NOT EXISTS idx_retail_role_permissions_role
    ON retail_role_permissions (tenant_id, role);

ALTER TABLE retail_role_permissions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_role_permissions_tenant_isolation ON retail_role_permissions;
CREATE POLICY retail_role_permissions_tenant_isolation ON retail_role_permissions
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON retail_role_permissions TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (168, 'Phase 4 (complete stock + store): tenant_settings gains retail_branch_pricing_enabled, retail_department_tills_enabled, retail_roles_enabled (all default false); retail_branch_prices per-branch price overrides (tenant/branch/product/unit, retail + wholesale, RLS tenant-isolated, pos_app granted); departments.counter_no for department tills (one counter per department per branch); retail_role_permissions role × module matrix (no row = allowed; owner never restricted)')
ON CONFLICT (version) DO NOTHING;
