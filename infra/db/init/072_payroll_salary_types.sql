-- ============================================================================
-- AsanTech POS — 072: Payroll salary types (fixed monthly / per-day wage)
-- + leave allowance on the HR profile
-- ============================================================================
-- The owner's Payroll & HR ask (Oct 21, 2026): open an employee and see
-- everything in one place — salary, leaves, per-day salary — and let
-- each employee's salary work the way their real arrangement works:
-- "kisi ki fixed salary hoti hai, kisi ki per day k hisab sy", with
-- the salary accruing from attendance as the month runs.
--
-- employee_profiles gains:
--   salary_type           'fixed' (default — every existing profile)
--                         | 'per_day'. A per-day employee accrues
--                         daily_rate_paisa × days worked on the salary
--                         sheet (011's absence deduction does not
--                         apply: an absent day simply earns nothing).
--   daily_rate_paisa      the per-day wage (only meaningful when
--                         salary_type = 'per_day'; monthly_salary_paisa
--                         keeps holding the fixed base untouched, so
--                         switching back loses nothing).
--   leave_allowance_days  the employee's yearly leave quota, or NULL
--                         when the owner has not set one — the detail
--                         view then shows leave taken only and never
--                         invents a quota.
--
-- Existing rows default to 'fixed' with their current amounts: zero
-- behaviour change for every profile saved before this migration.
-- The sheet arithmetic itself lives in lib/payroll-math.ts
-- (computeSalaryCore) so the sheet and the employee detail view can
-- never drift apart.
-- ============================================================================

ALTER TABLE employee_profiles
    ADD COLUMN IF NOT EXISTS salary_type text NOT NULL DEFAULT 'fixed'
        CHECK (salary_type IN ('fixed', 'per_day')),
    ADD COLUMN IF NOT EXISTS daily_rate_paisa integer NOT NULL DEFAULT 0
        CHECK (daily_rate_paisa >= 0),
    ADD COLUMN IF NOT EXISTS leave_allowance_days integer
        CHECK (leave_allowance_days IS NULL OR leave_allowance_days >= 0);

INSERT INTO _meta.schema_version (version, description)
VALUES (72, 'Payroll salary types: employee_profiles.salary_type (fixed default | per_day) + daily_rate_paisa + leave_allowance_days (nullable yearly leave quota); existing profiles keep fixed behaviour with their current amounts. Sheet math shared via lib/payroll-math.ts computeSalaryCore (fixed: unchanged 011 absence deduction; per_day: gross = days worked × daily rate, no absence deduction concept). Employee detail endpoint GET /api/payroll/employees/[id]/detail reads the same computeSalaryLine/finalized line so popup and sheet always agree.')
ON CONFLICT (version) DO NOTHING;
