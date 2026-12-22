-- 259: Shop-wide slip design (owner Dec 22, 2026: "slip template
-- apply nahi ho raha"). The template/design was saved only in
-- the browser localStorage of the PC where the owner picked it,
-- so a slip printed from any other PC / counter / the offline
-- app kept the old Classic design. The design (template, font,
-- logo, margins, header/footer lines) now also lives shop-wide
-- in tenant_settings.retail_slip_design: every print path reads
-- it from the server, and tenant_settings already syncs live
-- <-> offline both ways, so the offline main and counters get
-- the same design. Printer NAMES stay per-PC (never synced).

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_slip_design jsonb;

INSERT INTO _meta.schema_version (version, description)
VALUES (259, 'Shop-wide slip design in tenant_settings.retail_slip_design so the selected slip template applies on every PC/counter/offline, not only the browser that picked it (owner Dec 22)')
ON CONFLICT (version) DO NOTHING;
