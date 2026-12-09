-- ============================================================================
-- AsanTech POS — 216: Deleted / Edited Bill Audit indexes
-- (owner Dec 9, 2026 "han bna do", Nimbus copy 4/5).
--
-- The report unions audit_log bill-change rows, void sales and
-- sale returns, filtered by change date. These indexes keep it
-- sub-second as the bill history grows. No table or data change:
-- bills are never edited/deleted here — void (PIN + reason) and
-- line return are the only bill changes, and both already write
-- audit rows (now with a full before-snapshot in details).
-- Idempotent, like every migration.
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_audit_log_tenant_action_time
    ON audit_log (tenant_id, action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_retail_sales_tenant_status_updated
    ON retail_sales (tenant_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_retail_sale_returns_tenant_created
    ON retail_sale_returns (tenant_id, created_at DESC);

INSERT INTO _meta.schema_version (version, description)
VALUES (216, 'Deleted/Edited Bill Audit (owner Dec 9, Nimbus copy 4/5): indexes on audit_log (tenant, action, time), retail_sales (tenant, status, updated) and retail_sale_returns (tenant, created) for the voided/deleted/edited/return-adjusted bill report; no data change.')
ON CONFLICT (version) DO NOTHING;
