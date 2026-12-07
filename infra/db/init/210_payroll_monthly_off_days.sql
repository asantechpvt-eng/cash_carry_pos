-- ============================================================================
-- AsanTech POS — 210: Payroll off options (owner Dec 7, 2026)
-- "payroll m weekly mn none b add kro or moth m jis din ka b off
-- rkhna chahyn uska option add kro wasy 15 din k bd off hota h ak
-- or moth m 2 off hoty"
-- ============================================================================
-- (1) Weekly off "none": the 191 CHECK only allowed the seven
-- weekday keys, so a tenant with no weekly off at all could not say
-- so. The CHECK is dropped and re-added with 'none' included.
-- Existing values are untouched (Friday stays Friday until the
-- owner changes it in Payroll Settings).
-- (2) Monthly off days: new tenant_settings column
-- payroll_monthly_off_days (integer[] of day-of-month numbers 1-31,
-- default {15,31} — the 15th and month end, 2 offs a month; 31
-- means the LAST day of the month, so February's month-end off is
-- the 28th/29th). Off days behave like the weekly off in the month
-- register (OFF code), the attendance summary and auto-absent:
-- never an absence, never a deduction. A present day on an off day
-- still counts present.
-- Idempotent: staging already carries this column from the earlier
-- unshipped 197 draft (default {16,30}); rows still on that exact
-- draft default move to {15,31}. Owner-picked values never change.
-- ============================================================================

ALTER TABLE tenant_settings
    DROP CONSTRAINT IF EXISTS tenant_settings_payroll_weekly_off_day_check;
ALTER TABLE tenant_settings
    ADD CONSTRAINT tenant_settings_payroll_weekly_off_day_check
        CHECK (payroll_weekly_off_day IN
               ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'none'));

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS payroll_monthly_off_days integer[] NOT NULL DEFAULT '{15,31}';

ALTER TABLE tenant_settings
    ALTER COLUMN payroll_monthly_off_days SET DEFAULT '{15,31}';

UPDATE tenant_settings
   SET payroll_monthly_off_days = '{15,31}'
 WHERE payroll_monthly_off_days = '{16,30}';

INSERT INTO _meta.schema_version (version, description)
VALUES (210, 'Payroll off options (owner Dec 7): weekly off gains ''none'' (no weekly off); new payroll_monthly_off_days integer[] default {15,31} — 15th and month end (31 = last day of month, Feb-safe), 2 offs a month. Off days read OFF in the register/summary and never count as absent or auto-absent; no deduction. Existing weekly-off values untouched.')
ON CONFLICT (version) DO NOTHING;
