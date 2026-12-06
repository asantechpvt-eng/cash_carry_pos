-- ============================================================================
-- AsanTech POS — 161: Bakery / department-store settings, part 2
-- (Bakery + Department Store pack, Phase B/D5, Step 2)
-- ============================================================================
-- Spec §5 (spec migration 152 — D1 shift spec 152 → file 151;
-- Nov 9 merge renumber 151 → 161). Adds ONLY the three remaining columns to
-- tenant_settings (fixed-column table, same pattern as
-- retail-wave1-settings):
--
--   bakery_auto_transfer_on_complete boolean NOT NULL DEFAULT false
--     — D5 is a setting only: explicit transfer stays the default
--     and NO auto-transfer behaviour is wired in D5.
--   dept_scheme_scope  text NOT NULL DEFAULT 'chain'
--     CHECK (dept_scheme_scope IN ('chain', 'branch'))
--   dept_loyalty_scope text NOT NULL DEFAULT 'chain'
--     CHECK (dept_loyalty_scope IN ('chain', 'branch'))
--     — default chain-wide; department-scoped schemes are NOT in
--     scope (Phase 5 only if the owner asks).
--
-- The two bakery settings columns (bakery_karkhana_enabled,
-- bakery_shelf_life_default_days) ALREADY landed in D1's migration
-- 154 — they are NOT re-added here (a duplicate-column error would
-- break the migration chain).
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS bakery_auto_transfer_on_complete boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS dept_scheme_scope text NOT NULL DEFAULT 'chain'
        CHECK (dept_scheme_scope IN ('chain', 'branch')),
    ADD COLUMN IF NOT EXISTS dept_loyalty_scope text NOT NULL DEFAULT 'chain'
        CHECK (dept_loyalty_scope IN ('chain', 'branch'));

INSERT INTO _meta.schema_version (version, description)
VALUES (161, 'Bakery / department-store settings part 2 (Bakery + Department Store pack Phase B/D5): tenant_settings gains bakery_auto_transfer_on_complete (default false, setting only — no auto-transfer behaviour in D5) + dept_scheme_scope + dept_loyalty_scope (both chain|branch, default chain); the two bakery columns from the D5 settings step already landed in 154 and are not re-added')
ON CONFLICT (version) DO NOTHING;
