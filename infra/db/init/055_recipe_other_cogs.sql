-- ============================================================================
-- AsanTech POS — 055: "Other" recipe-line costs enter COGS (non-stock)
-- ============================================================================
-- Builds on 054. The 054 design made recipe "Other" lines (masala mix,
-- coal, packaging — real per-serving dish costs that are NOT inventory)
-- count into the recipe's DISPLAYED cost per serving, while COGS kept
-- coming from the stock ledger alone. The owner was offered the choice
-- and delegated the logic ("iski logic ap khud professionally set kr
-- do"). The professional rule, implemented here and in lib/inventory.ts:
--
--   * Other lines are real dish costs, so every PAID sale's COGS
--     includes the Other portion: sum(custom_cost_paisa x qty sold)
--     per order, snapshotted at finalize time (exactly like movement
--     value_paisa snapshots stock cost at write time — a later recipe
--     edit never rewrites a past sale's cost).
--   * The stock ledger is NEVER touched by Other lines: no movements,
--     no new movement kinds. The snapshot lives in its own table,
--     order_other_cogs, written by the same finalize hook
--     (deductStockForPaidOrder) and reversed by the same refund hook
--     (reverseStockForRefund) with a 'reversal' row that reads the
--     stored charge back — the reversal is the charge, exactly.
--   * cogsReport() adds the net Other figure (charges - reversals, by
--     event date, the same period semantics as movements) to its total,
--     so recipe displayed cost per serving == COGS posted per serving,
--     and every consumer (Owner Dashboard, inventory COGS report, the
--     accounting day posting) reads the one computation.
--   * In the day posting, the Other portion's credit goes to a new
--     clearing account 1030 "Recipe Consumables (Non-Stock)" (seeded
--     from lib/accounting.ts DEFAULT_ACCOUNTS) — never to Inventory,
--     because this cost was never capitalised as stock.
--
-- Existing data: no rows exist for past sales, so their COGS is
-- unchanged (their recipes' Other costs were never snapshotted, and a
-- refund of a pre-055 order finds no charge to reverse). Behaviour for
-- sales whose recipes have no Other lines is byte-identical.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Per-order snapshot of the non-stock ("Other" line) COGS portion.
-- amount_paisa is always stored POSITIVE; the sign comes from `kind`
-- ('charge' at sale, 'reversal' at refund), mirroring how cogsReport
-- nets stock_movements by kind. Deliberately NOT a stock_movements
-- kind: that ledger stays ingredient-only, forever.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS order_other_cogs (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id     uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    order_id      uuid        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    kind          text        NOT NULL
                  CHECK (kind IN ('charge', 'reversal')),
    amount_paisa  integer     NOT NULL CHECK (amount_paisa > 0),
    order_void_id uuid        REFERENCES order_voids (id) ON DELETE SET NULL,
    note          text,
    created_by    uuid        NOT NULL REFERENCES users (id),
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_order_other_cogs_order
    ON order_other_cogs (order_id);
CREATE INDEX IF NOT EXISTS idx_order_other_cogs_tenant_time
    ON order_other_cogs (tenant_id, branch_id, created_at);

ALTER TABLE order_other_cogs ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE tablename = 'order_other_cogs'
           AND policyname = 'order_other_cogs_tenant_isolation'
    ) THEN
        CREATE POLICY order_other_cogs_tenant_isolation ON order_other_cogs
            USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
    END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON order_other_cogs TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (55, 'Other recipe-line costs enter COGS: order_other_cogs snapshots the non-stock portion per paid order (charge at finalize, exact reversal at refund, stock ledger untouched); cogsReport totals include it and the day posting credits it to account 1030 Recipe Consumables (Non-Stock)')
ON CONFLICT (version) DO NOTHING;
