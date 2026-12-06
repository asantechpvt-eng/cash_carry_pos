-- ============================================================================
-- AsanTech POS — 068: Service charge & tax on dine-in orders only (opt-in)
-- ============================================================================
-- Builds on 067 (schema v67). Renumbered 056 -> 068 on 20 Oct 2026: the
-- retail production line took 056-067 when the missing-features ship
-- renumbered its own migrations, so the original 056 slot collided with
-- an already-applied production migration. On a database that applied
-- the old 056 file (staging), the column add below is a no-op
-- (IF NOT EXISTS) and only the version 68 row is new.
-- Owner order, 20 Oct 2026: "service charges
-- or tax just dine pr lgana hai — delivery, or takeaway pr tax 0 hona
-- chahye." A restaurant that charges for the dine-in experience (table
-- service, GST on served food) does not want those charges on a takeaway
-- or delivery bill.
--
--   tenant_settings.charges_dine_in_only — boolean, DEFAULT false:
--     false = today's behaviour for every existing tenant (service
--       charges follow each charge's own applies_to; tax follows the
--       tax profiles — on every order type).
--     true  = for THIS tenant, any order whose type is not dine_in
--       (takeaway, delivery, service, drive_thru) is priced with NO
--       service charges and NO tax: the billing config loads with an
--       empty charge list and a 0 rate for every profile, and any
--       per-bill percent override is forced to 0 server-side, so no
--       API or offline-sync path can price them back in. Dine-in
--       orders price exactly as before.
--
-- The rule lives in the tenant-aware billing layer (lib/till.ts
-- loadBillingConfig / prepareOrder / appendRoundToOrder, via the pure
-- helpers in lib/dine-in-charges.ts) — the shared billing engine is
-- untouched, and orders rung before the switch keep their stored
-- figures (history is never rewritten).
--
-- Written only through PUT /api/settings/general (owner + PIN), from
-- Settings → Charges. No RLS change — tenant_settings already carries
-- the tenant policy.

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS charges_dine_in_only boolean NOT NULL DEFAULT false;

INSERT INTO _meta.schema_version (version, description)
VALUES (68, 'Dine-in only charges: tenant_settings.charges_dine_in_only (default false = charges/tax on every order type as before; true = service charges and tax price at 0 on every non-dine-in order type, per-bill percent overrides forced to 0 server-side)')
ON CONFLICT (version) DO NOTHING;
