-- ============================================================================
-- AsanTech POS — 011: Payroll & HR (M14) + Loyalty & Coupons (M15) +
-- Platform Admin (M16) (Phase 10 — the final build phase)
-- ============================================================================
-- Builds on 001–010. Three modules, one discipline (as everywhere else:
-- tenant_id + hardened RLS on tenant tables, money in integer paisa,
-- nothing silent — every refusal carries a reason).
--
-- M14 PAYROLL & HR
--   employee_profiles — the HR record of a LOGIN USER (there is no
--     second "employee" concept; VINC's split Users/Employees was one
--     of its verified data-quality failures). Salary basis: a monthly
--     salary over `salary_basis_days` (default 30) — an absence day
--     costs round(salary × absent / basis) on the salary sheet.
--   attendance_records — one row per user + work_date (UNIQUE):
--     present / absent / leave / half, written by clock in/out (self)
--     or marked by a manager. An APPROVED leave writes 'leave' rows —
--     leave is never an absence and never deducts.
--   leave_requests — pending/approved/rejected with the decider named.
--   payroll_adjustments — advances, fines, bonuses per employee+month.
--   salary_sheets + salary_sheet_lines — a month's sheet, draft until
--     finalized. Finalizing is supervisor-PIN gated, freezes the lines
--     forever, and posts ONE journal entry (Dr 5300 Salary Expense /
--     Cr 2040 Salary Payable) for the sheet's net total — payroll
--     lands in the SAME books as everything else (Phase 9).
--   journal_entries.source gains 'payroll'.
--
-- M15 LOYALTY & COUPONS (absent in NOSH entirely — our edge)
--   loyalty_settings — per tenant: enabled, earn rate, point value,
--     minimum redemption. EARN RULE (exact): at payment, an order with
--     a customer earns floor(grand_total_paisa / 10000) ×
--     earn_points_per_100rs points — one rate unit per full Rs 100
--     spent. REDEEM: 1 point = point_value_paisa of discount, applied
--     through the billing engine as a fixed discount named
--     "Loyalty points" (never a side channel).
--   loyalty_ledger — append-only points chain per customer. Every row
--     stores balance_after; a DB CHECK forbids a negative balance and
--     the writer recomputes the chain inside a per-customer row lock,
--     so the balance can never go negative or fork. Refunds claw the
--     earn back (clamped at the live balance — points already spent
--     are not clawed, and the note on the entry says exactly what
--     happened) and return any redeemed points in full.
--   coupons + coupon_redemptions — a coupon is validated through the
--     SAME discount-outcome path as a discount rule (it becomes an
--     engine rule selection); every refusal (unknown / inactive /
--     not-yet-valid / expired / min-bill / usage exhausted /
--     per-customer limit) is its own loud code, never a silent 0.
--     The redemption row is written in the order transaction and
--     reversed (reversed_at) if the order is voided or refunded.
--   orders.discount_source ('rule'|'manual'|'loyalty'|'coupon') +
--     orders.coupon_id + orders.loyalty_points_redeemed — so the
--     Phase 8 Discount Report can break loyalty/coupon discounts out
--     of the manual bucket WITHOUT moving a single paisa: the stored
--     discount_total_paisa is unchanged, so the report's Σ identity
--     still holds exactly.
--
-- M16 PLATFORM ADMIN (AsanTech's own back office)
--   platform_admins — NOT tenant data: no tenant_id, RLS left OFF and
--     pos_app gets NO grant on the table at all. The only doors are
--     the SECURITY DEFINER functions below, the platform twins of
--     auth_lookup / storefront_lookup:
--       platform_lookup(email)      — one admin's credential row.
--       platform_list_tenants()     — tenant aggregates for the
--                                     dashboard (counts, never data).
--       provision_tenant(...)       — THE Phase 0 provisioning path
--                                     (tenant → branch → owner role →
--                                     owner user → credentials, exactly
--                                     as scripts/seed.mjs writes them)
--                                     plus the default tenant_settings
--                                     and storefront_settings rows, in
--                                     ONE transaction.
--       platform_set_tenant_status  — suspend / activate / close.
--     Platform actions are written to the tenant's audit_log (actor
--     NULL + the admin's id/email inside details — audit_log is
--     tenant-scoped, so platform writes enter through the affected
--     tenant's own context).
--   tenants.plan_name + tenants.monthly_fee_paisa — subscription
--     record-keeping (v1: recorded, displayed, never charged).
--   auth_lookup() gains tenant_status, and login refuses a suspended
--     or closed tenant with a clear ACCOUNT_SUSPENDED message — a
--     suspended tenant's storefront also goes dark, because
--     storefront_lookup() only resolves 'active' tenants (009).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- M16 groundwork — subscription record-keeping on tenants
-- ----------------------------------------------------------------------------
ALTER TABLE tenants
    ADD COLUMN plan_name         text,
    ADD COLUMN monthly_fee_paisa integer NOT NULL DEFAULT 0
        CHECK (monthly_fee_paisa >= 0);

-- ----------------------------------------------------------------------------
-- M14 — journal source 'payroll' (the Phase 9 CHECK has a fixed list)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    cname text;
BEGIN
    SELECT conname INTO cname
      FROM pg_constraint
     WHERE conrelid = 'journal_entries'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%sale_day%';
    IF cname IS NOT NULL THEN
        EXECUTE format('ALTER TABLE journal_entries DROP CONSTRAINT %I', cname);
    END IF;
END $$;
ALTER TABLE journal_entries
    ADD CONSTRAINT journal_entries_source_check
    CHECK (source IN ('sale_day', 'expense', 'settlement', 'cogs',
                      'manual', 'khata', 'reversal', 'payroll'));

-- ----------------------------------------------------------------------------
-- M14 — employee profiles (one per login user)
-- ----------------------------------------------------------------------------
CREATE TABLE employee_profiles (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    user_id            uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    designation        text,
    monthly_salary_paisa integer   NOT NULL DEFAULT 0 CHECK (monthly_salary_paisa >= 0),
    salary_basis_days  integer     NOT NULL DEFAULT 30 CHECK (salary_basis_days BETWEEN 1 AND 31),
    join_date          date,
    employment_status  text        NOT NULL DEFAULT 'active'
                       CHECK (employment_status IN ('active', 'left')),
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, user_id)
);
CREATE INDEX idx_employee_profiles_tenant ON employee_profiles (tenant_id, employment_status);

