-- ============================================================================
-- 182 — Retail walk-in name: a typed name for a no-customer bill.
-- ============================================================================
-- Owner order (Nov 27, 2026): "Walking Customer" must not be fixed —
-- the cashier can type any name for the bill (e.g. "Ahmed") without
-- creating a customer record. The typed name is a per-bill label:
-- stored on the sale, printed on the receipt, shown in recent bills.
-- Reports keep grouping no-customer bills into the single "Walking
-- Customer" row (typed names are labels, not identities).
--
-- walk_in_name is NULL for every existing sale and for any sale with
-- an attached customer (the store nulls it when customer_id is set),
-- so blank = exactly the old behaviour.
-- ============================================================================

ALTER TABLE retail_sales
    ADD COLUMN IF NOT EXISTS walk_in_name text;

INSERT INTO _meta.schema_version (version, description)
VALUES (182, 'Retail walk-in name: retail_sales gains walk_in_name (typed per-bill name for no-customer sales, printed on the receipt; NULL = plain Walking Customer as before)')
ON CONFLICT (version) DO NOTHING;
