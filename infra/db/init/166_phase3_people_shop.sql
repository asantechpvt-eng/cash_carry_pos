-- ============================================================================
-- AsanTech POS — 166: Phase 3 People/Shop (complete stock + store plan,
-- Phase 3, Nov 2026)
-- ============================================================================
-- One new table only; the other four Phase 3 items need no schema:
--
--   staff_roster — the shift roster / duty schedule: who works which
--     counter/shift, when. One shift per person per day (the easy-use
--     rule: a day has one start and one end; split shifts are two
--     entries on two rows only if the owner ever asks for them — the
--     UNIQUE (tenant_id, user_id, work_date) enforces the simple
--     shape and a duplicate is a loud 409, never a silent double
--     booking). Times are HH:MM 24-hour text so the CHECK can compare
--     them lexicographically; end must be after start the same day
--     (no overnight shifts — the shop closes before midnight).
--
--   Karigar performance — no table: it aggregates
--     bakery_production_orders (159) by produced_by.
--   Payroll in bakery — no table: the platform payroll already
--     exists; Phase 3 only adds "/payroll" to the bakery nav
--     allowlist (lib/business-type.ts).
--   Store hours per branch — no table: branches.opening_hours
--     (jsonb, 003) already exists; Phase 3 adds the UI (Branches
--     page + Retail Settings) and validates the shape in
--     lib/branch-hours.ts.
--   Scannable barcode labels + scale test — no table: labels render
--     a real Code 128 barcode (lib/barcode-code128.ts) and the scale
--     test is a client-side diagnostic on existing scale support.
--
-- Standing rules honoured: tenant_id + RLS with the hardened policy
-- shape from 002; GRANT to pos_app (the 153 lesson — a table without
-- a grant 500s every pos_app call); schema_version row.
-- ============================================================================

CREATE TABLE IF NOT EXISTS staff_roster (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    work_date   date NOT NULL,
    start_time  text NOT NULL,
    end_time    text NOT NULL,
    station     text NOT NULL DEFAULT 'counter',
    notes       text,
    created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT staff_roster_station_check
        CHECK (station IN ('counter', 'karkhana', 'shop', 'delivery', 'office')),
    CONSTRAINT staff_roster_time_check
        CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
           AND end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
           AND end_time > start_time),
    CONSTRAINT staff_roster_one_shift_per_user_day
        UNIQUE (tenant_id, user_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_staff_roster_tenant_week
    ON staff_roster (tenant_id, work_date, start_time);
CREATE INDEX IF NOT EXISTS idx_staff_roster_user
    ON staff_roster (tenant_id, user_id, work_date);

ALTER TABLE staff_roster ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS staff_roster_tenant_isolation ON staff_roster;
CREATE POLICY staff_roster_tenant_isolation ON staff_roster
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON staff_roster TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (166, 'Phase 3 People/Shop (complete stock + store plan): staff_roster (one shift per person per day — work_date, HH:MM start/end, station counter/karkhana/shop/delivery/office, notes; UNIQUE tenant+user+date); RLS tenant-isolation; karigar performance aggregates bakery_production_orders, payroll is a nav-allowlist change, store hours use branches.opening_hours, labels/scale need no schema')
ON CONFLICT (version) DO NOTHING;
