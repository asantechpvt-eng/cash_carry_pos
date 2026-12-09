-- ============================================================================
-- AsanTech POS — 224: Receipt slip designer (owner Dec 10, 2026 ~03:24)
-- ============================================================================
-- Owner: "supplier ki slip owner ko design krny ka option do wo apny
-- hisb sy fields tick kr sky" + "phly wali skip kro" (Paid before
-- line off by default). One saved field-tick design per tenant per
-- receipt kind (supplier_payment / customer_receipt); the design
-- rides in jsonb (lib/retail-payment-slip.ts RECEIPT_FIELDS) so new
-- fields need no migration. No row = the default design in code.
-- ============================================================================

CREATE TABLE IF NOT EXISTS retail_receipt_designs (
    tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    kind       text NOT NULL CHECK (kind IN ('supplier_payment', 'customer_receipt')),
    design     jsonb NOT NULL,
    updated_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, kind)
);

ALTER TABLE retail_receipt_designs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_receipt_designs_tenant_isolation ON retail_receipt_designs;
CREATE POLICY retail_receipt_designs_tenant_isolation ON retail_receipt_designs
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_receipt_designs TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (224, 'Receipt slip designer (owner Dec 10): retail_receipt_designs (tenant, kind, design jsonb) — owner ticks which fields show on Supplier Payment Receipt / Customer Receipt; Paid before off by default.')
ON CONFLICT (version) DO NOTHING;
