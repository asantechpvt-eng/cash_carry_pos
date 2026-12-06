-- ============================================================================
-- AsanTech POS — 004: POS Till & Orders (Phase 2, module M4)
-- ============================================================================
-- Builds on 001/002/003. Adds everything the till writes and reads:
--
--   till_sessions   — one drawer session per cashier per branch; opening
--                     float, blind count at close, expected + variance
--                     (computed by the API from the billing engine's orders,
--                     never typed in by the cashier).
--   order_counters  — per (tenant, branch, trading day) sequence backing
--                     the ONE order number (Guarantee #3: the same number on
--                     till, KDS, receipt and reports — duplicates are
--                     impossible thanks to the orders unique constraint).
--   orders          — totals are stored ONLY as computed by
--                     packages/billing (the single engine); charge/tax
--                     breakdowns are snapshotted as jsonb so a receipt
--                     printed months later shows the names/rates of the day.
--   order_items     — full price/name/variant/addon snapshots: later menu
--                     edits never rewrite history.
--   order_payments  — split payments; tendered vs applied are separate
--                     columns so change is data, not arithmetic folklore.
--   order_voids     — voids (unpaid) and refunds (paid), always with a
--                     reason and the supervisor whose PIN approved them.
--   printer_settings— per-branch printer routing config (storage only;
--                     the print bridge itself is a later phase).
--
-- Standing rules honoured (same as 001–003): tenant_id + hardened RLS on
-- every table, all money integer paisa, pos_app gets plain CRUD grants.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Order number counters — one row per tenant+branch+trading day.
-- Allocation is an atomic upsert inside the order-create transaction.
-- ----------------------------------------------------------------------------
CREATE TABLE order_counters (
    tenant_id   uuid    NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id   uuid    NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    trading_day date    NOT NULL,
    last_number integer NOT NULL DEFAULT 0 CHECK (last_number >= 0),
    PRIMARY KEY (tenant_id, branch_id, trading_day)
);

