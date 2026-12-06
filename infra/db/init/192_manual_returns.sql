-- ============================================================================
-- 192 — Retail manual (bill-less) returns
-- (owner order Dec 2, 2026: "Return m ham khud b koi item add kr k
--  return kr skyn bill k bgr b" — return any item WITHOUT an
--  original bill, by adding it manually on the return form.
--  Supersedes the T6 rule "return without original bill REFUSED".)
-- ============================================================================
-- Builds on 173 (retail_sale_returns + items + batches), 184
-- (decimal return qtys) and 189 (mixed returns). This migration
-- only RELAXES the bill anchor so a return line can name its
-- product directly instead of through an original sale item:
--
-- retail_sale_returns.sale_id → NULLABLE.
--   NULL = a manual (bill-less) return. Every existing row keeps
--   its sale_id; bill-referenced returns are unchanged.
--
-- retail_sale_return_items.sale_item_id → NULLABLE, and the line
-- gains its own product snapshot (the same shape a sale item
-- carries, so a manual line renders without joining a sale):
--   product_id     the returned product (FK products, SET NULL
--                  on product delete — the name snapshot below
--                  still renders the line)
--   product_name   snapshot of the product name at return time
--   unit_label     snapshot of the sell unit's name
--   rate_paisa     the per-unit refund rate the cashier entered
--                  (defaults to the product's current retail
--                  price; edits ride the T4 price-edit rules)
--   factor_to_base the unit's factor to base units, so the
--                  stock restore (base units) is reproducible
--                  from the return record alone
--
-- Exactly ONE anchor per line (CHECK): a line is anchored to an
-- original sale item XOR to a product directly — never both,
-- never neither. Every existing row has sale_item_id set and
-- product_id NULL, so it satisfies the CHECK as-is.
--
-- Stock restore for manual lines goes to the product's newest
-- batch in the counter's branch scope (or a synthetic 'RETURN'
-- carrier batch when the product has none — the T4 OVERSELL
-- pattern) and is recorded in retail_sale_return_batches exactly
-- as bill-referenced restores are. No change to that table.
--
-- Settlement mirrors the standalone return: a customer-attached
-- manual return reverses the customer's khata first
-- (credit_transactions, sale_id NULL — already nullable since
-- 039), the rest is cash back. The split CHECK
-- (refund + credit_reversed + netted = total, 189) is untouched;
-- manual returns carry netted 0.
--
-- Reports that net returns against a sale (A-01, G, H) join on
-- sale_id and simply skip manual returns — a bill-less return has
-- no sale to net against. Day-close counts manual returns from
-- this table directly (sale_id IS NULL) so the cash refund still
-- leaves the expected-cash figure.
--
-- RLS + grants are inherited (the three tables already carry the
-- house tenant-isolation policy and pos_app grants — 173).
-- ============================================================================

ALTER TABLE retail_sale_returns
    ALTER COLUMN sale_id DROP NOT NULL;

ALTER TABLE retail_sale_return_items
    ALTER COLUMN sale_item_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS product_id uuid
        REFERENCES products (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS product_name text,
    ADD COLUMN IF NOT EXISTS unit_label text,
    ADD COLUMN IF NOT EXISTS rate_paisa bigint
        CHECK (rate_paisa >= 0),
    ADD COLUMN IF NOT EXISTS factor_to_base numeric(14, 3)
        CHECK (factor_to_base > 0);

-- Exactly one anchor per return line: an original sale item
-- (bill-referenced, every pre-192 row) XOR a product directly
-- (manual, bill-less). Re-running the file is safe: the
-- constraint is dropped and re-added (the 189 pattern).
ALTER TABLE retail_sale_return_items
    DROP CONSTRAINT IF EXISTS ck_return_item_anchor;
ALTER TABLE retail_sale_return_items
    ADD CONSTRAINT ck_return_item_anchor
        CHECK ((sale_item_id IS NOT NULL) <> (product_id IS NOT NULL));

-- Manual returns are read by day (day-close) and listed on their
-- own; the sale index (173) cannot serve sale_id IS NULL rows.
CREATE INDEX IF NOT EXISTS idx_retail_sale_returns_manual
    ON retail_sale_returns (tenant_id, created_at DESC)
    WHERE sale_id IS NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (192, 'Retail manual (bill-less) returns (owner Dec 2 2026): retail_sale_returns.sale_id nullable (NULL = manual return, no original bill); retail_sale_return_items.sale_item_id nullable + product_id FK products SET NULL + product_name/unit_label snapshots + rate_paisa + factor_to_base; CHECK exactly-one-anchor (sale_item_id XOR product_id — existing rows satisfy it as-is); partial index for manual returns by day. Stock restores to the newest batch in scope (or a synthetic RETURN carrier); settlement khata-first then cash, split CHECK untouched. RLS+grants inherited.')
ON CONFLICT (version) DO NOTHING;
