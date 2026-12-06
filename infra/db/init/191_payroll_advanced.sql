-- ============================================================================
-- AsanTech POS — 191: Advanced payroll (T10, owner order Dec 2, 2026:
-- "payroll apka filhal bna do khud bss design jesa kaha")
-- ============================================================================
-- Builds on 011 (payroll), 031 (staff pack), 051 (device punches),
-- 052 (self orders), 072 (salary types). Payroll is PLATFORM-SHARED
-- (the KKR restaurant tenant runs the same tables), so every column
-- here is default-safe: with the defaults untouched, the salary math
-- is byte-identical to today —
--   * overtime pays only when the employee's own tick is ON
--     (employee_profiles.overtime_enabled, default false),
--   * refreshment pays only when the employee's amount > 0
--     (default 0),
--   * the advance instalment cap and the rest of the new math apply
--     only when the tenant turns advanced payroll ON
--     (tenant_settings.payroll_advanced_enabled, default false).
--
-- Owner defaults (Dec 2, "khud bna do"): duty = 12h in-to-out
-- including a 1h break, overtime beyond that at 1x
-- (monthly ÷ basis days ÷ duty hours), refreshment per present day
-- as its own slip line, late grace 15 min with NO fine, weekly off
-- Friday, advance recovery in instalments capped at 25% of the
-- monthly salary per run.
--
-- employee_profiles gains the per-employee duty definition:
--   duty_hours       the in-to-out duty span (default 12)
--   break_minutes    the break inside that span (default 60)
--   overtime_enabled the per-employee overtime tick (default false)
--   refreshment_paisa  the refreshment amount (default 0 = off)
--   refreshment_mode   'per_day' (× present days) | 'monthly' (flat)
--
-- salary_sheet_lines gains the computed figures the run shows:
--   worked_hours     Σ worked hours from clock in/out (span − break)
--   overtime_hours   Σ per-day overtime hours (tick ON only)
--   overtime_paisa   the overtime pay (one rounding, see
--                    lib/payroll-math.ts computeOvertimePaisa)
--   refreshment_paisa  the refreshment pay for the month
--
-- tenant_settings gains the shop-level payroll rules (defaults are
-- the owner's): the advanced-payroll master gate, duty defaults for
-- new profiles, duty start time (the late-grace reference), grace
-- minutes, weekly off day, overtime multiplier, refreshment default
-- + mode, and the advance recovery cap percent.
--
-- No new tables: RLS + grants are inherited from the existing
-- tenant tables (employee_profiles, salary_sheet_lines,
-- tenant_settings already carry the house tenant-isolation policy
-- and pos_app grants — 011/001).
-- ============================================================================

ALTER TABLE employee_profiles
    ADD COLUMN IF NOT EXISTS duty_hours numeric(4,1) NOT NULL DEFAULT 12
        CHECK (duty_hours > 0 AND duty_hours <= 24),
    ADD COLUMN IF NOT EXISTS break_minutes integer NOT NULL DEFAULT 60
        CHECK (break_minutes >= 0 AND break_minutes < 1440),
    ADD COLUMN IF NOT EXISTS overtime_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS refreshment_paisa integer NOT NULL DEFAULT 0
        CHECK (refreshment_paisa >= 0),
    ADD COLUMN IF NOT EXISTS refreshment_mode text NOT NULL DEFAULT 'per_day'
        CHECK (refreshment_mode IN ('monthly', 'per_day'));

ALTER TABLE salary_sheet_lines
    ADD COLUMN IF NOT EXISTS overtime_hours numeric(8,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS overtime_paisa integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS refreshment_paisa integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS worked_hours numeric(8,2) NOT NULL DEFAULT 0;

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS payroll_advanced_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS payroll_duty_hours numeric(4,1) NOT NULL DEFAULT 12
        CHECK (payroll_duty_hours > 0 AND payroll_duty_hours <= 24),
    ADD COLUMN IF NOT EXISTS payroll_break_minutes integer NOT NULL DEFAULT 60
        CHECK (payroll_break_minutes >= 0 AND payroll_break_minutes < 1440),
    ADD COLUMN IF NOT EXISTS payroll_duty_start_time text NOT NULL DEFAULT '09:00'
        CHECK (payroll_duty_start_time ~ '^\d{2}:\d{2}$'),
    ADD COLUMN IF NOT EXISTS payroll_late_grace_minutes integer NOT NULL DEFAULT 15
        CHECK (payroll_late_grace_minutes >= 0 AND payroll_late_grace_minutes <= 240),
    ADD COLUMN IF NOT EXISTS payroll_weekly_off_day text NOT NULL DEFAULT 'friday'
        CHECK (payroll_weekly_off_day IN
               ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')),
    ADD COLUMN IF NOT EXISTS payroll_ot_multiplier numeric(4,2) NOT NULL DEFAULT 1
        CHECK (payroll_ot_multiplier > 0 AND payroll_ot_multiplier <= 5),
    ADD COLUMN IF NOT EXISTS payroll_refreshment_default_paisa integer NOT NULL DEFAULT 0
        CHECK (payroll_refreshment_default_paisa >= 0),
    ADD COLUMN IF NOT EXISTS payroll_refreshment_mode text NOT NULL DEFAULT 'per_day'
        CHECK (payroll_refreshment_mode IN ('monthly', 'per_day')),
    ADD COLUMN IF NOT EXISTS payroll_advance_cap_percent integer NOT NULL DEFAULT 25
        CHECK (payroll_advance_cap_percent >= 0 AND payroll_advance_cap_percent <= 100);

INSERT INTO _meta.schema_version (version, description)
VALUES (191, 'Advanced payroll (T10, owner Dec 2 2026): employee_profiles += duty_hours (12), break_minutes (60), overtime_enabled (per-employee tick, default off), refreshment_paisa (0), refreshment_mode (per_day|monthly); salary_sheet_lines += overtime_hours, overtime_paisa, refreshment_paisa, worked_hours (all default 0); tenant_settings += payroll_advanced_enabled (default false — master gate so restaurant payroll stays byte-identical), payroll_duty_hours/break/duty_start_time/late_grace/weekly_off_day (friday)/ot_multiplier (1)/refreshment default+mode/advance_cap_percent (25). No new tables; RLS+grants inherited.')
ON CONFLICT (version) DO NOTHING;
