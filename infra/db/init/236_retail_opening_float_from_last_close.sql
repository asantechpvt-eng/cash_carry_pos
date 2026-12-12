-- AsanTech POS — 236: Opening float locked to last close (owner Dec 12, 2026)
-- ============================================================================
-- Owner: "shift opening float usi sy open ho jitni payement sy close
-- kia hai ...or ye feature setting mn b option dyna h owner ko k wo
-- agr ye setting bnd krna chahy to kr skta h but bydefaut session
-- utny pasy sy e open ho skta jitny sy close kia ho".
--
-- New tenant_settings flag, ON by default. While ON, the next
-- session's opening float must equal the cash kept from the last
-- close (next_float_paisa = counted cash − bank deposit, so the
-- COUNTED cash wins, never the expected figure — the counted cash
-- is what is physically in the drawer). The session route enforces
-- it server-side; the SessionCard locks the field. When the owner
-- turns the setting OFF, the float field is freely editable again.
-- No previous close (first ever session) => no lock, Rs 0 default.
-- ============================================================================

ALTER TABLE tenant_settings
  ADD COLUMN IF NOT EXISTS retail_opening_float_from_last_close boolean NOT NULL DEFAULT true;

INSERT INTO _meta.schema_version (version, description)
VALUES (236, 'Opening float from last close setting (owner Dec 12): next session float locked to counted-kept cash, owner toggle default ON')
ON CONFLICT (version) DO NOTHING;
