-- ============================================================================
-- AsanTech POS — 031: Staff pack (codes, tracked advances, commission)
-- ============================================================================
-- Lands as 031 in the final migration order (029 display, 030 feedback,
-- 031 staff pack; 032 prep minutes and 034 notifications already sit on
-- main). The SQL body is order-independent of everything except 011
-- payroll and 001 users.)
--
-- Payroll & HR (011) already had attendance, leave requests, one-month
-- payroll_adjustments (advance | fine | bonus) and salary sheets. The
-- staff pack adds what Axsura's staff module has and 011 lacked:
--
--   1. STAFF CODES — users.staff_code: a per-tenant display code made
--      of a role prefix + a 3-digit sequence (owner O001, supervisor
--      S001, cashier C001, waiter W001, kitchen K001, rider R001; any
--      other role falls back to the upper-cased first letter of its
--      name, 'S' when no role). Backfilled for existing users in
--      created_at order per (tenant, prefix); a BEFORE INSERT trigger
--      assigns codes to every future user no matter which code path
--      creates them (platform onboarding, platform staff management,
--      tenant user management, seeds). Codes are NEVER reassigned:
--      a role change keeps the original code (it is a staff identity
--      label, not a role label).
--
--   2. TRACKED ADVANCES — staff_advances: a salary advance given to a
--      staff member stays OPEN until payroll settles it. Unlike the
--      011 payroll_adjustments 'advance' kind (a flat one-month
--      deduction), a tracked advance has a balance: a salary sheet
--      deducts min(outstanding, net-before-advance) and the remainder
--      carries forward to the next run — a sheet can never push a
--      net below zero because of a tracked advance. Settlements are
--      recorded per advance in staff_advance_settlements when the
--      owning sheet is FINALIZED (draft sheets settle nothing), so
--      the outstanding balance is always derivable:
--        outstanding = amount_paisa − Σ settlements.
--      salary_sheet_lines gains the itemized columns the payslip
--      shows: the outstanding balance before the run, the deduction
--      actually taken, and (below) the commission figures.
--
--   3. COMMISSION — employee_profiles.commission_percent (default 0 =
--      off): percent of the staff member's attributable sales for the
--      period. Attribution is canonical: orders.created_by = the user
--      and status = 'paid', summed over the period's trading days —
--      the exact definition Reports' salesByCashier already uses.
--      salary_sheet_lines gains commission_sales_paisa (the
--      attributable base) and commission_paisa (the amount added
--      into the run's net, itemized on the sheet like bonuses).
--
--   LEAVES need NO new table: 011's leave_requests + the decide flow
--   (approval writes 'leave' attendance rows) already exist. The
--   staff pack adds self-scoped request routes in code only
--   (POST/GET /api/payroll/leaves/mine, modelled on the attendance
--   clock carve-out) — see apps/app/app/api/payroll/leaves/mine.
--
-- All new tables are tenant-scoped with the house RLS pattern
-- (ENABLE ROW LEVEL SECURITY, a <table>_tenant_isolation policy on
-- app.tenant_id, explicit grants to pos_app — cf. 011/013/017).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Staff codes
-- ---------------------------------------------------------------------------

ALTER TABLE users ADD COLUMN staff_code text;

-- Backfill: per (tenant, role-prefix) sequence in created_at order.
WITH prefixes AS (
    SELECT u.id, u.tenant_id, u.created_at,
           CASE lower(coalesce(r.name, ''))
             WHEN 'owner' THEN 'O'
             WHEN 'supervisor' THEN 'S'
             WHEN 'cashier' THEN 'C'
             WHEN 'waiter' THEN 'W'
             WHEN 'kitchen' THEN 'K'
             WHEN 'rider' THEN 'R'
             ELSE upper(left(coalesce(nullif(r.name, ''), 'staff'), 1))
           END AS prefix
      FROM users u
      LEFT JOIN roles r ON r.id = u.role_id
),
numbered AS (
    SELECT id,
           prefix || lpad(
             row_number() OVER (
               PARTITION BY tenant_id, prefix
               ORDER BY created_at, id
             )::text, 3, '0') AS code
      FROM prefixes
)
UPDATE users u SET staff_code = n.code
  FROM numbered n
 WHERE n.id = u.id;

-- Sequence source for the trigger: next number = highest existing
-- numeric suffix for (tenant, prefix) + 1. Runs inside the inserting
-- transaction; users inserts for one tenant are low-frequency
-- administrative writes, so the max-scan is safe and simple.
-- SECURITY DEFINER (house pattern, cf. auth_lookup in 002): user rows
-- are created from paths with very different RLS contexts — tenant
-- context (staff management), the SECURITY DEFINER provision_tenant
-- (015), superuser seeds — and the code sequence must see the
-- tenant's real roles/users rows in every one of them, or two paths
-- could hand out the same code and trip the unique index below.
CREATE OR REPLACE FUNCTION assign_staff_code() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    role_name text;
    prefix text;
    next_n integer;
BEGIN
    IF NEW.staff_code IS NOT NULL AND NEW.staff_code <> '' THEN
        RETURN NEW;
    END IF;
    SELECT name INTO role_name FROM roles WHERE id = NEW.role_id;
    prefix := CASE lower(coalesce(role_name, ''))
                WHEN 'owner' THEN 'O'
                WHEN 'supervisor' THEN 'S'
                WHEN 'cashier' THEN 'C'
                WHEN 'waiter' THEN 'W'
                WHEN 'kitchen' THEN 'K'
                WHEN 'rider' THEN 'R'
                ELSE upper(left(coalesce(nullif(role_name, ''), 'staff'), 1))
              END;
    SELECT coalesce(max(substring(staff_code from 2)::integer), 0) + 1
      INTO next_n
      FROM users
     WHERE tenant_id = NEW.tenant_id
       AND staff_code ~ ('^' || prefix || '[0-9]+$');
    NEW.staff_code := prefix || lpad(next_n::text, 3, '0');
    RETURN NEW;
END;
$$;

CREATE TRIGGER users_staff_code
    BEFORE INSERT ON users
    FOR EACH ROW EXECUTE FUNCTION assign_staff_code();

-- One code per tenant; NULLs (none expected after the backfill) are
-- exempt by the NULLS NOT DISTINCT default — codes are display
-- identity inside a tenant, never a cross-tenant key.
CREATE UNIQUE INDEX users_tenant_staff_code_key
    ON users (tenant_id, staff_code);

-- ---------------------------------------------------------------------------
-- 2. Commission percent on the employee profile (default 0 = off)
-- ---------------------------------------------------------------------------

ALTER TABLE employee_profiles
    ADD COLUMN commission_percent numeric(5,2) NOT NULL DEFAULT 0
        CHECK (commission_percent >= 0 AND commission_percent <= 100);

-- ---------------------------------------------------------------------------
-- 3. Tracked staff advances + settlements
-- ---------------------------------------------------------------------------

CREATE TABLE staff_advances (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount_paisa bigint NOT NULL CHECK (amount_paisa > 0),
    given_on date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Karachi')::date,
    note text,
    -- open until settlements reach the full amount; a partially
    -- settled advance stays 'open' with a smaller balance.
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled')),
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_advances_tenant_user_idx
    ON staff_advances (tenant_id, user_id, status, given_on);

CREATE TABLE staff_advance_settlements (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    advance_id uuid NOT NULL REFERENCES staff_advances(id) ON DELETE CASCADE,
    sheet_id uuid NOT NULL REFERENCES salary_sheets(id) ON DELETE CASCADE,
    sheet_line_id uuid NOT NULL REFERENCES salary_sheet_lines(id) ON DELETE CASCADE,
    amount_paisa bigint NOT NULL CHECK (amount_paisa > 0),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_advance_settlements_advance_idx
    ON staff_advance_settlements (advance_id);
CREATE INDEX staff_advance_settlements_sheet_idx
    ON staff_advance_settlements (sheet_id);

-- RLS + grants in the exact house pattern (011/013/016/017): ENABLE
-- (never FORCE), a <table>_tenant_isolation policy on app.tenant_id,
-- and an explicit grant to pos_app.
ALTER TABLE staff_advances ENABLE ROW LEVEL SECURITY;
CREATE POLICY staff_advances_tenant_isolation ON staff_advances
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE staff_advance_settlements ENABLE ROW LEVEL SECURITY;
CREATE POLICY staff_advance_settlements_tenant_isolation ON staff_advance_settlements
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON staff_advances, staff_advance_settlements TO pos_app;
GRANT EXECUTE ON FUNCTION assign_staff_code() TO pos_app;

-- ---------------------------------------------------------------------------
-- 4. Itemized staff-pack columns on the salary sheet line
-- ---------------------------------------------------------------------------
-- staff_advance_outstanding_paisa: the tracked-advance balance BEFORE
-- this run's deduction (what the run preview shows).
-- staff_advance_deduction_paisa: what this run actually took
-- (min(outstanding, net-before-advance); the rest carries forward).
-- commission_sales_paisa / commission_paisa: the attributable-sales
-- base and the commission added into this run's net.

ALTER TABLE salary_sheet_lines
    ADD COLUMN staff_advance_outstanding_paisa bigint NOT NULL DEFAULT 0,
    ADD COLUMN staff_advance_deduction_paisa bigint NOT NULL DEFAULT 0,
    ADD COLUMN commission_sales_paisa bigint NOT NULL DEFAULT 0,
    ADD COLUMN commission_paisa bigint NOT NULL DEFAULT 0;

INSERT INTO _meta.schema_version (version, description)
VALUES (31, 'Staff pack: users.staff_code (role-prefix sequence, backfilled + insert trigger); employee_profiles.commission_percent (default 0); staff_advances + staff_advance_settlements (tracked advances settled by finalized salary sheets, remainder carries forward); salary_sheet_lines itemized staff_advance_outstanding/deduction + commission_sales/commission columns. Leaves reuse 011 leave_requests (self-scoped routes in code, no table).')
ON CONFLICT (version) DO NOTHING;
