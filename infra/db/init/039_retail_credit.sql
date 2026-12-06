-- ============================================================================
-- AsanTech POS — 039: Retail credit ledger + wholesale customer types
-- (Retail POS C2)
-- ============================================================================
-- Builds on 001–038. Assumes 005 (customers), 036 (products) and 037
-- (retail_sales) exist — this migration does NOT recreate them.
--
-- Two changes:
--
--   1. customers gain the retail credit profile:
--        credit_limit_paisa — the customer's credit line in integer
--          paisa. 0 (the default) means NO credit line: credit sales
--          are refused outright and a supervisor PIN can NOT override
--          a zero limit (see lib/retail-sale-store.ts) — a limit must
--          be set on the Credit Ledger screen first.
--        customer_type — 'retail' (default) / 'wholesale' /
--          'distributor'. Wholesale and distributor customers are
--          billed at the wholesale rate by default at the counter
--          (037 rate_type) unless the cashier explicitly picks a rate.
--
--   2. credit_transactions — the retail credit ledger (udhaar khata),
--      deliberately SEPARATE from the restaurant khata_entries (010):
--      that ledger is tied to restaurant orders; this one is tied to
--      retail_sales and to the retail credit rules below.
--
--      amount_paisa is a SIGNED delta to the customer's outstanding
--      balance:
--        credit_sale  +sale total   (a sale completed on credit)
--        payment      −amount paid  (money received from the customer)
--        opening      +balance      (an existing balance seeded when
--                                    the shop moves onto the system;
--                                    a negative opening is not used —
--                                    corrections go through adjustment)
--        adjustment   signed        (a manual correction; positive
--                                    raises outstanding, negative
--                                    lowers it)
--      Outstanding for a customer = SUM(amount_paisa) over their rows.
--      There is no stored balance column to drift out of sync — the
--      ledger IS the balance.
--
--      sale_id links a credit_sale row to the retail sale that created
--      it (NULL for payments / openings / adjustments). approved_by
--      records the owner/supervisor whose PIN authorised a credit sale
--      that exceeded the customer's limit (NULL when no approval was
--      needed); the approver is also named in the row's note.
--
--   3. retail_sales.payment_method gains 'credit' (037 created the
--      CHECK with cash/card/split only): the constraint is dropped
--      and re-added with the same auto-generated name Postgres gave
--      it in 037.
--
-- Standing rules honoured (same as 001–038):
--   * tenant_id + RLS with the hardened policy shape from 002:
--       tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
--   * All money is integer paisa (bigint, as in 036/037).
--   * The new columns on customers need no new policy — the customers
--     policy from 005 already covers the whole row.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Customers: credit line + customer type.
-- ----------------------------------------------------------------------------
ALTER TABLE customers
    ADD COLUMN IF NOT EXISTS credit_limit_paisa bigint NOT NULL DEFAULT 0
        CHECK (credit_limit_paisa >= 0),
    ADD COLUMN IF NOT EXISTS customer_type text NOT NULL DEFAULT 'retail'
        CHECK (customer_type IN ('retail', 'wholesale', 'distributor'));

-- ----------------------------------------------------------------------------
-- Retail sales may now be paid on credit.
-- ----------------------------------------------------------------------------
ALTER TABLE retail_sales
    DROP CONSTRAINT IF EXISTS retail_sales_payment_method_check;
ALTER TABLE retail_sales
    ADD CONSTRAINT retail_sales_payment_method_check
        CHECK (payment_method IN ('cash', 'card', 'split', 'credit'));

-- ----------------------------------------------------------------------------
-- Credit transactions — the signed retail credit ledger.
-- ----------------------------------------------------------------------------
CREATE TABLE credit_transactions (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    customer_id  uuid        NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
    kind         text        NOT NULL
                 CHECK (kind IN ('credit_sale', 'payment', 'opening', 'adjustment')),
    -- Signed delta to outstanding (see header): credit_sale / opening /
    -- positive adjustment increase it; payment (stored negative) and
    -- negative adjustment decrease it. Zero is meaningless and refused.
    amount_paisa bigint      NOT NULL CHECK (amount_paisa <> 0),
    sale_id      uuid        REFERENCES retail_sales (id) ON DELETE SET NULL,
    note         text,
    created_by   uuid        REFERENCES users (id) ON DELETE SET NULL,
    approved_by  uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_credit_transactions_tenant ON credit_transactions (tenant_id);
CREATE INDEX idx_credit_transactions_customer
    ON credit_transactions (tenant_id, customer_id, created_at);
CREATE INDEX idx_credit_transactions_sale
    ON credit_transactions (sale_id) WHERE sale_id IS NOT NULL;

ALTER TABLE credit_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY credit_transactions_tenant_isolation ON credit_transactions
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on the new table (RLS still applies).
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON credit_transactions TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (39, 'Retail credit ledger + wholesale customer types (Retail POS C2): customers.credit_limit_paisa (0 = no credit line) + customer_type (retail/wholesale/distributor); credit_transactions signed ledger (credit_sale/payment/opening/adjustment, amount_paisa = signed delta to outstanding, nullable sale_id FK to retail_sales, approved_by for PIN-approved over-limit sales) RLS tenant-isolated; retail_sales payment_method CHECK widened to include credit')
ON CONFLICT (version) DO NOTHING;
