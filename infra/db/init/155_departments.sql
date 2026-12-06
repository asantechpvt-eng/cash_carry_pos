-- ============================================================================
-- AsanTech POS — 155: Departments (Bakery + Department Store pack,
-- Phase B/D1, Step 2)
-- ============================================================================
-- Builds on 001–154. Departments are a REPORTING + counter-organisation
-- dimension — NOT separate tills (spec §3.2, §7 Q4 default): a
-- department's sales happen at any counter and are reported by
-- department. One shared base serves both new types (a bakery uses
-- Bread / Cakes / Rusk / Biscuits; a department store uses Grocery /
-- Garments / Electronics / Home, …); plain retail never sees the
-- module — the `departments` feature key is forced OFF for retail by
-- the business-type gate (lib/business-type.ts), and the departments
-- API gates on requireFeature("departments").
--
--   departments — tenant-owned, optionally branch-scoped:
--     branch_id NULL = chain-wide department (e.g. Grocery exists
--       in every branch); a branch-specific row overrides it.
--     name, code (short label, optional), manager_user_id (NULL =
--       no manager assigned), is_active.
--     UNIQUE (tenant_id, branch_id, name) for branch-scoped rows,
--       plus a PARTIAL unique index for the NULL-branch (chain-wide)
--       rows — a plain UNIQUE treats NULLs as distinct in Postgres,
--       so without the partial index two chain-wide "Grocery" rows
--       could coexist.
--   products.department_id — NULL = "General" (shown under General
--     on the counter + products list). category (free text) stays as
--     the fallback label; the counter/catalog filter uses department
--     when set. ON DELETE SET NULL: deleting a department never
--     deletes products — they fall back to General.
--   retail_sale_items.department_id — denormalised snapshot at sale
--     time, so per-department sales/P&L never depends on a product
--     being re-categorised later. ON DELETE SET NULL for the same
--     reason; the sale row keeps its money either way.
--
-- Standing rules honoured (same as 001–041):
--   * tenant_id + RLS with the hardened policy shape from 002.
--   * No backfill: every existing product has department_id NULL and
--     reads as General — retail behaviour is unchanged by this
--     migration alone.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Departments — chain-wide (branch_id NULL) or branch-specific.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS departments (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id        uuid        REFERENCES branches (id) ON DELETE CASCADE,
    name             text        NOT NULL,
    code             text,
    manager_user_id  uuid        REFERENCES users (id) ON DELETE SET NULL,
    is_active        boolean     NOT NULL DEFAULT true,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, branch_id, name)
);
-- NULL branch_id rows are chain-wide: one "Grocery" per tenant, not
-- one per (tenant, NULL) — Postgres treats NULLs as distinct in a
-- plain UNIQUE, so the partial index below is the real guard.
CREATE UNIQUE INDEX IF NOT EXISTS uq_departments_tenant_chainwide_name
    ON departments (tenant_id, name) WHERE branch_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_departments_tenant_branch
    ON departments (tenant_id, branch_id, is_active);
CREATE INDEX IF NOT EXISTS idx_departments_tenant_manager
    ON departments (tenant_id, manager_user_id) WHERE manager_user_id IS NOT NULL;

ALTER TABLE departments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS departments_tenant_isolation ON departments;
CREATE POLICY departments_tenant_isolation ON departments
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON departments TO pos_app;

-- ----------------------------------------------------------------------------
-- Products gain their department link (NULL = General).
-- ----------------------------------------------------------------------------
ALTER TABLE products
    ADD COLUMN IF NOT EXISTS department_id uuid
        REFERENCES departments (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_products_tenant_department
    ON products (tenant_id, department_id);

-- ----------------------------------------------------------------------------
-- Sale items snapshot the department at sale time.
-- ----------------------------------------------------------------------------
ALTER TABLE retail_sale_items
    ADD COLUMN IF NOT EXISTS department_id uuid
        REFERENCES departments (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_retail_sale_items_department
    ON retail_sale_items (tenant_id, department_id);

INSERT INTO _meta.schema_version (version, description)
VALUES (155, 'Departments (Bakery + Department Store pack Phase B/D1): departments table (tenant_id, branch_id NULL = chain-wide, name, code, manager_user_id, is_active; UNIQUE (tenant_id, branch_id, name) + partial unique index for chain-wide rows); products.department_id NULL = General; retail_sale_items.department_id sale-time snapshot — all RLS tenant-isolated; no backfill, existing products read as General')
ON CONFLICT (version) DO NOTHING;
