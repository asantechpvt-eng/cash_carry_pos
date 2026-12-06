-- ============================================================================
-- AsanTech POS — 054: Customizable ingredients & recipes ("Other" fields)
-- ============================================================================
-- Builds on 053. The owner's rule for this pass: everything must stay
-- customizable for the restaurant — wherever a predefined field does
-- not cover what a kitchen actually has, the user can type their own
-- under "Other…" and it becomes part of their record.
--
--   ingredients.category            — free-text category the tenant
--     defines themself (the picker offers the tenant's existing
--     categories + "Other…"; a typed one is saved on the ingredient
--     and so shows up in the picker from then on). NULL = uncategorised,
--     which is every existing row.
--   ingredients.purchase_unit_label — the pack the owner actually buys
--     in (tin, bottle, dozen, a typed custom label…). Purely a label +
--     the factor below; the stock ledger never sees it.
--   ingredients.purchase_unit_qty   — how many BASE units (g/ml/pcs)
--     one purchase unit holds, so the purchase-order flow can accept
--     quantities in purchase units and convert to base before writing.
--     NULL (with a NULL label) = no purchase unit, every existing row.
--   ingredients.custom_details      — repeatable {label, value} rows
--     (Brand, Storage, Shelf life…) the tenant adds themself. JSON,
--     validated app-side (lib/inventory.ts parseCustomDetails).
--   recipes.custom_details          — the same repeatable rows at
--     recipe level (Chef note, Serving style…).
--   recipe_lines gains "Other" lines: a component that is NOT an
--     inventory ingredient (free-text name + its own unit + an optional
--     per-unit cost). kind = 'other', ingredient_id NULL. Other lines
--     count into the recipe's displayed cost but NEVER deduct stock —
--     sale-time deduction reads only kind='ingredient' lines (the
--     ledger is untouched by this migration: no new movement kinds, no
--     change to any existing row's meaning).
--
-- Existing rows: kind defaults to 'ingredient' and every custom column
-- defaults empty/NULL, so pre-054 recipes and ingredients behave
-- byte-identically (proven by the unchanged deduction path + tests).
-- No RLS change — all three tables already carry the tenant policy.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Ingredients: category, purchase unit, custom details
-- ----------------------------------------------------------------------------
ALTER TABLE ingredients
    ADD COLUMN IF NOT EXISTS category text NULL;

ALTER TABLE ingredients
    ADD COLUMN IF NOT EXISTS purchase_unit_label text NULL;

ALTER TABLE ingredients
    ADD COLUMN IF NOT EXISTS purchase_unit_qty numeric(14,3) NULL;

ALTER TABLE ingredients
    ADD COLUMN IF NOT EXISTS custom_details jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE ingredients
    DROP CONSTRAINT IF EXISTS ingredients_purchase_unit_pair;
ALTER TABLE ingredients
    ADD CONSTRAINT ingredients_purchase_unit_pair CHECK (
      (purchase_unit_label IS NULL AND purchase_unit_qty IS NULL)
      OR (purchase_unit_label IS NOT NULL AND purchase_unit_qty IS NOT NULL
          AND purchase_unit_qty > 0)
    );

CREATE INDEX IF NOT EXISTS idx_ingredients_tenant_category
    ON ingredients (tenant_id, category) WHERE category IS NOT NULL;

-- ----------------------------------------------------------------------------
-- Recipes: custom details
-- ----------------------------------------------------------------------------
ALTER TABLE recipes
    ADD COLUMN IF NOT EXISTS custom_details jsonb NOT NULL DEFAULT '[]'::jsonb;

-- ----------------------------------------------------------------------------
-- Recipe lines: "Other" (non-inventory) lines
-- ----------------------------------------------------------------------------
ALTER TABLE recipe_lines
    ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'ingredient';

ALTER TABLE recipe_lines
    ADD COLUMN IF NOT EXISTS custom_name text NULL;

ALTER TABLE recipe_lines
    ADD COLUMN IF NOT EXISTS custom_unit text NULL;

ALTER TABLE recipe_lines
    ADD COLUMN IF NOT EXISTS custom_cost_paisa integer NULL;

ALTER TABLE recipe_lines
    ALTER COLUMN ingredient_id DROP NOT NULL;

ALTER TABLE recipe_lines
    DROP CONSTRAINT IF EXISTS recipe_lines_kind_check;
ALTER TABLE recipe_lines
    ADD CONSTRAINT recipe_lines_kind_check CHECK (kind IN ('ingredient', 'other'));

ALTER TABLE recipe_lines
    DROP CONSTRAINT IF EXISTS recipe_lines_kind_shape;
ALTER TABLE recipe_lines
    ADD CONSTRAINT recipe_lines_kind_shape CHECK (
      (kind = 'ingredient' AND ingredient_id IS NOT NULL
        AND custom_name IS NULL AND custom_unit IS NULL AND custom_cost_paisa IS NULL)
      OR
      (kind = 'other' AND ingredient_id IS NULL
        AND custom_name IS NOT NULL AND custom_unit IS NOT NULL
        AND (custom_cost_paisa IS NULL OR custom_cost_paisa >= 0))
    );

INSERT INTO _meta.schema_version (version, description)
VALUES (54, 'Customizable ingredients & recipes: ingredient category + purchase unit (label + base-unit factor) + custom detail rows on ingredients and recipes; recipe_lines gains free-text "Other" lines (costed, never stock-deducted) — ledger untouched, existing rows default to the old behaviour')
ON CONFLICT (version) DO NOTHING;
