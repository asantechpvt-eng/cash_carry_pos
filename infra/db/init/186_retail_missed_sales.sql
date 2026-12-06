-- ============================================================================
-- 186 — Retail missed sales (Candela completion T3, owner order
-- Nov 30, 2026: build ALL Candela features except Non-payment
-- till, Candela structure). Candela O6: a customer asked for an
-- item the shop could not sell (not stocked, or out of stock);
-- the cashier records it from the counter's Product List popup
-- and purchasing reads the demand back in Reports.
-- ============================================================================
-- Builds on 001–185. Assumes tenants (001), branches (001),
-- users (001) and products (036) exist — this migration does NOT
-- recreate them.
--
-- Numbering note: the Nov 30 plan put SP Code at 186 and missed
-- sales in 187; T1 took 184 (decimal returns) and T2 took 185
-- (customer types), so missed sales lands at 186 here and SP
-- Code shifts to 187 (parent-approved numbering: next free wins).
--
-- retail_missed_sales:
--   product_name — the ask as typed (required; the popup prefills
--     it from the search box). product_id — the catalog product
--     when the miss was against a known item (out of stock);
--     NULL for an unstocked ask. qty — how many the customer
--     wanted (numeric(14,3) like every retail quantity, > 0).
--   cashier_id / cashier_name — who recorded it (name snapshotted
--     so the report stays readable if the account is removed).
--   branch_id — the counter's branch at record time.
--
-- Standing rules honoured (same as 001–185):
--   * tenant_id + RLS with the hardened policy shape from 002.
--   * Quantities are numeric(14,3); no money columns (a miss has
--     no price — the demand signal is the product + quantity).
-- ============================================================================

CREATE TABLE retail_missed_sales (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id     uuid        REFERENCES branches (id) ON DELETE SET NULL,
    product_id    uuid        REFERENCES products (id) ON DELETE SET NULL,
    product_name  text        NOT NULL,
    qty           numeric(14,3) NOT NULL DEFAULT 1
                  CHECK (qty > 0),
    note          text,
    cashier_id    uuid        REFERENCES users (id) ON DELETE SET NULL,
    cashier_name  text,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_missed_sales_tenant_created
    ON retail_missed_sales (tenant_id, created_at DESC);

ALTER TABLE retail_missed_sales ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_missed_sales_tenant_isolation ON retail_missed_sales
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_missed_sales TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (186, 'Retail missed sales (Candela completion T3, Candela O6): retail_missed_sales (product_name typed ask + optional product_id FK, qty numeric(14,3) > 0, note, cashier snapshot, branch) RLS tenant-isolated; recorded from the counter Product List popup, read back in Reports as the purchasing demand signal')
ON CONFLICT (version) DO NOTHING;