ALTER TABLE employee_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY employee_profiles_tenant_isolation ON employee_profiles
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- M14 — attendance: one row per user + work_date. clock_in/out are set
-- by self-service clock actions; `status` is the day's HR truth.
-- ----------------------------------------------------------------------------
CREATE TABLE attendance_records (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    branch_id   uuid        REFERENCES branches (id) ON DELETE SET NULL,
    work_date   date        NOT NULL,
    clock_in_at timestamptz,
    clock_out_at timestamptz,
    status      text        NOT NULL DEFAULT 'present'
                CHECK (status IN ('present', 'absent', 'leave', 'half')),
    note        text,
    marked_by   uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, user_id, work_date)
);
CREATE INDEX idx_attendance_tenant_date ON attendance_records (tenant_id, work_date DESC);
CREATE INDEX idx_attendance_user ON attendance_records (tenant_id, user_id, work_date DESC);

ALTER TABLE attendance_records ENABLE ROW LEVEL SECURITY;
CREATE POLICY attendance_records_tenant_isolation ON attendance_records
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- M14 — leave requests. Approval writes 'leave' attendance rows for the
-- covered dates (existing present/half records are never overwritten).
-- ----------------------------------------------------------------------------
CREATE TABLE leave_requests (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    from_date  date        NOT NULL,
    to_date    date        NOT NULL CHECK (to_date >= from_date),
    reason     text,
    status     text        NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'approved', 'rejected')),
    decided_by uuid        REFERENCES users (id) ON DELETE SET NULL,
    decided_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_leave_requests_tenant ON leave_requests (tenant_id, status, from_date DESC);

ALTER TABLE leave_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY leave_requests_tenant_isolation ON leave_requests
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- M14 — payroll adjustments: advances (deducted), fines (deducted),
-- bonuses (added). One row per event, in the month it belongs to.
-- ----------------------------------------------------------------------------
CREATE TABLE payroll_adjustments (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    user_id      uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    period       text        NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
    kind         text        NOT NULL CHECK (kind IN ('advance', 'fine', 'bonus')),
    amount_paisa integer     NOT NULL CHECK (amount_paisa > 0),
    note         text,
    created_by   uuid        NOT NULL REFERENCES users (id),
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_payroll_adjustments_lookup
    ON payroll_adjustments (tenant_id, period, user_id);

ALTER TABLE payroll_adjustments ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_adjustments_tenant_isolation ON payroll_adjustments
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- M14 — salary sheets. A sheet is generated (draft, lines recomputed
-- from attendance + adjustments), then FINALIZED: PIN-gated, frozen,
-- journaled. One finalized sheet per (tenant, branch-scope, period) —
-- the partial unique index is the database's word on that.
-- ----------------------------------------------------------------------------
CREATE TABLE salary_sheets (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id        uuid        REFERENCES branches (id) ON DELETE CASCADE,
    period           text        NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
    status           text        NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'finalized')),
    total_net_paisa  integer     NOT NULL DEFAULT 0,
    journal_entry_id uuid        REFERENCES journal_entries (id),
    finalized_by     uuid        REFERENCES users (id) ON DELETE SET NULL,
    finalized_at     timestamptz,
    created_by       uuid        NOT NULL REFERENCES users (id),
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_salary_sheets_tenant ON salary_sheets (tenant_id, period DESC);
CREATE UNIQUE INDEX uq_salary_sheets_finalized
    ON salary_sheets (tenant_id, (COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)), period)
    WHERE status = 'finalized';

