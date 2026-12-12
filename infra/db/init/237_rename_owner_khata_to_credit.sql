-- AsanTech POS — 237: Rename Owner Khata display names to Owner Credit (owner Dec 12, 2026)
-- ============================================================================
-- Standing rule (owner Dec 5, restated Dec 12): no Roman Urdu anywhere in
-- the Cash & Carry software — simple English only. The "Owner Khata"
-- tender and the reserved "Owner (Personal Khata)" customer are
-- system-created rows (matched everywhere by the is_owner_khata flag,
-- never by name), but their names ARE the labels the till, bills and
-- reports show. Code now calls them "Owner Credit" /
-- "Owner (Personal Credit)" (owner-khata-core.ts); this migration
-- renames the live rows + the reserved customer's system note so the
-- screens show the new names. Historical payment snapshots
-- (method_name_snapshot) are deliberately NOT rewritten — old bills
-- keep the name they were paid under.
-- ============================================================================

-- The 1100 head is a system account name shown in Accounts, journal
-- lines and reports: "Khata Receivable" -> "Credit Receivable".
-- ensureChartOfAccounts is insert-only (ON CONFLICT DO NOTHING), so
-- the seed rename alone would not rename existing rows.
UPDATE accounts
   SET name = 'Credit Receivable'
 WHERE code = '1100' AND name = 'Khata Receivable';

UPDATE payment_methods
   SET name = 'Owner Credit'
 WHERE is_owner_khata = true AND name = 'Owner Khata';

UPDATE customers
   SET name = 'Owner (Personal Credit)',
       notes = 'The owner''s personal credit — bills the owner charges to himself land here. Managed from Staff Self Orders → Owner Credit.'
 WHERE is_owner_khata = true AND name = 'Owner (Personal Khata)';

INSERT INTO _meta.schema_version (version, description)
VALUES (237, 'Rename Owner Khata tender + reserved customer to Owner Credit (owner Dec 12 Roman Urdu sweep); historical payment snapshots untouched')
ON CONFLICT (version) DO NOTHING;
