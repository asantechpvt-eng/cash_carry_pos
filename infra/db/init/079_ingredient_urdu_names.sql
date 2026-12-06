-- ============================================================================
-- AsanTech POS — 079: Urdu names for ingredients (Train 42, gap G13)
-- ============================================================================
-- Builds on 078 (schema v78). Menu items have carried an optional
-- Urdu name since 018; ingredients never did, so the staff-facing
-- inventory surfaces (My Section, the demand pickers) were
-- English-only — the tandoor helper who knows "آٹا" faster than
-- "Flour (Atta)" had to guess.
--
--   ingredients.name_ur — nullable Urdu name. NULL = the ingredient
--   shows with its English name everywhere, exactly as today. Set =
--   staff-facing pickers and My Section show it UNDER the English
--   name (the English name stays primary — it is what recipes,
--   reports and the ledger speak). Owner/manager views are
--   unchanged apart from the form field that maintains it.
--
-- No RLS change — ingredients already carries the tenant isolation
-- policy, and the column rides it.
-- ============================================================================

ALTER TABLE ingredients
    ADD COLUMN IF NOT EXISTS name_ur text;

INSERT INTO _meta.schema_version (version, description)
VALUES (79, 'Ingredient Urdu names (G13): ingredients.name_ur nullable — staff-facing pickers + My Section show it under the English name when present; NULL behaves exactly as before')
ON CONFLICT (version) DO NOTHING;
