-- ============================================================================
-- AsanTech POS — 067: Retail FBR store-and-forward queue — BUILT BUT INACTIVE
-- (Wave 3 i2)
-- ============================================================================
-- Builds on 001–066.
--
-- HONESTY RULE (the 040 precedent, carried forward): there are NO
-- FBR credentials for retail, there is deliberately NO credential
-- column and NO endpoint anywhere in this build, and NO code path
-- may transmit anything to FBR or claim an invoice was submitted or
-- verified. The activation switch is hard-off in code
-- (FBR_TRANSMISSION_ACTIVE = false in lib/retail-fbr.ts): the
-- fbr_enabled setting (040) records owner intent only.
--
-- This table is the store-and-forward queue a future credentialled
-- build will drain: one row per sale, its invoice number assigned
-- from the tenant's prefix + a per-tenant sequence, and a jsonb
-- snapshot of the invoice as sold. Rows are created ONLY when the
-- machinery is active — gated on the same hard-off constant — so in
-- this build the queue stays EMPTY in practice. The code path and
-- its lib-level shaping are unit-tested; nothing here pretends a
-- submission happened. Status is therefore only ever 'pending' in
-- this build (the CHECK allows the future states a real drainer
-- will need, named honestly: queued-for-transmission is 'pending';
-- nothing may be marked 'submitted' by any code in this build).
--
-- retail_fbr_invoice_seq is the per-tenant invoice-number sequence
-- store: next_seq is the next number to hand out for that tenant.
-- ============================================================================

CREATE TABLE retail_fbr_invoice_seq (
    tenant_id  uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
    next_seq   bigint NOT NULL DEFAULT 1 CHECK (next_seq >= 1),
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE retail_fbr_invoice_seq ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_fbr_invoice_seq_tenant_isolation ON retail_fbr_invoice_seq
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE retail_fbr_queue (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    sale_id     uuid        NOT NULL REFERENCES retail_sales (id) ON DELETE CASCADE,
    invoice_no  text        NOT NULL,
    payload     jsonb       NOT NULL,
    status      text        NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'submitted', 'failed')),
    attempts    integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, sale_id),
    UNIQUE (tenant_id, invoice_no)
);
CREATE INDEX idx_retail_fbr_queue_tenant ON retail_fbr_queue (tenant_id);
CREATE INDEX idx_retail_fbr_queue_status ON retail_fbr_queue (tenant_id, status, created_at);

ALTER TABLE retail_fbr_queue ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_fbr_queue_tenant_isolation ON retail_fbr_queue
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_fbr_queue TO pos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON retail_fbr_invoice_seq TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (67, 'Retail FBR store-and-forward queue — BUILT BUT INACTIVE (Wave 3 i2): retail_fbr_queue (sale, prefix+sequence invoice_no, jsonb payload snapshot, status pending-only in practice) + retail_fbr_invoice_seq per-tenant counter; no credentials, no endpoint, no transmission path exists in this build')
ON CONFLICT (version) DO NOTHING;
