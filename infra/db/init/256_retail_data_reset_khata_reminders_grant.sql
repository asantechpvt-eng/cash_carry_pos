-- ============================================================================
-- AsanTech POS — 256: Data Reset khata_reminders grant fix
-- (owner Dec 21, 2026: live Data Reset -> Request failed (500))
-- ============================================================================
-- Root cause: migration 203 created khata_reminders with only
-- GRANT SELECT, INSERT to pos_app. Data Reset (Customers + Credit
-- tick) snapshots then DELETEs khata_reminders rows inside its one
-- transaction, so Postgres refused with 42501 "permission denied
-- for table khata_reminders" and the whole reset rolled back
-- (no partial clear — but the owner only saw a raw 500).
-- Every other table the reset touches already allows DELETE for
-- pos_app; this grants the same UPDATE, DELETE here so the reset
-- and its restore work like every other category. RLS tenant
-- isolation on the table is unchanged. No data is touched.
-- ============================================================================

GRANT UPDATE, DELETE ON khata_reminders TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (256, 'Data Reset fix (owner Dec 21): GRANT UPDATE, DELETE on khata_reminders to pos_app — migration 203 granted only SELECT, INSERT, so a Customers + Credit data reset died with permission denied (42501) and rolled back as a raw 500. RLS unchanged, no data touched.')
ON CONFLICT (version) DO NOTHING;
