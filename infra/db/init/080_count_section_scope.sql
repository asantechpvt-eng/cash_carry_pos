-- ============================================================================
-- AsanTech POS — 080: Section-scoped stock counts (desi pack, Train 43 / G12)
-- ============================================================================
-- Builds on 079 (schema v79). A stock count used to be all-or-nothing:
-- opening one prefilled EVERY active ingredient, so a section's evening
-- count of 25 BBQ items meant wading through the whole catalogue
-- (inventory-premium-customization-design.md G12). The owner-facing fix:
-- a count may be scoped to ONE kitchen section (or stay all-sections,
-- which is what a NULL section_id means — every pre-080 count and every
-- count opened without a scope keeps behaving exactly as before).
--
--   stock_counts.section_id  uuid NULL → inventory_sections(id)
--     — the count's scope. Lines are prefilled only for the section's
--       active ingredients; the save path refuses lines outside the
--       scope, so a scoped count can never touch another section's
--       stock. ON DELETE SET NULL: deleting a section widens its old
--       counts' recorded scope to "all sections" in name only — the
--       lines themselves (the record of what was counted) never move.
--
-- The one-open-count rule changes shape, deliberately: the invariant
-- it protects is "no ingredient is ever inside two open counts" (the
-- stuck-in-progress / double-variance failure). With scopes, two
-- DIFFERENT sections hold disjoint ingredient sets, so their counts
-- may be open at the same time (the design's Sunday-night example:
-- Tandoor and BBQ count the same evening); an all-sections count
-- still excludes every other open count, and a section count excludes
-- an open all-sections count — that cross-check lives in
-- lib/inventory.ts findOpenCountConflict (a unique index cannot
-- express it), while this index keeps the same-scope guarantee in
-- the schema: one open count per (tenant, branch, scope), with the
-- NULL scope folded to the zero uuid so all-sections counts are
-- covered too.
--
-- No RLS change — stock_counts already carries its tenant policy
-- (008); this is a plain column add plus the index swap.
-- ============================================================================

ALTER TABLE stock_counts
    ADD COLUMN IF NOT EXISTS section_id uuid
        REFERENCES inventory_sections (id) ON DELETE SET NULL;

DROP INDEX IF EXISTS uq_stock_counts_one_open_per_branch;

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_counts_one_open_per_branch_scope
    ON stock_counts (tenant_id, branch_id,
                     COALESCE(section_id, '00000000-0000-0000-0000-000000000000'::uuid))
    WHERE status = 'open';

INSERT INTO _meta.schema_version (version, description)
VALUES (80, 'Section-scoped stock counts (desi pack, Train 43 / G12): stock_counts.section_id (nullable scope → inventory_sections; NULL = all sections, the pre-080 behaviour). Scoped counts prefill only the section''s active ingredients and the save path refuses out-of-scope lines; section staff count their own section end-to-end from My Section (same open/save/close machinery, money fields stripped for roles outside the stock-value set). One-open rule becomes one-open-per-(branch, scope): the unique index folds NULL scope to the zero uuid, and lib/inventory.ts findOpenCountConflict adds the cross-scope check (an all-sections count excludes any other open count and vice versa) so no ingredient is ever inside two open counts')
ON CONFLICT (version) DO NOTHING;
