-- ============================================================================
-- AsanTech POS — 156: Bakery product flags (Bakery + Department Store
-- pack, Phase B/D1, Step 3)
-- ============================================================================
-- Builds on 001–155. Two new columns on the shared products table
-- (036), both defaulted so every existing row — retail included —
-- keeps exactly today's behaviour:
--
--   is_sellable boolean NOT NULL DEFAULT true — raw materials
--     (maida, cheeni, ghee, anda, yeast, …) are rows in the shared
--     products table with is_sellable = false. The counter catalog
--     filters is_sellable = true, so raw materials never appear on
--     the counter and can never be sold (spec §4.1). Plain retail
--     rows are all true by default, so retail is unchanged.
--   shelf_life_days integer NULL — finished bakery goods auto-expire
--     this many days after production (D4: expiry_date = production
--     date + shelf_life_days). NULL = no auto-expiry (raw materials,
--     non-perishables). CHECK guards the range (1–3650 days).
--
-- No backfill, no new tables, no RLS change (products already
-- tenant-isolated since 036).
-- ============================================================================

ALTER TABLE products
    ADD COLUMN IF NOT EXISTS is_sellable boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS shelf_life_days integer NULL
        CHECK (shelf_life_days IS NULL OR (shelf_life_days > 0 AND shelf_life_days <= 3650));

INSERT INTO _meta.schema_version (version, description)
VALUES (156, 'Bakery product flags (Bakery + Department Store pack Phase B/D1): products.is_sellable boolean NOT NULL DEFAULT true (raw materials are products with is_sellable = false; counter catalog filters them out) + products.shelf_life_days integer NULL CHECK 1..3650 (finished goods auto-expiry, used by karkhana production in D4); all existing rows default to sellable with no auto-expiry, so retail is unchanged')
ON CONFLICT (version) DO NOTHING;
