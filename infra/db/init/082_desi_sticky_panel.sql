-- ============================================================================
-- AsanTech POS — 082: Desi till sticky order panel (settings toggle)
-- ============================================================================
-- Builds on 081 (schema v81). Owner order, 24 Oct 2026: the Desi till's
-- order panel became sticky with its own internal scroll (branch
-- desi-sidebar-sticky — the panel pins under the app header at lg and
-- its full content scrolls INSIDE the column, so the whole sidebar
-- stays reachable at short viewports; arrangement, contents and order
-- unchanged). The owner approved that behaviour AND ordered it behind
-- a Settings switch: "setting mn b ye feature daal dyna — agr sidebar
-- sticky krna chaho to setting sy on kr lyn, agr ni krna chaho to
-- setting sy off kr dyn."
--
--   tenant_settings.desi_sticky_panel — boolean, DEFAULT true:
--     true  = the sticky panel (the owner's approved behaviour is the
--       out-of-box behaviour — a tenant that never touches the switch
--       gets it; existing rows take the column DEFAULT true here).
--     false = the panel renders exactly as it did before the sticky
--       change (natural height, lines scroll in their own region).
--
-- A Desi Restaurant Pack field like brand_color (045): the general
-- settings payload carries the key only for desi_restaurant tenants,
-- and a write from any other business type is refused at the API.
-- Written only through PUT /api/settings/general (owner + PIN), from
-- Settings → Display. Read by the till through the same settings
-- payload (an ABSENT key — a payload written before 082 — resolves
-- ON, never OFF). No RLS change — tenant_settings already carries
-- the tenant policy.

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS desi_sticky_panel boolean NOT NULL DEFAULT true;

INSERT INTO _meta.schema_version (version, description)
VALUES (82, 'Desi till sticky order panel: tenant_settings.desi_sticky_panel (default true = the owner-approved sticky panel with internal scroll; false = the pre-sticky natural-height panel; Desi Restaurant Pack field — payload carries it only for desi_restaurant tenants, written via Settings → Display through PUT /api/settings/general)')
ON CONFLICT (version) DO NOTHING;