ALTER TABLE salary_sheets ENABLE ROW LEVEL SECURITY;
CREATE POLICY salary_sheets_tenant_isolation ON salary_sheets
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE salary_sheet_lines (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    sheet_id              uuid        NOT NULL REFERENCES salary_sheets (id) ON DELETE CASCADE,
    user_id               uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    days_present          numeric(6,1) NOT NULL DEFAULT 0,
    days_absent           numeric(6,1) NOT NULL DEFAULT 0,
    days_leave            numeric(6,1) NOT NULL DEFAULT 0,
    base_paisa            integer     NOT NULL DEFAULT 0,
    absence_deduction_paisa integer   NOT NULL DEFAULT 0,
    advances_paisa        integer     NOT NULL DEFAULT 0,
    fines_paisa           integer     NOT NULL DEFAULT 0,
    bonuses_paisa         integer     NOT NULL DEFAULT 0,
    net_paisa             integer     NOT NULL DEFAULT 0,
    created_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (sheet_id, user_id)
);
CREATE INDEX idx_salary_sheet_lines_sheet ON salary_sheet_lines (sheet_id);

ALTER TABLE salary_sheet_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY salary_sheet_lines_tenant_isolation ON salary_sheet_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- M15 — loyalty settings (one row per tenant; absent row = defaults:
-- disabled, 1 point per Rs 100, 1 point = Rs 1, min redeem 1).
-- ----------------------------------------------------------------------------
CREATE TABLE loyalty_settings (
    tenant_id               uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
    enabled                 boolean NOT NULL DEFAULT false,
    earn_points_per_100rs   integer NOT NULL DEFAULT 1 CHECK (earn_points_per_100rs >= 0),
    point_value_paisa       integer NOT NULL DEFAULT 100 CHECK (point_value_paisa > 0),
    min_redeem_points       integer NOT NULL DEFAULT 1 CHECK (min_redeem_points >= 1),
    created_at              timestamptz NOT NULL DEFAULT now(),
    updated_at              timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE loyalty_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY loyalty_settings_tenant_isolation ON loyalty_settings
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- M15 — loyalty ledger: the append-only points chain. `points` is the
-- signed movement of THIS row (earn +, redeem −, adjust ±); the
-- customer's balance is the latest row's balance_after, and the CHECK
-- below makes a negative balance unrepresentable.
-- ----------------------------------------------------------------------------
CREATE TABLE loyalty_ledger (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    customer_id      uuid        NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
    order_id         uuid        REFERENCES orders (id) ON DELETE SET NULL,
    kind             text        NOT NULL CHECK (kind IN ('earn', 'redeem', 'adjust')),
    points           integer     NOT NULL CHECK (points <> 0),
    balance_after    integer     NOT NULL CHECK (balance_after >= 0),
    note             text,
    related_entry_id uuid        REFERENCES loyalty_ledger (id) ON DELETE SET NULL,
    created_by       uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_loyalty_ledger_customer ON loyalty_ledger (tenant_id, customer_id, created_at DESC);
CREATE INDEX idx_loyalty_ledger_order ON loyalty_ledger (order_id) WHERE order_id IS NOT NULL;

ALTER TABLE loyalty_ledger ENABLE ROW LEVEL SECURITY;
CREATE POLICY loyalty_ledger_tenant_isolation ON loyalty_ledger
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- M15 — coupons. Codes are stored UPPERCASE (the till normalizes the
-- typed code the same way). A coupon mirrors a discount rule's shape so
-- it can ride the engine's rule path unchanged.
-- ----------------------------------------------------------------------------
CREATE TABLE coupons (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    code                text        NOT NULL,
    kind                text        NOT NULL CHECK (kind IN ('percent', 'fixed')),
    value_percent       numeric(6,3),
    value_paisa         integer,
    min_bill_paisa      integer     NOT NULL DEFAULT 0 CHECK (min_bill_paisa >= 0),
    valid_from          timestamptz,
    valid_to            timestamptz,
    usage_limit         integer     CHECK (usage_limit IS NULL OR usage_limit > 0),
    per_customer_limit  integer     CHECK (per_customer_limit IS NULL OR per_customer_limit > 0),
    is_active           boolean     NOT NULL DEFAULT true,
    created_by          uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, code),
    CHECK ((kind = 'percent' AND value_percent IS NOT NULL AND value_percent > 0 AND value_percent <= 100 AND value_paisa IS NULL)
        OR (kind = 'fixed' AND value_paisa IS NOT NULL AND value_paisa > 0 AND value_percent IS NULL)),
    CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_to > valid_from)
);
CREATE INDEX idx_coupons_tenant ON coupons (tenant_id, is_active, code);

