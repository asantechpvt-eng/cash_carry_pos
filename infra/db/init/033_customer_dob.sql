-- ============================================================================
-- AsanTech POS — 033: Customer date of birth
-- ============================================================================
-- Final number 033, assigned at finisher merge time (landed set on main:
-- 029 display, 030 feedback, 031 staff pack, 032 prep minutes, 034
-- notifications; 033 was the one free slot).
--
-- Builds on 001–032. Owner request
-- (Oct 15 2026, with his screenshot of the Customers "New customer"
-- form): an OPTIONAL date of birth on the customer record.
--
--   customers.date_of_birth — date, NULL = not set. Purely additive;
--   every existing customer keeps NULL. The API validates (real
--   calendar date, not in the future, year >= 1900) before anything is
--   written; the column itself stays a plain nullable date.
--
-- Deliberately NOT here: no birthday campaigns/targeting (out of
-- scope), no backfill, no index (nothing queries by DOB yet).
-- ============================================================================

ALTER TABLE customers
    ADD COLUMN IF NOT EXISTS date_of_birth date;

INSERT INTO _meta.schema_version (version, description)
VALUES (33, 'Customer date of birth: customers.date_of_birth (nullable date, optional; API-validated: real date, not future, year >= 1900)')
ON CONFLICT (version) DO NOTHING;