ALTER TABLE order_counters ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_counters_tenant_isolation ON order_counters
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Till sessions (drawer). At most ONE open session per cashier per branch
-- is enforced by the partial unique index — a second open attempt fails
-- loudly instead of silently splitting the drawer (Guarantee #9).
-- ----------------------------------------------------------------------------
CREATE TABLE till_sessions (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id         uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    opened_by         uuid        NOT NULL REFERENCES users (id),
    status            text        NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open', 'closed')),
    opening_float_paisa integer   NOT NULL DEFAULT 0 CHECK (opening_float_paisa >= 0),
    expected_paisa    integer     CHECK (expected_paisa IS NULL OR expected_paisa >= 0),
    blind_count_paisa integer     CHECK (blind_count_paisa IS NULL OR blind_count_paisa >= 0),
    variance_paisa    integer,
    opened_at         timestamptz NOT NULL DEFAULT now(),
    closed_at         timestamptz,
    closed_by         uuid        REFERENCES users (id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE INDEX idx_till_sessions_tenant_branch ON till_sessions (tenant_id, branch_id, status);
CREATE UNIQUE INDEX uq_till_sessions_one_open_per_cashier
    ON till_sessions (tenant_id, branch_id, opened_by) WHERE status = 'open';

ALTER TABLE till_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY till_sessions_tenant_isolation ON till_sessions
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Orders. Status is the single truth (Guarantee #4): an order is open,
-- held, paid, voided or refunded — payment rows exist iff it was paid.
-- ----------------------------------------------------------------------------
CREATE TABLE orders (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id            uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    till_session_id      uuid        NOT NULL REFERENCES till_sessions (id),
    order_number         integer     NOT NULL CHECK (order_number > 0),
    trading_day          date        NOT NULL,
    type                 text        NOT NULL DEFAULT 'takeaway'
                         CHECK (type IN ('dine_in', 'takeaway')),
    table_id             uuid        REFERENCES dining_tables (id) ON DELETE SET NULL,
    status               text        NOT NULL DEFAULT 'open'
                         CHECK (status IN ('open', 'held', 'paid', 'voided', 'refunded')),
    subtotal_paisa       integer     NOT NULL CHECK (subtotal_paisa >= 0),
    discount_total_paisa integer     NOT NULL DEFAULT 0 CHECK (discount_total_paisa >= 0),
    service_total_paisa  integer     NOT NULL DEFAULT 0 CHECK (service_total_paisa >= 0),
    tax_total_paisa      integer     NOT NULL DEFAULT 0 CHECK (tax_total_paisa >= 0),
    grand_total_paisa    integer     NOT NULL CHECK (grand_total_paisa >= 0),
    service_breakdown    jsonb       NOT NULL DEFAULT '[]'::jsonb,
    tax_breakdown        jsonb       NOT NULL DEFAULT '[]'::jsonb,
    discount_rule_id     uuid        REFERENCES discount_rules (id) ON DELETE SET NULL,
    discount_reason_id   uuid        REFERENCES discount_reasons (id) ON DELETE SET NULL,
    discount_name        text,
    discount_approved_by uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_by           uuid        NOT NULL REFERENCES users (id),
    paid_at              timestamptz,
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, branch_id, trading_day, order_number),
    CHECK ((status = 'paid' OR status = 'refunded') = (paid_at IS NOT NULL))
);
CREATE INDEX idx_orders_tenant_branch_status ON orders (tenant_id, branch_id, status, created_at DESC);
CREATE INDEX idx_orders_session ON orders (till_session_id);
CREATE INDEX idx_orders_trading_day ON orders (tenant_id, trading_day);

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY orders_tenant_isolation ON orders
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Order lines — snapshots. unit_price_paisa is the ENGINE-composed unit
-- price (base/variant + addons); addons jsonb keeps the per-addon snapshot
-- [{id, name, price_paisa, qty}] so receipts and resumes stay exact.
-- ----------------------------------------------------------------------------
CREATE TABLE order_items (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    order_id          uuid        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    item_id           uuid        REFERENCES menu_items (id) ON DELETE SET NULL,
    deal_id           uuid        REFERENCES deals (id) ON DELETE SET NULL,
    name_snapshot     text        NOT NULL,
    variant_id        uuid        REFERENCES item_variants (id) ON DELETE SET NULL,
    variant_name_snapshot text,
    qty               integer     NOT NULL CHECK (qty > 0),
    unit_price_paisa  integer     NOT NULL CHECK (unit_price_paisa >= 0),
    line_discount_paisa integer   NOT NULL DEFAULT 0 CHECK (line_discount_paisa >= 0),
    line_total_paisa  integer     NOT NULL CHECK (line_total_paisa >= 0),
    tax_rate_percent  numeric(6,3) NOT NULL DEFAULT 0 CHECK (tax_rate_percent >= 0 AND tax_rate_percent <= 100),
    tax_paisa         integer     NOT NULL DEFAULT 0 CHECK (tax_paisa >= 0),
    addons            jsonb       NOT NULL DEFAULT '[]'::jsonb,
    kot_round         integer     NOT NULL DEFAULT 1 CHECK (kot_round >= 1),
    is_voided         boolean     NOT NULL DEFAULT false,
    sort_order        integer     NOT NULL DEFAULT 0,
    created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_order_items_order ON order_items (order_id, sort_order);
CREATE INDEX idx_order_items_tenant ON order_items (tenant_id);

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_items_tenant_isolation ON order_items
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Payments. amount_paisa is what was APPLIED to the bill (amounts sum to
-- the grand total); tendered_paisa is what the customer handed over; the
-- difference on cash rows is the change — stored, not recomputed later.
-- ----------------------------------------------------------------------------
CREATE TABLE order_payments (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    order_id             uuid        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    payment_method_id    uuid        REFERENCES payment_methods (id) ON DELETE SET NULL,
    method_name_snapshot text        NOT NULL,
    method_type_snapshot text        NOT NULL,
    amount_paisa         integer     NOT NULL CHECK (amount_paisa > 0),
    tendered_paisa       integer     NOT NULL CHECK (tendered_paisa > 0),
    change_paisa         integer     NOT NULL DEFAULT 0 CHECK (change_paisa >= 0),
    created_by           uuid        NOT NULL REFERENCES users (id),
    created_at           timestamptz NOT NULL DEFAULT now(),
    CHECK (tendered_paisa >= amount_paisa),
    CHECK (change_paisa = tendered_paisa - amount_paisa)
);
CREATE INDEX idx_order_payments_order ON order_payments (order_id);
CREATE INDEX idx_order_payments_tenant ON order_payments (tenant_id);

ALTER TABLE order_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_payments_tenant_isolation ON order_payments
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Voids & refunds. kind is 'void' for an unpaid order, 'refund' for a paid
-- one. approved_by is the supervisor/owner whose PIN authorised it — the
-- PIN gate lives in the API; this row is its permanent record.
-- ----------------------------------------------------------------------------
CREATE TABLE order_voids (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    order_id     uuid        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    kind         text        NOT NULL CHECK (kind IN ('void', 'refund')),
    reason_id    uuid        REFERENCES discount_reasons (id) ON DELETE SET NULL,
    reason_text  text,
    amount_paisa integer     NOT NULL CHECK (amount_paisa >= 0),
    approved_by  uuid        NOT NULL REFERENCES users (id),
    created_by   uuid        NOT NULL REFERENCES users (id),
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_order_voids_order ON order_voids (order_id);
CREATE INDEX idx_order_voids_tenant ON order_voids (tenant_id);

ALTER TABLE order_voids ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_voids_tenant_isolation ON order_voids
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Printer settings — configuration storage only in this phase (the ESC/POS
-- print bridge arrives later). branch_id NULL = the tenant-wide default.
-- ----------------------------------------------------------------------------
CREATE TABLE printer_settings (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id       uuid        REFERENCES branches (id) ON DELETE CASCADE,
    invoice_printer text,
    kot_printer     text,
    kds_routing     jsonb       NOT NULL DEFAULT '{}'::jsonb,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_printer_settings_tenant_branch
    ON printer_settings (tenant_id, (COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)));
CREATE INDEX idx_printer_settings_tenant ON printer_settings (tenant_id);

ALTER TABLE printer_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY printer_settings_tenant_isolation ON printer_settings
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on all Phase 2 tables (RLS still applies).
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  order_counters, till_sessions, orders, order_items,
  order_payments, order_voids, printer_settings
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (4, 'Phase 2: POS till — sessions, orders, payments, voids, printer settings (M4)')
ON CONFLICT (version) DO NOTHING;
