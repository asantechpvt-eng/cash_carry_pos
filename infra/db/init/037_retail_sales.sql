-- ============================================================================
-- AsanTech POS — 037: Retail sales (Retail POS C1, counter step)
-- ============================================================================
-- Builds on 001–036. Assumes 036 (products / product_units /
-- stock_batches) exists — this migration does NOT recreate it.
--
-- Retail sales live in NEW tables, deliberately NOT in the restaurant
-- `orders` tables: orders are tied to tables, KDS tickets, order types
-- and till sessions, none of which a shop counter has. A retail sale is
-- a single completed (or voided) counter transaction:
--
--   retail_sales        — header: tenant, branch, counter number,
--                         cashier, optional customer, status, payment
--                         method, rate type, and the money totals.
--   retail_sale_items   — one row per sold line: product, optional
--                         sellable unit, quantity, the SERVER-resolved
--                         unit price and the line total.
--   retail_sale_batches — the FEFO record: which stock batches each
--                         line's base quantity was deducted from, and
--                         how much came out of each batch.
--
-- Standing rules honoured (same as 001–036):
--   * tenant_id + RLS with the hardened policy shape from 002:
--       tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
--   * All money is integer paisa (bigint, as in 036). Totals are
--     computed SERVER-side from product / unit prices — the client
--     never supplies a total that is trusted.
--   * Quantities are numeric: weighted goods (kg) sell fractionally.
--     Quantities recorded in retail_sale_batches are in the product's
--     BASE unit (line qty × the unit's factor_to_base).
--   * Stock never goes negative: stock_batches.qty_on_hand already
--     carries CHECK (qty_on_hand >= 0) from 036, and the API checks
--     total availability before deducting, inside the same
--     transaction, in FEFO order.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Retail sales — the counter transaction header.
-- ----------------------------------------------------------------------------
CREATE TABLE retail_sales (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id       uuid        NOT NULL REFERENCES branches (id) ON DELETE RESTRICT,
    counter_no      integer     NOT NULL DEFAULT 1 CHECK (counter_no > 0),
    cashier_user_id uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    customer_id     uuid        REFERENCES customers (id) ON DELETE SET NULL,
    status          text        NOT NULL DEFAULT 'completed'
                                CHECK (status IN ('completed', 'void')),
    payment_method  text        NOT NULL
                                CHECK (payment_method IN ('cash', 'card', 'split')),
    rate_type       text        NOT NULL DEFAULT 'retail'
                                CHECK (rate_type IN ('retail', 'wholesale')),
    subtotal_paisa  bigint      NOT NULL CHECK (subtotal_paisa >= 0),
    discount_paisa  bigint      NOT NULL DEFAULT 0 CHECK (discount_paisa >= 0),
    total_paisa     bigint      NOT NULL CHECK (total_paisa >= 0),
    given_paisa     bigint      NOT NULL DEFAULT 0 CHECK (given_paisa >= 0),
    change_paisa    bigint      NOT NULL DEFAULT 0 CHECK (change_paisa >= 0),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    CHECK (discount_paisa <= subtotal_paisa),
    CHECK (total_paisa = subtotal_paisa - discount_paisa)
);
CREATE INDEX idx_retail_sales_tenant ON retail_sales (tenant_id);
CREATE INDEX idx_retail_sales_tenant_created ON retail_sales (tenant_id, created_at DESC);
CREATE INDEX idx_retail_sales_tenant_branch_counter
    ON retail_sales (tenant_id, branch_id, counter_no, created_at DESC);
CREATE INDEX idx_retail_sales_customer
    ON retail_sales (customer_id) WHERE customer_id IS NOT NULL;

ALTER TABLE retail_sales ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_sales_tenant_isolation ON retail_sales
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Retail sale items — one row per sold line.
-- ----------------------------------------------------------------------------
CREATE TABLE retail_sale_items (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    sale_id          uuid        NOT NULL REFERENCES retail_sales (id) ON DELETE CASCADE,
    product_id       uuid        NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    unit_id          uuid        REFERENCES product_units (id) ON DELETE SET NULL,
    product_name     text        NOT NULL,
    unit_name        text,
    qty              numeric(14,3) NOT NULL CHECK (qty > 0),
    factor_to_base   numeric(14,4) NOT NULL DEFAULT 1 CHECK (factor_to_base > 0),
    base_qty         numeric(14,3) NOT NULL CHECK (base_qty > 0),
    unit_price_paisa bigint      NOT NULL CHECK (unit_price_paisa >= 0),
    line_total_paisa bigint      NOT NULL CHECK (line_total_paisa >= 0),
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_sale_items_tenant ON retail_sale_items (tenant_id);
CREATE INDEX idx_retail_sale_items_sale ON retail_sale_items (sale_id);
CREATE INDEX idx_retail_sale_items_product ON retail_sale_items (product_id);

ALTER TABLE retail_sale_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_sale_items_tenant_isolation ON retail_sale_items
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Retail sale batches — FEFO deduction record (quantities in base units).
-- ----------------------------------------------------------------------------
CREATE TABLE retail_sale_batches (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    sale_item_id uuid        NOT NULL REFERENCES retail_sale_items (id) ON DELETE CASCADE,
    batch_id     uuid        NOT NULL REFERENCES stock_batches (id) ON DELETE RESTRICT,
    qty          numeric(14,3) NOT NULL CHECK (qty > 0),
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_sale_batches_tenant ON retail_sale_batches (tenant_id);
CREATE INDEX idx_retail_sale_batches_item ON retail_sale_batches (sale_item_id);
CREATE INDEX idx_retail_sale_batches_batch ON retail_sale_batches (batch_id);

ALTER TABLE retail_sale_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_sale_batches_tenant_isolation ON retail_sale_batches
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on the new tables (RLS still applies).
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  retail_sales, retail_sale_items, retail_sale_batches
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (37, 'Retail sales (Retail POS C1 counter): retail_sales (branch, counter_no, cashier, optional customer, completed/void, cash/card/split, retail/wholesale rate, integer-paisa subtotal/discount/total/given/change), retail_sale_items (product/unit, qty, server-resolved unit price, line total, base qty), retail_sale_batches (FEFO deduction record in base units) — all RLS tenant-isolated; restaurant orders untouched; assumes 036 products/product_units/stock_batches')
ON CONFLICT (version) DO NOTHING;
