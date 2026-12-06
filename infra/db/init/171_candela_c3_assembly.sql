-- ============================================================================
-- AsanTech POS — 171: Candela C3 assembly + opening stock + alternate barcodes
-- (Nov 2026)
-- ============================================================================
-- Builds on 001–170. The three Product Definition tabs Candela carries
-- that C2 left open (audit Nov 19, batch C3):
--
--   Product Assembly (BOM): a finished product (C2's product_type =
--     'assembly' flag) is defined as components + quantities.
--     retail_product_bom holds the definition; retail_assemblies /
--     retail_assembly_lines / retail_assembly_allocations hold each
--     assemble / unassemble event. Assemble consumes components FEFO
--     (same as the sale transaction) and produces a batch of the
--     finished product whose cost is the roll-up of the components
--     actually consumed; Unassemble is the exact reversal (the
--     allocations table records WHICH batch each component came from,
--     so the restore is exact, not an average).
--   Opening Stock: a dedicated entry separate from GRN.
--     retail_opening_stock (+ lines) is created AND applied in one
--     transaction — the record IS the audit trail. Batches merge by
--     the GRN rule (same product + batch_no + expiry sums qty, takes
--     the latest cost). batch_no defaults to 'OPENING'.
--   Nested / Alternate Barcodes: product_units already carry their
--     own barcodes (nested unit barcodes, 036); product_barcodes adds
--     the dedicated alternate-barcode list per product. Cross-table
--     collisions (products.barcode, product_units.barcode) are
--     enforced in the app — Postgres has no cross-table unique
--     constraint.
--
-- Numbering: ASM-<n> / OPEN-<n> use the same per-tenant MAX()+1
-- pattern as GRN numbering, under the tenant row lock in the store
-- functions. No backfill: all tables start empty.
-- No RLS change (same hardened policy shape as 002 on every table).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- BOM definition — one row per component of an assembly product.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS retail_product_bom (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    product_id            uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    component_product_id  uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    qty                   numeric(14,3) NOT NULL CHECK (qty > 0),
    sort_order            integer NOT NULL DEFAULT 0,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, product_id, component_product_id),
    CHECK (product_id <> component_product_id)
);
CREATE INDEX IF NOT EXISTS idx_retail_product_bom_product
    ON retail_product_bom (tenant_id, product_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_retail_product_bom_component
    ON retail_product_bom (tenant_id, component_product_id);
ALTER TABLE retail_product_bom ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_product_bom_tenant_isolation ON retail_product_bom;
CREATE POLICY retail_product_bom_tenant_isolation ON retail_product_bom
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Alternate barcodes — extra scannable codes per product.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS product_barcodes (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    product_id  uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    barcode     text NOT NULL,
    label       text,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, barcode)
);
CREATE INDEX IF NOT EXISTS idx_product_barcodes_product
    ON product_barcodes (tenant_id, product_id);
