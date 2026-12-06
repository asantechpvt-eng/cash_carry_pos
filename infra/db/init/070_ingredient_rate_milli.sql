-- ============================================================================
-- AsanTech POS — 070: Exact ingredient rates — milli-paisa per base unit
-- ============================================================================
-- Builds on 001–069.
--
-- THE PROBLEM (owner requirement: "koi ghalti na ho" — no error in the
-- rates): ingredients.cost_per_unit_paisa (008) stores the standing
-- rate as INTEGER paisa per BASE unit (per gram / ml / pc). Fresh-item
-- rates are typed daily in Rs per kg / per pack, and most do not
-- divide into whole paisa per gram: chicken at Rs 495/kg is
-- 49.5 paisa/g, which the old save rounded once to 50 paisa/g — the
-- system then costed every recipe, stock value and sale as if chicken
-- cost Rs 500/kg (mutton Rs 1,275/kg became Rs 1,280/kg). A ~1%
-- systematic drift on the owner's most-edited numbers.
--
-- THE FIX: cost_rate_milli_paisa — the rate in THOUSANDTHS of a paisa
-- per base unit (BIGINT). Rs 495/kg stores as 49,500; Rs 1,275/kg as
-- 127,500; a pack price like Rs 8,500 per 16,000 g as 53,125 — all
-- EXACT, because rate entry converts as
--   milli = round(Rs x 100 x 1000 / base-units-per-buys-in-unit)
-- and any rate with up to 3 decimal places per base unit is exact.
-- All money stays integer: milli-paisa is an integer count of a
-- smaller unit, never a float. Downstream, a value is computed as
-- round(qty x milli / 1000) — ONE rounding, at exactly the place the
-- old code rounded qty x paisa (per recipe line, per stock movement).
--
-- cost_rate_milli_paisa is the SOURCE OF TRUTH from this migration
-- on. cost_per_unit_paisa stays as a compatibility shadow: every
-- write path keeps it equal to round(milli / 1000), so any reader
-- that has not migrated yet sees at most the old ≤½-paisa rounding,
-- never a stale or missing rate.
--
-- BACKFILL: milli = legacy x 1000, so every existing rate is
-- preserved EXACTLY as it effectively was (Rs 500/kg-effective stays
-- Rs 500/kg). The UPDATE is guarded to rows where milli is still 0
-- while the legacy rate is positive — a state the new write paths
-- can never produce (legacy >= 1 implies milli >= 500) — so the
-- statement is safe even if it were ever re-run, and it doubles as
-- the repair for rows restored from a pre-070 backup.
-- ============================================================================

ALTER TABLE ingredients
    ADD COLUMN IF NOT EXISTS cost_rate_milli_paisa bigint NOT NULL DEFAULT 0
    CHECK (cost_rate_milli_paisa >= 0);

UPDATE ingredients
   SET cost_rate_milli_paisa = cost_per_unit_paisa::bigint * 1000
 WHERE cost_rate_milli_paisa = 0
   AND cost_per_unit_paisa > 0;

INSERT INTO _meta.schema_version (version, description)
VALUES (70, 'Exact ingredient rates: ingredients.cost_rate_milli_paisa (thousandths of a paisa per base unit, BIGINT) is the rate source of truth — Rs 495/kg now stores exactly (49,500) instead of rounding to Rs 500/kg-effective; backfilled x1000 from cost_per_unit_paisa, which remains as a round(milli/1000) compatibility shadow kept in sync by every write path')
ON CONFLICT (version) DO NOTHING;
