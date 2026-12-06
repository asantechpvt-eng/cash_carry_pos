-- ============================================================================
-- AsanTech POS — 160: Bakery advance / cake orders (Bakery +
-- Department Store pack, Phase B/D5, Step 1)
-- ============================================================================
-- Spec §4.5 / §5 (spec migration 151 — D1 shift spec 151 → file 150;
-- Nov 9 merge renumber 150 → 160). Advance orders are bakery-only, behind
-- feature key bakery_advance_orders, routes /bakery/advance-orders +
-- /api/bakery/advance-orders, gated by requireBakeryTenant.
--
--   bakery_advance_orders — order_no UNIQUE per tenant ('ADV-1', …
--     — the GRN-038 numbering pattern: tenant-row lock, assigned in
--     the creating transaction). customer_id (credit requires name +
--     mobile, as retail — enforced in the API, not by CHECK, so the
--     rule stays readable/testable). delivery_date, status
--     open → partial → delivered | cancelled ('partial' = an advance
--     has been collected and delivery is still pending). advance_paisa
--     is the SUM of the payments, maintained by the API (never
--     written by hand); total_paisa is the order-time total from the
--     price snapshots on the items. notes + structured nullable text
--     cake_size, cake_flavour, message_on_cake. delivered_sale_id /
--     delivered_total_paisa link the delivery sale (the sale's own
--     total may differ from total_paisa when the owner changed a
--     price after the order — the snapshot stands unless the owner
--     changes it, spec §4.5).
--   bakery_advance_order_items — product_id, qty numeric(14,3),
--     unit_price_paisa snapshot at order time + product_name snapshot
--     (the product may be renamed later; the receipt stays readable).
--   bakery_advance_payments — order_id, amount_paisa, method
--     cash|card|bank, received_by, received_at. The advance is
--     recorded ONCE as a linked ledger receipt: each payment row
--     writes exactly ONE credit_transactions row (kind 'payment',
--     NEGATIVE amount — the 039 sign convention), and the customer
--     ledger reads it. The payment row IS the receipt; there is no
--     second posting. Delivery consumes the advance in the ledger by
--     the credit-sale + balance-payment pair (see
--     lib/bakery-advance-store.ts); cancel writes nothing — the
--     advance stays as customer credit (no auto-refund, Seeds
--     precedent, spec §7 Q7 default).
--
-- NO stock reservation: advance orders do NOT reserve stock (same
-- design rule as Seeds bookings) — the delivery-day FEFO check in
-- createRetailSale is the guard. The order screen says so.
--
-- Standing rules honoured: tenant_id + RLS with the hardened policy
-- shape from 002; quantities numeric(14,3); money integer paisa.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Advance orders
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_advance_orders (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    order_no              text        NOT NULL,
    customer_id           uuid        NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
    delivery_date         date        NOT NULL,
    status                text        NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'partial', 'delivered', 'cancelled')),
    advance_paisa         bigint      NOT NULL DEFAULT 0 CHECK (advance_paisa >= 0),
    total_paisa           bigint      NOT NULL CHECK (total_paisa > 0),
    notes                 text,
    cake_size             text,
    cake_flavour          text,
    message_on_cake       text,
    delivered_sale_id     uuid        REFERENCES retail_sales (id) ON DELETE SET NULL,
    delivered_total_paisa bigint      CHECK (delivered_total_paisa IS NULL OR delivered_total_paisa >= 0),
    created_by            uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, order_no)
);
CREATE INDEX IF NOT EXISTS idx_bakery_advance_orders_tenant_status
    ON bakery_advance_orders (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bakery_advance_orders_customer
    ON bakery_advance_orders (tenant_id, customer_id);

ALTER TABLE bakery_advance_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_advance_orders_tenant_isolation ON bakery_advance_orders;
CREATE POLICY bakery_advance_orders_tenant_isolation ON bakery_advance_orders
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_advance_orders TO pos_app;

-- ----------------------------------------------------------------------------
-- Order items (price snapshot at order time)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_advance_order_items (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    order_id         uuid        NOT NULL REFERENCES bakery_advance_orders (id) ON DELETE CASCADE,
    product_id       uuid        NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    product_name     text        NOT NULL,
    qty              numeric(14,3) NOT NULL CHECK (qty > 0),
    unit_price_paisa bigint      NOT NULL CHECK (unit_price_paisa >= 0),
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bakery_advance_order_items_order
    ON bakery_advance_order_items (tenant_id, order_id);

ALTER TABLE bakery_advance_order_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_advance_order_items_tenant_isolation ON bakery_advance_order_items;
CREATE POLICY bakery_advance_order_items_tenant_isolation ON bakery_advance_order_items
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_advance_order_items TO pos_app;

-- ----------------------------------------------------------------------------
-- Advance payments (each row posts exactly once to the ledger)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_advance_payments (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    order_id      uuid        NOT NULL REFERENCES bakery_advance_orders (id) ON DELETE CASCADE,
    amount_paisa  bigint      NOT NULL CHECK (amount_paisa > 0),
    method        text        NOT NULL CHECK (method IN ('cash', 'card', 'bank')),
    received_by   uuid        REFERENCES users (id) ON DELETE SET NULL,
    received_at   timestamptz NOT NULL DEFAULT now(),
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bakery_advance_payments_order
    ON bakery_advance_payments (tenant_id, order_id);

ALTER TABLE bakery_advance_payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_advance_payments_tenant_isolation ON bakery_advance_payments;
CREATE POLICY bakery_advance_payments_tenant_isolation ON bakery_advance_payments
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_advance_payments TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (160, 'Bakery advance / cake orders (Bakery + Department Store pack Phase B/D5): bakery_advance_orders (ADV-n per tenant, open → partial → delivered | cancelled, advance/total in paisa, cake size/flavour/message, delivered sale link) + bakery_advance_order_items (qty + unit-price snapshot at order time) + bakery_advance_payments (cash|card|bank, each row posts exactly once to credit_transactions as a negative payment); RLS tenant-isolation on all three; no stock reservation (delivery-day FEFO check is the guard)')
ON CONFLICT (version) DO NOTHING;
