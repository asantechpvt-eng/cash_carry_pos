-- ============================================================================
-- AsanTech POS — 052: Staff Self Orders
-- ============================================================================
-- Owner's flow (Oct 19, 2026): every staff member punches an order from
-- their OWN login (e.g. their friend visits); the order lands PENDING —
-- it is not a sale and fires no kitchen tickets. The cashier sees the
-- pending self orders in a separate "Staff Self Orders" queue on the
-- till and CONFIRMS or REJECTS each one. Confirming turns it into a
-- recorded sale paid with a dedicated tender — "Staff Self Order —
-- Salary Deduction" — and fires the kitchen tickets at that moment
-- (the online-order acceptance pattern, 009). The order permanently
-- names the staff member, and the confirmed total becomes a salary
-- DUE that the next finalized salary sheet deducts, on the tracked-
-- advance machinery's exact pattern (031): a balance, settled oldest
-- first at finalize, capped so a net can never go below zero, the
-- unpaid rest carrying forward.
--
-- Numbering note: built as 047 on its branch; RENUMBERED to 052 at
-- merge time (Oct 19, 2026) because the production line had already
-- applied 050 (kitchen paper mode) and 051 (staff attendance) and the
-- migration runner applies files in ascending order. Nothing outside
-- this feature's own comments referenced the old number.
--
-- What lands here:
--   orders                  — staff-self identity + decision state:
--     staff_self_by      the staff member (users.id) whose self order
--                        this is; NULL on every ordinary order. Set
--                        SERVER-SIDE from the session at creation —
--                        never client-supplied — and never cleared, so
--                        the record always names whose order it was.
--     staff_self_name    full-name snapshot (a later rename never
--                        rewrites the record, like every snapshot in
--                        this schema).
--     self_status        'none' (ordinary order) | 'pending' |
--                        'confirmed' | 'rejected'. A pending self
--                        order keeps orders.status = 'open' with NO
--                        tickets and NO payments: it is invisible to
--                        every sales figure (reports count 'paid').
--     self_decided_by / self_decided_at / self_reject_reason —
--                        the cashier/owner decision trail (the full
--                        audit rows live in audit_log, as always).
--   payment_methods         — is_staff_self marks THE one system
--                        tender row per tenant (find-or-created by the
--                        confirm path, type 'other' to satisfy the
--                        003 CHECK; its payments snapshot the type
--                        'staff_self' so tender reports show the line
--                        distinctly while expected-cash — cash-type
--                        payments only — is never touched by it).
--   salary_sheet_lines      — the itemized self-order pair, mirroring
--                        the 031 advance pair: the outstanding due
--                        BEFORE the run + the deduction actually taken.
--   staff_self_order_settlements — one row per (order, finalized
--                        sheet line) amount settled, written ONLY at
--                        finalize, oldest order first. Outstanding due
--                        is always derivable:
--                          due(order) = grand_total − Σ settlements
--                        over orders with self_status='confirmed' AND
--                        status='paid' — so a confirmed order that is
--                        later refunded (status leaves 'paid') drops
--                        out of the dues on its own, exactly like it
--                        drops out of every sales figure.
--
-- RLS: orders / payment_methods / salary_sheet_lines already carry
-- their tenant policies; the new settlements table gets the house
-- policy + grant in the 031 pattern.
-- ============================================================================

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS staff_self_by uuid NULL REFERENCES users (id),
    ADD COLUMN IF NOT EXISTS staff_self_name text NULL,
    ADD COLUMN IF NOT EXISTS self_status text NOT NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS self_decided_by uuid NULL REFERENCES users (id),
    ADD COLUMN IF NOT EXISTS self_decided_at timestamptz NULL,
    ADD COLUMN IF NOT EXISTS self_reject_reason text NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'orders_self_status_check'
           AND conrelid = 'orders'::regclass
    ) THEN
        ALTER TABLE orders
            ADD CONSTRAINT orders_self_status_check
            CHECK (self_status IN ('none', 'pending', 'confirmed', 'rejected'));
    END IF;
    -- The identity and the state can never disagree: a self order
    -- always names its staff member, an ordinary order never does.
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'orders_self_identity_check'
           AND conrelid = 'orders'::regclass
    ) THEN
        ALTER TABLE orders
            ADD CONSTRAINT orders_self_identity_check
            CHECK ((staff_self_by IS NULL) = (self_status = 'none'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_orders_staff_self
    ON orders (tenant_id, self_status, created_at DESC)
    WHERE staff_self_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_staff_self_by
    ON orders (staff_self_by, self_status, status, trading_day)
    WHERE staff_self_by IS NOT NULL;

ALTER TABLE payment_methods
    ADD COLUMN IF NOT EXISTS is_staff_self boolean NOT NULL DEFAULT false;

-- Exactly one system tender per tenant.
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_methods_one_staff_self
    ON payment_methods (tenant_id) WHERE is_staff_self;

ALTER TABLE salary_sheet_lines
    ADD COLUMN IF NOT EXISTS self_order_outstanding_paisa bigint NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS self_order_deduction_paisa bigint NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS staff_self_order_settlements (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    sheet_id uuid NOT NULL REFERENCES salary_sheets(id) ON DELETE CASCADE,
    sheet_line_id uuid NOT NULL REFERENCES salary_sheet_lines(id) ON DELETE CASCADE,
    amount_paisa bigint NOT NULL CHECK (amount_paisa > 0),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_self_order_settlements_order_idx
    ON staff_self_order_settlements (order_id);
CREATE INDEX IF NOT EXISTS staff_self_order_settlements_sheet_idx
    ON staff_self_order_settlements (sheet_id);

ALTER TABLE staff_self_order_settlements ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE tablename = 'staff_self_order_settlements'
           AND policyname = 'staff_self_order_settlements_tenant_isolation'
    ) THEN
        CREATE POLICY staff_self_order_settlements_tenant_isolation
            ON staff_self_order_settlements
            USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
    END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON staff_self_order_settlements TO pos_app;

-- ---------------------------------------------------------------------
-- Owner khata anchors (owner addition, Oct 19 2026 — the same
-- self-billing family): the tenant's ONE reserved khata customer and
-- the ONE "Owner Khata" tender get flags; the khata itself stays the
-- existing khata_entries ledger (010) — no new balance storage.
-- ---------------------------------------------------------------------
ALTER TABLE customers
    ADD COLUMN IF NOT EXISTS is_owner_khata boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_one_owner_khata
    ON customers (tenant_id) WHERE is_owner_khata;

ALTER TABLE payment_methods
    ADD COLUMN IF NOT EXISTS is_owner_khata boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_methods_one_owner_khata
    ON payment_methods (tenant_id) WHERE is_owner_khata;

INSERT INTO _meta.schema_version (version, description)
VALUES (52, 'Staff Self Orders: orders.staff_self_by/staff_self_name/self_status (none|pending|confirmed|rejected)/self_decided_by/at/reject_reason (server-stamped identity, pending = open order with no tickets/payments, confirm settles it with the dedicated salary-deduction tender and fires KOT); payment_methods.is_staff_self (one system tender per tenant); salary_sheet_lines self_order_outstanding/deduction pair; staff_self_order_settlements (FIFO settlement at salary-sheet finalize, tracked-advance pattern)')
ON CONFLICT (version) DO NOTHING;
