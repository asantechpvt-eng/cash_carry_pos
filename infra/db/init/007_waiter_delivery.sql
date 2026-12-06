-- ============================================================================
-- AsanTech POS — 007: Waiter order taking & delivery (Phase 6, M8 + M9)
-- ============================================================================
-- Builds on 001–006. Two new order flows join the till's single order
-- pipeline — same orders table, same billing engine, same KOT tickets:
--
--   M8 Waiter: a waiter order IS a normal dine-in order (table_id set,
--   created_by = the waiter) attached to the branch's open till session;
--   payment still happens at the cashier till. `bill_requested` is the
--   flag the waiter raises when the table asks for the bill — the board
--   and the till both surface it.
--
--   M9 Delivery: orders.type gains 'delivery'. A delivery order snapshots
--   the customer's address onto the order itself (later customer edits
--   never rewrite a dispatched order) and snapshots the delivery fee the
--   engine charged (orders.delivery_fee_paisa — the fee is an engine
--   input, so the grand total remains the engine's single truth).
--
--   delivery_assignments — the delivery lifecycle, separate from payment:
--   assigned -> picked_up -> delivered (or 'returned' when the order is
--   handed back / taken away before pickup). One ACTIVE assignment per
--   order is enforced by a partial unique index.
--
--   rider_settlements — the immutable daily snapshot a supervisor writes
--   when a rider's day is settled (PIN-gated in the API, like refunds):
--   delivered count, COD cash the rider collected, fees earned at the
--   tenant's per-order rider fee, and net payable to the house
--   (cash - fees; negative means the house pays the rider). The UNIQUE
--   (tenant, branch, rider, day) constraint makes a double settle
--   physically impossible — settled days never change.
--
--   tenant_settings.delivery_fee_paisa — what the customer pays per
--   delivery order. tenant_settings.rider_fee_paisa — what the rider
--   earns per delivered order.
--
-- Standing rules honoured (same as 001–006): tenant_id + hardened RLS on
-- every new table, all money integer paisa, pos_app gets plain CRUD
-- grants, orders/tenant_settings keep their existing policies.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Delivery becomes a first-class order type. The 004 CHECK was created
-- inline (auto-named); drop whatever it is called, then re-add with the
-- full list under a stable name.
-- ----------------------------------------------------------------------------
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
   WHERE conrelid = 'orders'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%dine_in%'
     AND pg_get_constraintdef(oid) LIKE '%takeaway%';
  IF c IS NOT NULL THEN
    EXECUTE format('ALTER TABLE orders DROP CONSTRAINT %I', c);
  END IF;
END $$;
ALTER TABLE orders ADD CONSTRAINT orders_type_check
    CHECK (type IN ('dine_in', 'takeaway', 'delivery'));

-- ----------------------------------------------------------------------------
-- Order columns for Phase 6.
-- ----------------------------------------------------------------------------
ALTER TABLE orders
    ADD COLUMN bill_requested    boolean NOT NULL DEFAULT false,
    ADD COLUMN bill_requested_at timestamptz,
    ADD COLUMN delivery_address  text,
    ADD COLUMN delivery_fee_paisa integer NOT NULL DEFAULT 0
        CHECK (delivery_fee_paisa >= 0);
CREATE INDEX idx_orders_bill_requested
    ON orders (tenant_id, branch_id)
    WHERE bill_requested AND status IN ('open', 'held');

-- ----------------------------------------------------------------------------
-- Tenant delivery configuration.
-- ----------------------------------------------------------------------------
ALTER TABLE tenant_settings
    ADD COLUMN delivery_fee_paisa integer NOT NULL DEFAULT 0
        CHECK (delivery_fee_paisa >= 0),
    ADD COLUMN rider_fee_paisa integer NOT NULL DEFAULT 0
        CHECK (rider_fee_paisa >= 0);

-- ----------------------------------------------------------------------------
-- Delivery assignments — lifecycle of one dispatch. orders.rider_user_id
-- (Phase 3) stays the board's display field; this table is the record:
-- who assigned, when each step happened, and the current state.
-- ----------------------------------------------------------------------------
CREATE TABLE delivery_assignments (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    order_id      uuid        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    rider_user_id uuid        NOT NULL REFERENCES users (id),
    assigned_by   uuid        NOT NULL REFERENCES users (id),
    status        text        NOT NULL DEFAULT 'assigned'
                  CHECK (status IN ('assigned', 'picked_up', 'delivered', 'returned')),
    assigned_at   timestamptz NOT NULL DEFAULT now(),
    picked_up_at  timestamptz,
    delivered_at  timestamptz,
    returned_at   timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'delivered') = (delivered_at IS NOT NULL)),
    CHECK (status NOT IN ('picked_up', 'delivered') OR picked_up_at IS NOT NULL)
);
CREATE UNIQUE INDEX uq_delivery_assignments_one_active
    ON delivery_assignments (tenant_id, order_id)
    WHERE status IN ('assigned', 'picked_up');
CREATE INDEX idx_delivery_assignments_rider
    ON delivery_assignments (tenant_id, rider_user_id, status);
CREATE INDEX idx_delivery_assignments_order
    ON delivery_assignments (order_id);

ALTER TABLE delivery_assignments ENABLE ROW LEVEL SECURITY;
CREATE POLICY delivery_assignments_tenant_isolation ON delivery_assignments
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Rider settlements — one immutable snapshot per rider + branch + day.
-- net_payable_paisa = cod_cash_paisa - fees_earned_paisa, signed on
-- purpose: a negative figure means the house owes the rider.
-- ----------------------------------------------------------------------------
CREATE TABLE rider_settlements (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id         uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    rider_user_id     uuid        NOT NULL REFERENCES users (id),
    trading_day       date        NOT NULL,
    delivered_count   integer     NOT NULL CHECK (delivered_count >= 0),
    cod_cash_paisa    integer     NOT NULL CHECK (cod_cash_paisa >= 0),
    fees_earned_paisa integer     NOT NULL CHECK (fees_earned_paisa >= 0),
    net_payable_paisa integer     NOT NULL,
    rider_fee_paisa   integer     NOT NULL CHECK (rider_fee_paisa >= 0),
    status            text        NOT NULL DEFAULT 'settled'
                      CHECK (status IN ('settled')),
    settled_by        uuid        NOT NULL REFERENCES users (id),
    settled_at        timestamptz NOT NULL DEFAULT now(),
    created_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, branch_id, rider_user_id, trading_day)
);
CREATE INDEX idx_rider_settlements_rider
    ON rider_settlements (tenant_id, rider_user_id, trading_day DESC);

ALTER TABLE rider_settlements ENABLE ROW LEVEL SECURITY;
CREATE POLICY rider_settlements_tenant_isolation ON rider_settlements
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on the Phase 6 tables (RLS still applies).
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  delivery_assignments, rider_settlements
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (7, 'Phase 6: waiter + delivery — delivery order type, bill_requested, delivery assignments, rider settlements, delivery/rider fees (M8+M9)')
ON CONFLICT (version) DO NOTHING;