ALTER TABLE coupons ENABLE ROW LEVEL SECURITY;
CREATE POLICY coupons_tenant_isolation ON coupons
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE coupon_redemptions (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    coupon_id      uuid        NOT NULL REFERENCES coupons (id) ON DELETE CASCADE,
    order_id       uuid        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    customer_id    uuid        REFERENCES customers (id) ON DELETE SET NULL,
    discount_paisa integer     NOT NULL CHECK (discount_paisa >= 0),
    reversed_at    timestamptz,
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (order_id)
);
CREATE INDEX idx_coupon_redemptions_coupon
    ON coupon_redemptions (tenant_id, coupon_id) WHERE reversed_at IS NULL;
CREATE INDEX idx_coupon_redemptions_customer
    ON coupon_redemptions (tenant_id, customer_id) WHERE reversed_at IS NULL;

ALTER TABLE coupon_redemptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY coupon_redemptions_tenant_isolation ON coupon_redemptions
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Orders learn WHERE their order-level discount came from. Backfill
-- the pre-Phase-10 rows from the evidence they already carry (a rule
-- id means 'rule'; anything else with a discount name was manual).
-- ----------------------------------------------------------------------------
ALTER TABLE orders
    ADD COLUMN discount_source text
        CHECK (discount_source IS NULL OR discount_source IN ('rule', 'manual', 'loyalty', 'coupon')),
    ADD COLUMN coupon_id uuid REFERENCES coupons (id) ON DELETE SET NULL,
    ADD COLUMN loyalty_points_redeemed integer NOT NULL DEFAULT 0
        CHECK (loyalty_points_redeemed >= 0);
UPDATE orders SET discount_source = 'rule'   WHERE discount_rule_id IS NOT NULL;
UPDATE orders SET discount_source = 'manual' WHERE discount_rule_id IS NULL AND discount_name IS NOT NULL;