ALTER TABLE product_barcodes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS product_barcodes_tenant_isolation ON product_barcodes;
CREATE POLICY product_barcodes_tenant_isolation ON product_barcodes
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Assemblies — one header per assemble event.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS retail_assemblies (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    assembly_no       text NOT NULL,
    product_id        uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    qty               numeric(14,3) NOT NULL CHECK (qty > 0),
    unit_cost_paisa   bigint NOT NULL CHECK (unit_cost_paisa >= 0),
    total_cost_paisa  bigint NOT NULL CHECK (total_cost_paisa >= 0),
    produced_batch_id uuid REFERENCES stock_batches (id) ON DELETE SET NULL,
    status            text NOT NULL DEFAULT 'completed'
                      CHECK (status IN ('completed', 'reversed')),
    note              text,
    created_by        uuid NOT NULL REFERENCES users (id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    reversed_by       uuid REFERENCES users (id),
    reversed_at       timestamptz,
    UNIQUE (tenant_id, assembly_no)
);
CREATE INDEX IF NOT EXISTS idx_retail_assemblies_tenant
    ON retail_assemblies (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_retail_assemblies_product
    ON retail_assemblies (tenant_id, product_id);
ALTER TABLE retail_assemblies ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_assemblies_tenant_isolation ON retail_assemblies;
CREATE POLICY retail_assemblies_tenant_isolation ON retail_assemblies
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS retail_assembly_lines (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    assembly_id          uuid NOT NULL REFERENCES retail_assemblies (id) ON DELETE CASCADE,
    component_product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    qty                  numeric(14,3) NOT NULL CHECK (qty > 0),
    unit_cost_paisa      bigint NOT NULL CHECK (unit_cost_paisa >= 0),
    cost_paisa           bigint NOT NULL CHECK (cost_paisa >= 0),
    created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_retail_assembly_lines_assembly
    ON retail_assembly_lines (assembly_id);
ALTER TABLE retail_assembly_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_assembly_lines_tenant_isolation ON retail_assembly_lines;
CREATE POLICY retail_assembly_lines_tenant_isolation ON retail_assembly_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS retail_assembly_allocations (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    assembly_id          uuid NOT NULL REFERENCES retail_assemblies (id) ON DELETE CASCADE,
    component_product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    batch_id             uuid NOT NULL REFERENCES stock_batches (id) ON DELETE RESTRICT,
    qty                  numeric(14,3) NOT NULL CHECK (qty > 0),
    cost_paisa           bigint NOT NULL CHECK (cost_paisa >= 0),
    created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_retail_assembly_allocations_assembly
    ON retail_assembly_allocations (assembly_id);
ALTER TABLE retail_assembly_allocations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_assembly_allocations_tenant_isolation ON retail_assembly_allocations;
CREATE POLICY retail_assembly_allocations_tenant_isolation ON retail_assembly_allocations
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Opening stock — one header + lines per opening entry. Created and
-- applied in a single transaction; the record is the audit trail.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS retail_opening_stock (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    reference   text NOT NULL,
    note        text,
    created_by  uuid NOT NULL REFERENCES users (id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, reference)
);
CREATE INDEX IF NOT EXISTS idx_retail_opening_stock_tenant
    ON retail_opening_stock (tenant_id, created_at DESC);
ALTER TABLE retail_opening_stock ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_opening_stock_tenant_isolation ON retail_opening_stock;
CREATE POLICY retail_opening_stock_tenant_isolation ON retail_opening_stock
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS retail_opening_stock_lines (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    opening_id  uuid NOT NULL REFERENCES retail_opening_stock (id) ON DELETE CASCADE,
    product_id  uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    qty         numeric(14,3) NOT NULL CHECK (qty > 0),
    cost_paisa  bigint NOT NULL CHECK (cost_paisa >= 0),
    batch_no    text NOT NULL DEFAULT 'OPENING',
    expiry_date date,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_retail_opening_stock_lines_opening
    ON retail_opening_stock_lines (opening_id);
ALTER TABLE retail_opening_stock_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_opening_stock_lines_tenant_isolation ON retail_opening_stock_lines;
CREATE POLICY retail_opening_stock_lines_tenant_isolation ON retail_opening_stock_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  retail_product_bom, product_barcodes,
  retail_assemblies, retail_assembly_lines, retail_assembly_allocations,
  retail_opening_stock, retail_opening_stock_lines
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (171, 'Candela C3 assembly + opening stock + alternate barcodes: retail_product_bom (BOM definition, product <> component), product_barcodes (alternate barcodes, unique per tenant), retail_assemblies + retail_assembly_lines + retail_assembly_allocations (assemble events with exact FEFO reversal record), retail_opening_stock + retail_opening_stock_lines (dedicated opening entry, applied to stock_batches by the GRN merge rule) — all RLS tenant-isolated')
ON CONFLICT (version) DO NOTHING;
