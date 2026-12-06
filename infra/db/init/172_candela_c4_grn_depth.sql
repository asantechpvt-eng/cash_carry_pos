-- ============================================================================
-- AsanTech POS — 172: Candela C4 GRN depth (audit §4 rows #3–#15, #17,
-- #22, #24, #26, #29–#30, #36, #38–#39, #43, #46–#49)
-- ============================================================================
-- Adds the Candela GRN header/line depth to the existing 038 tables.
-- No new tables; RLS policies and grants are unchanged (the tables
-- already carry tenant isolation + pos_app grants).
--
-- MONEY MODEL (build-spec-nov21.md §1 — the one decision that matters):
--   * total_cost_paisa KEEPS its meaning (Σ line gross totals) because
--     the supplier ledger, purchases report and exports all read it as
--     the payable basis. New fields are additive.
--   * Landed expenses (loading + freight + other) are allocated to
--     lines pro-rata by line gross total (see allocateLandedCost in
--     lib/retail-stock.ts) and stored per line as landed_cost_paisa.
--   * LANDED COST GOES INTO THE BATCH COST: at receive time the batch
--     lands at the effective unit cost
--     round((qty*cost - discount + landed) / qty) — so average cost
--     and margins reflect the true cost. Purchase tax and advance tax
--     are NOT part of batch cost (input tax / withholding, shown
--     separately). Adj amount adjusts the grand total only.
--   * grand_total_paisa = goods - discounts + landed + purchase tax
--     + advance tax + adj. invoice_amount_paisa is the supplier's
--     billed amount (informational — the supplier ledger still keys
--     off total_cost_paisa; see the build spec).
--   * Existing rows backfill grand_total_paisa = total_cost_paisa
--     (all new components are 0 for them, so the grand total equals
--     the goods total they already carry).
-- ============================================================================

ALTER TABLE retail_grns
    ADD COLUMN IF NOT EXISTS invoice_no text,
    ADD COLUMN IF NOT EXISTS invoice_amount_paisa bigint
        CHECK (invoice_amount_paisa IS NULL OR invoice_amount_paisa >= 0),
    ADD COLUMN IF NOT EXISTS bill_no text,
    ADD COLUMN IF NOT EXISTS bill_date date,
    ADD COLUMN IF NOT EXISTS due_date date,
    ADD COLUMN IF NOT EXISTS payment_mode text
        CHECK (payment_mode IS NULL OR payment_mode IN ('cash', 'credit')),
    ADD COLUMN IF NOT EXISTS comments text,
    ADD COLUMN IF NOT EXISTS loading_expense_paisa bigint NOT NULL DEFAULT 0
        CHECK (loading_expense_paisa >= 0),
    ADD COLUMN IF NOT EXISTS freight_expense_paisa bigint NOT NULL DEFAULT 0
        CHECK (freight_expense_paisa >= 0),
    ADD COLUMN IF NOT EXISTS other_expense_paisa bigint NOT NULL DEFAULT 0
        CHECK (other_expense_paisa >= 0),
    ADD COLUMN IF NOT EXISTS discount_total_paisa bigint NOT NULL DEFAULT 0
        CHECK (discount_total_paisa >= 0),
    ADD COLUMN IF NOT EXISTS purchase_tax_total_paisa bigint NOT NULL DEFAULT 0
        CHECK (purchase_tax_total_paisa >= 0),
    ADD COLUMN IF NOT EXISTS advance_tax_percent numeric(6,3)
        CHECK (advance_tax_percent IS NULL OR (advance_tax_percent >= 0 AND advance_tax_percent <= 100)),
    ADD COLUMN IF NOT EXISTS advance_tax_paisa bigint NOT NULL DEFAULT 0
        CHECK (advance_tax_paisa >= 0),
    ADD COLUMN IF NOT EXISTS adj_amount_paisa bigint NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS grand_total_paisa bigint NOT NULL DEFAULT 0
        CHECK (grand_total_paisa >= 0);

-- Backfill: for every pre-C4 GRN the new components are all 0, so its
-- grand total is exactly the goods total it already carries.
UPDATE retail_grns SET grand_total_paisa = total_cost_paisa
 WHERE grand_total_paisa = 0;

CREATE INDEX IF NOT EXISTS idx_retail_grns_supplier_history
    ON retail_grns (tenant_id, supplier_id, created_at DESC);

ALTER TABLE retail_grn_items
    ADD COLUMN IF NOT EXISTS discount_percent numeric(6,3)
        CHECK (discount_percent IS NULL OR (discount_percent >= 0 AND discount_percent <= 100)),
    ADD COLUMN IF NOT EXISTS discount_paisa bigint NOT NULL DEFAULT 0
        CHECK (discount_paisa >= 0),
    ADD COLUMN IF NOT EXISTS purchase_tax_percent numeric(6,3)
        CHECK (purchase_tax_percent IS NULL OR (purchase_tax_percent >= 0 AND purchase_tax_percent <= 100)),
    ADD COLUMN IF NOT EXISTS purchase_tax_paisa bigint NOT NULL DEFAULT 0
        CHECK (purchase_tax_paisa >= 0),
    ADD COLUMN IF NOT EXISTS landed_cost_paisa bigint NOT NULL DEFAULT 0
        CHECK (landed_cost_paisa >= 0),
    ADD COLUMN IF NOT EXISTS comment text;

INSERT INTO _meta.schema_version (version, description)
VALUES (172, 'Candela C4 GRN depth: retail_grns gains invoice_no/invoice_amount_paisa, bill_no/bill_date, due_date, payment_mode cash|credit, comments, landed expenses (loading/freight/other), discount_total_paisa, purchase_tax_total_paisa, advance_tax_percent/paisa, adj_amount_paisa (signed), grand_total_paisa (backfilled = total_cost_paisa) + supplier-history index; retail_grn_items gains discount_percent/paisa, purchase_tax_percent/paisa, landed_cost_paisa, comment — landed cost lands in batch cost at receive (effective unit cost), purchase/advance tax do not')
ON CONFLICT (version) DO NOTHING;
