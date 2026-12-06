-- ============================================================================
-- AsanTech POS — 043: Desi menu fields (Desi Restaurant Pack Phase 1, Step B)
-- ============================================================================
-- Builds on 042 (desi_restaurant business type). Two additive columns on
-- menu_items, used ONLY by desi_restaurant tenants whose desi pack keys
-- are on (the app gates every read/write on business_type FIRST, then
-- the feature rows — see lib/business-type.ts / lib/features.ts):
--
--   kitchen_section — which kitchen section cooks this item, so the
--                     KDS ticket and the printed KOT slip can badge /
--                     group lines by section. NULL = unset, which the
--                     app reads as "general". Allowed values are
--                     APP-ENFORCED (lib/desi-menu.ts is the single
--                     source) and mirrored by the CHECK below:
--                       karahi, bbq, tandoor, rice, chinese, general
--                     Controlled by feature key desi_kitchen_sections.
--   is_signature    — the house-signature flag (KKR pattern: Ranja
--                     Gosht and friends). false for every existing row.
--                     Controlled by feature key desi_signature.
--
-- Existing rows and non-desi tenants: kitchen_section stays NULL and
-- is_signature stays false; no backfill is needed or performed, and
-- the menu API neither writes nor returns these columns for a tenant
-- whose business type / feature state does not allow them.
-- No RLS change — menu_items already carries the tenant policy.

ALTER TABLE menu_items
    ADD COLUMN IF NOT EXISTS kitchen_section text NULL;

ALTER TABLE menu_items
    ADD COLUMN IF NOT EXISTS is_signature boolean NOT NULL DEFAULT false;

-- Allowed-values CHECK, added only when not already present (named
-- explicitly so a re-run of this file is a no-op).
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'menu_items_kitchen_section_check'
           AND conrelid = 'menu_items'::regclass
    ) THEN
        ALTER TABLE menu_items
            ADD CONSTRAINT menu_items_kitchen_section_check
            CHECK (kitchen_section IS NULL OR kitchen_section IN
                   ('karahi', 'bbq', 'tandoor', 'rice', 'chinese', 'general'));
    END IF;
END $$;

INSERT INTO _meta.schema_version (version, description)
VALUES (43, 'Desi menu fields (Desi Restaurant Pack Phase 1, Step B): menu_items.kitchen_section (text NULL; app-enforced + CHECK values karahi/bbq/tandoor/rice/chinese/general; NULL = unset/general) for KDS/KOT section grouping under desi_kitchen_sections, and menu_items.is_signature (boolean NOT NULL DEFAULT false) under desi_signature — desi_restaurant tenants only, gated in the app; existing rows untouched')
ON CONFLICT (version) DO NOTHING;