-- ----------------------------------------------------------------------------
-- M16 — platform admins. NOT tenant data: no tenant_id, RLS stays OFF,
-- and pos_app receives NO table grant — the SECURITY DEFINER functions
-- further down are the only doors (same posture as auth_lookup).
-- ----------------------------------------------------------------------------
CREATE TABLE platform_admins (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email         text        NOT NULL UNIQUE,
    name          text        NOT NULL,
    password_hash text        NOT NULL,
    is_active     boolean     NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- M16 — platform_lookup(email): the platform twin of auth_lookup().
-- Returns ONE admin's credential row for an exact email, nothing else.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION platform_lookup(p_email text)
RETURNS TABLE (
  admin_id      uuid,
  email         text,
  name          text,
  password_hash text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT a.id, a.email, a.name, a.password_hash
      FROM platform_admins a
     WHERE lower(a.email) = lower(p_email)
       AND a.is_active
     LIMIT 1;
$$;
REVOKE ALL ON FUNCTION platform_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_lookup(text) TO pos_app;

-- ----------------------------------------------------------------------------
-- M16 — platform_list_tenants(): dashboard aggregates ONLY (counts and
-- subscription fields — never tenant business data).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION platform_list_tenants()
RETURNS TABLE (
  tenant_id         uuid,
  name              text,
  slug              text,
  status            text,
  plan_name         text,
  monthly_fee_paisa integer,
  created_at        timestamptz,
  branches_count    integer,
  users_count       integer,
  paid_orders_count integer
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT t.id, t.name, t.slug, t.status, t.plan_name, t.monthly_fee_paisa,
           t.created_at,
           (SELECT count(*)::int FROM branches b WHERE b.tenant_id = t.id),
           (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id),
           (SELECT count(*)::int FROM orders o WHERE o.tenant_id = t.id AND o.status = 'paid')
      FROM tenants t
     ORDER BY t.created_at;
$$;
REVOKE ALL ON FUNCTION platform_list_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_tenants() TO pos_app;

-- ----------------------------------------------------------------------------
-- M16 — provision_tenant(...): the Phase 0 provisioning path as ONE
-- transaction (scripts/seed.mjs writes exactly these rows): tenant,
-- default branch, owner role, owner user + credentials — plus the
-- default tenant_settings and storefront_settings rows a fresh tenant
-- needs before its first login. The owner password arrives ALREADY
-- HASHED (bcrypt happens in the app, as at login). A duplicate slug
-- raises the tenants.slug unique violation — loud by construction.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION provision_tenant(
  p_name              text,
  p_slug              text,
  p_plan_name         text,
  p_monthly_fee_paisa integer,
  p_owner_name        text,
  p_owner_email       text,
  p_owner_password_hash text
)
RETURNS TABLE (tenant_id uuid, branch_id uuid, owner_user_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_tenant uuid;
    v_branch uuid;
    v_role   uuid;
    v_user   uuid;
BEGIN
    INSERT INTO tenants (name, slug, status, plan_name, monthly_fee_paisa)
    VALUES (p_name, p_slug, 'active', p_plan_name, COALESCE(p_monthly_fee_paisa, 0))
    RETURNING id INTO v_tenant;

    INSERT INTO branches (tenant_id, name, code)
    VALUES (v_tenant, 'Main Branch', 'MAIN')
    RETURNING id INTO v_branch;

    INSERT INTO roles (tenant_id, name, permissions)
    VALUES (v_tenant, 'owner', '{"all": true}'::jsonb)
    RETURNING id INTO v_role;

    INSERT INTO users (tenant_id, branch_id, role_id, full_name, email)
    VALUES (v_tenant, v_branch, v_role, p_owner_name, p_owner_email)
    RETURNING id INTO v_user;

    INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
    VALUES (v_user, v_tenant, p_owner_password_hash, NULL);

    INSERT INTO tenant_settings (tenant_id) VALUES (v_tenant);
    INSERT INTO storefront_settings (tenant_id, branch_id) VALUES (v_tenant, v_branch);

    RETURN QUERY SELECT v_tenant, v_branch, v_user;
END $$;
REVOKE ALL ON FUNCTION provision_tenant(text, text, text, integer, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provision_tenant(text, text, text, integer, text, text, text) TO pos_app;

-- ----------------------------------------------------------------------------
-- M16 — platform_set_tenant_status(...): suspend / activate / close.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION platform_set_tenant_status(
  p_tenant_id uuid,
  p_status    text
)
RETURNS TABLE (tenant_id uuid, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_status NOT IN ('active', 'suspended', 'closed') THEN
        RAISE EXCEPTION 'invalid tenant status: %', p_status
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN QUERY
    UPDATE tenants t
       SET status = p_status, updated_at = now()
     WHERE t.id = p_tenant_id
    RETURNING t.id, t.status;
END $$;
REVOKE ALL ON FUNCTION platform_set_tenant_status(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_set_tenant_status(uuid, text) TO pos_app;

-- ----------------------------------------------------------------------------
-- Login learns the tenant's status (suspended tenants are refused at
-- the door with a clear message; the app checks this AFTER the password
-- so a wrong password still answers "invalid credentials"). The return
-- shape changes, so the function is dropped and recreated.
-- ----------------------------------------------------------------------------
DROP FUNCTION auth_lookup(text);
CREATE FUNCTION auth_lookup(p_email text)
RETURNS TABLE (
  user_id       uuid,
  tenant_id     uuid,
  full_name     text,
  email         text,
  is_active     boolean,
  password_hash text,
  pin_hash      text,
  tenant_status text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT u.id, u.tenant_id, u.full_name, u.email, u.is_active,
           c.password_hash, c.pin_hash, t.status
      FROM users u
      JOIN user_credentials c ON c.user_id = u.id
      JOIN tenants t ON t.id = u.tenant_id
     WHERE lower(u.email) = lower(p_email)
       AND u.is_active
     LIMIT 1;
$$;
REVOKE ALL ON FUNCTION auth_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_lookup(text) TO pos_app;

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on the Phase 10 TENANT tables (RLS applies).
-- platform_admins is deliberately absent: no direct access, ever.
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  employee_profiles, attendance_records, leave_requests,
  payroll_adjustments, salary_sheets, salary_sheet_lines,
  loyalty_settings, loyalty_ledger, coupons, coupon_redemptions
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (11, 'Phase 10: payroll & HR (profiles, attendance, leaves, adjustments, salary sheets) + loyalty & coupons (settings, ledger, coupons, redemptions, orders.discount_source) + platform admin (platform_admins, provision_tenant, tenant status in auth_lookup) (M14+M15+M16)')
ON CONFLICT (version) DO NOTHING;
