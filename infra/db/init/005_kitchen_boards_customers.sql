-- ============================================================================
-- AsanTech POS — 005: Kitchen (KDS), Boards & Customers (Phase 3, M5 + M6)
-- ============================================================================
-- Builds on 001–004. Adds:
--
--   kitchen_stations — per-branch kitchen stations (Grill, Bar, Tandoor…).
--                      Exactly one station per branch may be the default
--                      (partial unique index); the routing ladder in
--                      lib/kot.ts guarantees every order line lands on
--                      exactly one station — an unrouted ticket (the NOSH
--                      failure, where a till order never reached the KDS)
--                      is impossible by construction.
--   category_stations— (branch, category) -> station routing. Categories
--                      are tenant-wide while stations are per-branch, so
--                      routing is a join table, not a column on the
--                      category. Sub-categories inherit their parent's
--                      routing in the resolver when they have none.
--   kot_tickets      — one ticket per (order, station, round). Created in
--   kot_ticket_items   the SAME transaction as the order / KOT round —
--                      never fire-and-forget. Status flow:
--                      new -> acknowledged -> preparing -> ready -> served,
--                      plus cancelled (order voided / cart rewritten).
--                      acknowledged_by/at is the kitchen's receipt proof
--                      (Guarantee #7).
--   customers        — ONE customer database for till + back office
--                      (Guarantee #8). phone_normalized stores digits in
--                      international form (92…) so 03xx / 923xx / +92 3xx
--                      are the same person; a partial unique index makes
--                      duplicates impossible among live records, and
--                      merged_into_id is the merge tool's paper trail.
--   orders.customer_id / rider_user_id — the till attaches the shared
--                      customer record; the board assigns a rider (the
--                      full delivery module is Phase 6).
--   tenant_settings.kds_stale_minutes — staleness threshold for tickets.
--
-- Standing rules honoured (same as 001–004): tenant_id + hardened RLS on
-- every new table, all money integer paisa, pos_app gets plain CRUD.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Kitchen stations
-- ----------------------------------------------------------------------------
CREATE TABLE kitchen_stations (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id  uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    is_default boolean     NOT NULL DEFAULT false,
    is_active  boolean     NOT NULL DEFAULT true,
    sort_order integer     NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_kitchen_stations_tenant_branch ON kitchen_stations (tenant_id, branch_id, sort_order);
CREATE UNIQUE INDEX uq_kitchen_stations_one_default
    ON kitchen_stations (tenant_id, branch_id) WHERE is_default = true;

ALTER TABLE kitchen_stations ENABLE ROW LEVEL SECURITY;
CREATE POLICY kitchen_stations_tenant_isolation ON kitchen_stations
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Category -> station routing, per branch.
-- ----------------------------------------------------------------------------
CREATE TABLE category_stations (
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id   uuid NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    category_id uuid NOT NULL REFERENCES menu_categories (id) ON DELETE CASCADE,
    station_id  uuid NOT NULL REFERENCES kitchen_stations (id) ON DELETE CASCADE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, branch_id, category_id)
);
CREATE INDEX idx_category_stations_station ON category_stations (station_id);

ALTER TABLE category_stations ENABLE ROW LEVEL SECURITY;
CREATE POLICY category_stations_tenant_isolation ON category_stations
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- KOT tickets. One row per (order, station, round); lines in
-- kot_ticket_items. Timestamps trace the whole kitchen flow.
-- ----------------------------------------------------------------------------
CREATE TABLE kot_tickets (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id       uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    order_id        uuid        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    station_id      uuid        NOT NULL REFERENCES kitchen_stations (id) ON DELETE CASCADE,
    kot_round       integer     NOT NULL CHECK (kot_round >= 1),
    status          text        NOT NULL DEFAULT 'new'
                    CHECK (status IN ('new', 'acknowledged', 'preparing', 'ready', 'served', 'cancelled')),
    acknowledged_by uuid        REFERENCES users (id) ON DELETE SET NULL,
    acknowledged_at timestamptz,
    ready_at        timestamptz,
    served_at       timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (order_id, station_id, kot_round),
    CHECK (status IN ('new', 'cancelled') OR acknowledged_at IS NOT NULL)
);
CREATE INDEX idx_kot_tickets_tenant_branch_status ON kot_tickets (tenant_id, branch_id, status, created_at);
CREATE INDEX idx_kot_tickets_order ON kot_tickets (order_id);
CREATE INDEX idx_kot_tickets_station ON kot_tickets (station_id, status, created_at);

ALTER TABLE kot_tickets ENABLE ROW LEVEL SECURITY;
CREATE POLICY kot_tickets_tenant_isolation ON kot_tickets
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE kot_ticket_items (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid    NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    ticket_id     uuid    NOT NULL REFERENCES kot_tickets (id) ON DELETE CASCADE,
    order_item_id uuid    NOT NULL REFERENCES order_items (id) ON DELETE CASCADE,
    qty           integer NOT NULL CHECK (qty > 0),
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (ticket_id, order_item_id)
);
CREATE INDEX idx_kot_ticket_items_ticket ON kot_ticket_items (ticket_id);
CREATE INDEX idx_kot_ticket_items_tenant ON kot_ticket_items (tenant_id);

ALTER TABLE kot_ticket_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY kot_ticket_items_tenant_isolation ON kot_ticket_items
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Customers — one shared database (till + back office).
-- phone is stored as typed; phone_normalized is digits-only international
-- form computed by the API (see lib/customers.ts): 0300 1234567, 92300…,
-- +92 300 … all normalize to 923001234567.
-- ----------------------------------------------------------------------------
CREATE TABLE customers (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name             text        NOT NULL,
    phone            text        NOT NULL,
    phone_normalized text        NOT NULL,
    phone2           text,
    email            text,
    address          text,
    notes            text,
    merged_into_id   uuid        REFERENCES customers (id) ON DELETE SET NULL,
    is_active        boolean     NOT NULL DEFAULT true,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
-- Duplicates impossible among live (unmerged) records.
CREATE UNIQUE INDEX uq_customers_tenant_phone
    ON customers (tenant_id, phone_normalized) WHERE merged_into_id IS NULL;
CREATE INDEX idx_customers_tenant_name ON customers (tenant_id, lower(name));
CREATE INDEX idx_customers_tenant_phone ON customers (tenant_id, phone_normalized);

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
CREATE POLICY customers_tenant_isolation ON customers
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Orders gain their customer + rider (existing policies already cover the
-- orders table; these are plain columns).
-- ----------------------------------------------------------------------------
ALTER TABLE orders
    ADD COLUMN customer_id   uuid REFERENCES customers (id) ON DELETE SET NULL,
    ADD COLUMN rider_user_id uuid REFERENCES users (id) ON DELETE SET NULL;
CREATE INDEX idx_orders_customer ON orders (customer_id) WHERE customer_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- KDS staleness threshold (minutes). A ticket older than this and not yet
-- ready is stale — the KDS paints it red (Guarantee #7).
-- ----------------------------------------------------------------------------
ALTER TABLE tenant_settings
    ADD COLUMN kds_stale_minutes integer NOT NULL DEFAULT 10
    CHECK (kds_stale_minutes >= 1 AND kds_stale_minutes <= 240);

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on all Phase 3 tables (RLS still applies).
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  kitchen_stations, category_stations, kot_tickets, kot_ticket_items, customers
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (5, 'Phase 3: kitchen stations + KOT tickets (M5), boards + customers (M6)')
ON CONFLICT (version) DO NOTHING;
