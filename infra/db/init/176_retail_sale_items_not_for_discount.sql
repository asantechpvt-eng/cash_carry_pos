-- ============================================================================
-- 176 — DoE money train A: snapshot not_for_discount on the sale line.
-- ============================================================================
-- The C5 line return refunds what the customer actually paid per
-- unit — and the bill discount was computed on the DISCOUNTABLE base
-- only (Candela C2: the bill discount clamps to the gross of
-- discountable lines, schemes never see a Not-For-Discount line).
-- But the return pool was allocated across ALL lines by line net,
-- so a discountable line's return carried too little discount and
-- OVER-refunded (a Rs 135.00/unit line refunded Rs 139.53), while a
-- Not-For-Discount line's return carried discount it never got.
--
-- The flag lived only on products (migration 170) and was never
-- stored on the sale — so a return could only read the product's
-- CURRENT flag, which may have changed since the sale. This
-- migration snapshots it on retail_sale_items at sale time (the
-- sale store writes it from the same resolved flag the discount
-- itself used), and the return store reads the snapshot to allocate
-- the bill pool across discountable lines only.
--
-- Existing rows read NOT FOR DISCOUNT = false (discountable) — the
-- pre-176 behaviour for old bills is unchanged, and no money
-- changes: only new sales carry the snapshot.
-- ============================================================================

ALTER TABLE retail_sale_items
    ADD COLUMN IF NOT EXISTS not_for_discount boolean NOT NULL DEFAULT false;

INSERT INTO _meta.schema_version (version, description)
VALUES (176, 'DoE money train A: retail_sale_items.not_for_discount snapshot at sale time — the C5 return pool allocates the bill discount across discountable lines only, so a return refunds what was actually paid per unit')
ON CONFLICT (version) DO NOTHING;
