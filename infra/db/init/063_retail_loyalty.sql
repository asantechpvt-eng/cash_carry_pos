-- ============================================================================
-- AsanTech POS — 063: Retail loyalty points (Wave 2, b6)
-- ============================================================================
-- retail_loyalty_transactions is the points ledger: one row per earn,
-- redeem or manual adjustment. A customer's balance is SUM(points)
-- over their rows — there is no stored balance to drift.
--   earn    — points > 0, written by the sale store on a completed
--             sale (on the amount paid after redemption).
--   redeem  — points < 0, written by the sale store when the cashier
--             redeems points against a bill; paisa_value records the
--             paisa the redeemed points were worth on that sale. The
--             redemption is part of the sale's discount_paisa (037's
--             total = subtotal − discount identity is preserved);
--             retail_sales.loyalty_redeem_paisa records the split.
--   adjust  — a signed manual correction by owner/supervisor.
--
-- retail_sales also gains loyalty_points_earned (the earn written for
-- that sale) so a receipt/report can show both figures from the sale
-- row alone; the ledger remains the source of truth for balances.
--
-- Settings (all on tenant_settings):
--   retail_loyalty_enabled            default FALSE (opt-in)
--   retail_loyalty_points_per_100rs   default 1 (points per Rs 100)
--   retail_loyalty_paisa_per_point    default 100 (Rs 1 per point)
-- ============================================================================

CREATE TABLE retail_loyalty_transactions (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    customer_id uuid        NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
    sale_id     uuid        REFERENCES retail_sales (id) ON DELETE SET NULL,
    type        text        NOT NULL CHECK (type IN ('earn', 'redeem', 'adjust')),
    points      integer     NOT NULL CHECK (points <> 0),
    paisa_value bigint      NOT NULL DEFAULT 0 CHECK (paisa_value >= 0),
    created_by  uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_loyalty_tx_tenant ON retail_loyalty_transactions (tenant_id);
CREATE INDEX idx_retail_loyalty_tx_customer ON retail_loyalty_transactions (tenant_id, customer_id, created_at);
CREATE INDEX idx_retail_loyalty_tx_sale ON retail_loyalty_transactions (sale_id) WHERE sale_id IS NOT NULL;

ALTER TABLE retail_loyalty_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_loyalty_transactions_tenant_isolation ON retail_loyalty_transactions
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE retail_sales
    ADD COLUMN IF NOT EXISTS loyalty_redeem_paisa bigint NOT NULL DEFAULT 0
        CHECK (loyalty_redeem_paisa >= 0),
    ADD COLUMN IF NOT EXISTS loyalty_points_redeemed integer NOT NULL DEFAULT 0
        CHECK (loyalty_points_redeemed >= 0),
    ADD COLUMN IF NOT EXISTS loyalty_points_earned integer NOT NULL DEFAULT 0
        CHECK (loyalty_points_earned >= 0),
    ADD COLUMN IF NOT EXISTS scheme_discount_paisa bigint NOT NULL DEFAULT 0
        CHECK (scheme_discount_paisa >= 0);

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_loyalty_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS retail_loyalty_points_per_100rs integer NOT NULL DEFAULT 1
        CHECK (retail_loyalty_points_per_100rs >= 0 AND retail_loyalty_points_per_100rs <= 10000),
    ADD COLUMN IF NOT EXISTS retail_loyalty_paisa_per_point integer NOT NULL DEFAULT 100
        CHECK (retail_loyalty_paisa_per_point >= 0 AND retail_loyalty_paisa_per_point <= 1000000);

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_loyalty_transactions TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (63, 'Retail loyalty points (Wave 2 b6): retail_loyalty_transactions ledger (earn/redeem/adjust, balance = SUM(points)); retail_sales loyalty/scheme discount split columns; tenant_settings retail_loyalty_enabled default false, retail_loyalty_points_per_100rs default 1, retail_loyalty_paisa_per_point default 100')
ON CONFLICT (version) DO NOTHING;
