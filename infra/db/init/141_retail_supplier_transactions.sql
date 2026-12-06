-- ============================================================================
-- AsanTech POS — 141: Retail supplier transactions (Xona parity Phase 4)
-- ============================================================================
-- ONE new tenant-owned table; no existing table is altered:
--
--   supplier_transactions — the supplier side of the retail ledger
--   (payables khata), mirroring credit_transactions (039) exactly:
--   kind 'opening' / 'payment' / 'adjustment', amount_paisa a SIGNED
--   delta to the amount owed TO the supplier (opening and positive
--   adjustments raise it; payments are stored NEGATIVE and lower it).
--
-- Purchases are deliberately NOT a kind here: a received GRN (038)
-- is the single source of purchase truth, and the supplier ledger
-- derives purchases from retail_grns (status 'received') so a
-- purchase can never be double-posted. Likewise a SENT purchase
-- return (059) reduces what is owed by its total_claim_paisa — draft
-- returns do not count. The full payable rule (lib/retail-ledgers.ts):
--
--   payable = SUM(opening + adjustments, signed)
--           + SUM(received GRN totals)
--           - SUM(payments)
--           - SUM(sent RTV claims)
--
-- There is no stored balance to drift: every figure the Supplier
-- Ledger page shows is recomputed from these rows at read time.
--
-- Standing rules honoured (same as 001–140):
--   * tenant_id + hardened RLS from 002:
--       tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
--   * All money is integer paisa (bigint).
--   * Retail gating is app-layer (035): the ledger APIs gate on
--     requireFeature("retail_catalog") first; RLS here is tenant
--     isolation only.
-- ============================================================================

CREATE TABLE supplier_transactions (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    supplier_id  uuid        NOT NULL REFERENCES suppliers (id) ON DELETE CASCADE,
    kind         text        NOT NULL
                 CHECK (kind IN ('opening', 'payment', 'adjustment')),
    -- Signed delta to the amount owed to the supplier (see header):
    -- opening / positive adjustment raise it; payment (stored
    -- negative) and negative adjustment lower it. Zero is meaningless
    -- and refused.
    amount_paisa bigint      NOT NULL CHECK (amount_paisa <> 0),
    note         text,
    created_by   uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_supplier_transactions_tenant ON supplier_transactions (tenant_id);
CREATE INDEX idx_supplier_transactions_supplier
    ON supplier_transactions (tenant_id, supplier_id, created_at);

ALTER TABLE supplier_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY supplier_transactions_tenant_isolation ON supplier_transactions
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON supplier_transactions TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (141, 'Retail supplier transactions (Xona parity P4): supplier_transactions signed ledger (opening/payment/adjustment, amount_paisa = signed delta to amount owed to supplier) — purchases derived from received GRNs (038) and sent RTV claims (059), never posted here — RLS tenant-isolated')
ON CONFLICT (version) DO NOTHING;
