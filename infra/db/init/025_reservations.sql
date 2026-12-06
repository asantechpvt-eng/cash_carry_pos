-- ============================================================================
-- AsanTech POS — 025 (PROVISIONAL NUMBER): Reservations module
-- ============================================================================
-- ⚠ PROVISIONAL MIGRATION NUMBER — read before renumbering:
-- This file was written while a sibling job (till panel pack) may take
-- 024 first. The FINAL number is assigned at merge time: if 024 is
-- free, rename this file to 024_reservations.sql and change the
-- version insert below to 24; if 024 is taken, keep 025. The table
-- itself has no dependency on the number.
--
-- Builds on 001–023 (and 024 if it lands first). One new tenant table:
--
--   reservations — table bookings taken at the front desk (phone or
--   walk-in) ahead of the visit. A booking names a branch, an optional
--   specific table, a party size and a moment (reserved_for). The
--   guest is EITHER a row in the shared customer database
--   (customer_id) OR a walk-in known only by the name/phone taken on
--   the call — guest_name / guest_phone are SNAPSHOTS copied at
--   booking time (from the customer record when one is attached), so
--   the booking still reads correctly if the customer record is later
--   edited or merged.
--
--   Status flow: booked → confirmed → seated, with cancelled and
--   no_show as the two terminal exits from booked/confirmed. Seating
--   does NOT create an order by itself (orders in this system are born
--   with their first food round — see lib/till.ts prepareOrder): the
--   seat action hands the party to the waiter view for its table, and
--   seated_order_id is linked when that table's order is opened
--   through the seat hand-off (or immediately, if the table already
--   has an open dine-in order). Either way the order itself is created
--   by the ONE existing order path — never a parallel engine.
--
--   The double-booking rule lives in the API, not the schema: two
--   ACTIVE (booked/confirmed) bookings for one table within
--   ±90 minutes produce a warning the desk must explicitly accept —
--   restaurants double-book deliberately, so the database never
--   hard-blocks it (no unique constraint on (table_id, reserved_for)).
--
--   RLS: the standard tenant isolation policy, exactly like every
--   other tenant table.
--
--   The platform feature key "reservations" needs NO schema change —
--   feature keys are data in tenant_features (013) with
--   absence-means-enabled semantics; the key is simply a new value
--   the code knows about (lib/feature-keys.ts). No rows are inserted:
--   every tenant keeps the default (enabled) until the platform
--   switches it off.
-- ============================================================================

CREATE TABLE IF NOT EXISTS reservations (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id       uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    customer_id     uuid        REFERENCES customers (id) ON DELETE SET NULL,
    guest_name      text        NOT NULL,
    guest_phone     text,
    table_id        uuid        REFERENCES dining_tables (id) ON DELETE SET NULL,
    reserved_for    timestamptz NOT NULL,
    guests          integer     NOT NULL DEFAULT 2 CHECK (guests >= 1 AND guests <= 200),
    status          text        NOT NULL DEFAULT 'booked'
                    CHECK (status IN ('booked', 'confirmed', 'seated', 'cancelled', 'no_show')),
    notes           text,
    created_by      uuid        NOT NULL REFERENCES users (id),
    seated_order_id uuid        REFERENCES orders (id) ON DELETE SET NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reservations_tenant_branch_time
    ON reservations (tenant_id, branch_id, reserved_for);
CREATE INDEX IF NOT EXISTS idx_reservations_tenant_table_time
    ON reservations (tenant_id, table_id, reserved_for);

ALTER TABLE reservations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reservations_tenant_isolation ON reservations;
CREATE POLICY reservations_tenant_isolation ON reservations
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON reservations TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (25, 'Reservations module: reservations table (branch/table/customer snapshots, booked→confirmed→seated flow, seated_order_id link); the "reservations" platform feature key is data-only under 013 absence-means-enabled — no tenant_features rows needed. PROVISIONAL number — assigned finally at merge (024 or 025)')
ON CONFLICT (version) DO NOTHING;
