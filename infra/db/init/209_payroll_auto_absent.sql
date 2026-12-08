-- ============================================================================
-- AsanTech POS — 209: Auto-absent + absence deduction (owner order
-- Dec 8, 2026 ~03:25 PKT: fingerprint machine attendance, IN + OUT
-- once a day, "absent par auto salary deduction")
-- ============================================================================
-- A past workday with NO attendance record counts as absent
-- automatically and deducts at the existing payroll basis (monthly
-- salary / salary_basis_days, default 30; per-day staff simply earn
-- nothing for the day). The derivation lives in code
-- (lib/payroll-math.ts autoAbsentDates) and is NEVER written as an
-- attendance row: a correction, a manual mark, approved leave, or a
-- late-arriving device punch creates a record and the day stops
-- being auto-absent — precedence correction > manual/leave > device
-- > auto-absent, with nothing ever overwritten. Weekly-off days,
-- approved leave, today/future days and pre-joining days are
-- skipped. It runs only while advanced payroll is ON, so a tenant
-- with the gate OFF keeps byte-identical figures.
--
-- This migration only adds the reporting split on the salary sheet
-- line, so the Payroll Run preview (and the frozen finalized sheet)
-- shows how much of days_absent was auto-absent. Existing lines
-- default to 0 — their figures do not change.
-- ============================================================================

ALTER TABLE salary_sheet_lines
    ADD COLUMN IF NOT EXISTS auto_absent_days numeric NOT NULL DEFAULT 0;

INSERT INTO _meta.schema_version (version, description)
VALUES (209, 'Auto-absent + absence deduction (owner Dec 8): salary_sheet_lines += auto_absent_days (default 0) — the auto-absent split of days_absent for the Payroll Run preview and finalized sheet. The derivation itself is code-only (past workdays with no record, advanced payroll ON, weekly-off/leave/today/future/pre-joining skipped, never written as a row so corrections and late device punches always win); no attendance data changes.')
ON CONFLICT (version) DO NOTHING;
