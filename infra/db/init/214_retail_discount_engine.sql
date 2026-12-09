-- ============================================================================
-- AsanTech POS — 214: Discount engine — Happy Hours + category
-- Buy X Get Y (owner Dec 9, 2026 "han bna do", Nimbus copy 2/5).
--
-- retail_schemes gains the 'happy_hours' type (config carries
-- happyDays / happyFrom / happyTo Asia-Karachi + percent or
-- amountPaisa + optional productId/category/branchId). Category
-- Buy X Get Y and branch scope ride the existing config jsonb —
-- no columns needed for them.
--
-- retail_sale_items.scheme_name: the scheme behind the line's
-- saving (or, on a Buy X Get Y free line, the scheme that
-- granted it), snapshotted at sale time so the Discounted Items
-- report names the scheme per line forever.
--
-- retail_sale_schemes.free_value_paisa: the free-unit slice of
-- discount_paisa (which keeps folding discount + free value for
-- existing readers), so the slip's YOU HAVE SAVED can add free
-- value to the money discount without double-counting.
-- ============================================================================

ALTER TABLE retail_schemes DROP CONSTRAINT IF EXISTS retail_schemes_type_check;
ALTER TABLE retail_schemes
    ADD CONSTRAINT retail_schemes_type_check
    CHECK (type IN ('buy_x_get_y', 'bundle', 'percent_off', 'flat_off', 'happy_hours'));

ALTER TABLE retail_sale_items
    ADD COLUMN IF NOT EXISTS scheme_name text;

ALTER TABLE retail_sale_schemes
    ADD COLUMN IF NOT EXISTS free_value_paisa bigint NOT NULL DEFAULT 0
        CHECK (free_value_paisa >= 0);

INSERT INTO _meta.schema_version (version, description)
VALUES (214, 'Discount engine (owner Dec 9, Nimbus copy 2/5): retail_schemes type happy_hours (Karachi days+window in config jsonb; category Buy X Get Y pooled cheapest-free + branch scope also config), retail_sale_items.scheme_name snapshot, retail_sale_schemes.free_value_paisa split for slip YOU HAVE SAVED.')
ON CONFLICT (version) DO NOTHING;
