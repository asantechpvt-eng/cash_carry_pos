-- ============================================================================
-- AsanTech POS — 075: Tenant-customizable stock reason chips (Train 40, G10)
-- ============================================================================
-- Builds on 074 (schema v74). Wastage and stock-adjustment reasons were
-- typed free text in the Inventory forms ("spoilt" / "spoiled" / "kharab"
-- fragmenting every wastage report, and slow typing on a phone). This
-- migration adds only the tenant's quick-pick list:
--
--   tenant_settings.stock_reason_chips — jsonb array of short labels,
--     e.g. ["Spoiled","Expired","Damaged","Dropped / breakage",
--           "Staff meal","Counting correction"].
--
-- NULL — every tenant that has never opened Settings → Stock Reasons —
-- means the product defaults in lib/stock-reasons.ts. The list is a
-- label convenience ONLY: the forms show the labels as one-tap chips
-- above the reason box, free text stays allowed, and the chosen text
-- lands in the movement's note exactly as typed text did before.
-- Movement kinds, quantities, approvals and audit are untouched.
--
-- No generic key-value settings store exists on tenant_settings (every
-- preference so far is a typed column: 020 radar thresholds, 029 home
-- widgets, 045 brand colour, 050 kitchen mode, 068 dine-in charges),
-- so a new list needs its own column — hence this migration. Written
-- only through PUT /api/inventory/reasons (owner/supervisor), from
-- Settings → Stock Reasons. No RLS change — tenant_settings already
-- carries the tenant policy.
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS stock_reason_chips jsonb;

INSERT INTO _meta.schema_version (version, description)
VALUES (75, 'Stock reason chips (Train 40 G10): tenant_settings.stock_reason_chips jsonb array of tenant-customizable quick reasons for wastage/adjustment forms (NULL = product defaults in lib/stock-reasons.ts; labels only — movement kinds, quantities, approvals and audit unchanged, free text still allowed)')
ON CONFLICT (version) DO NOTHING;
