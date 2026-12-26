-- 265: Record-level delete propagation, live -> offline (owner
-- Dec 27, 2026, faisla badal kar naya hukm: "koi supplier
-- customer product delete karein, kuch bhi delete karein to
-- dono side par hona chahiye — record level delete ab sync se
-- dono taraf jayega; sirf Settings se Data Reset ka option
-- alag alag rahe").
--
-- Offline -> live deletes already travel as master tombstones
-- (local capture triggers in the sync worker). The other
-- direction had no channel: the pull is an updated_at delta,
-- so a row HARD-deleted on live simply vanished from the
-- responses and the offline copy kept it forever (a permanent
-- product delete on live never reached the shop computer).
--
-- This migration adds the missing channel on the server:
-- every hard DELETE on a syncable table writes one row into
-- offline_sync_tombstones (tenant, table, pk, when). The pull
-- route serves them as a "__tombstones" pseudo-table and the
-- offline importer deletes the local copies under the same
-- newer-wins rule as everything else (a local edit newer than
-- the delete keeps the row; it resurrects on live on push).
--
-- Two deliberate silences:
--  * Data Reset stays per-side (owner's own words): the reset
--    store sets app.sync_tombstone_mute='1' for its whole
--    transaction, so a reset NEVER tombstones — the other
--    side keeps its data.
--  * The sync receiver sets the same flag while applying
--    offline-origin changes, so a delete that arrived BY sync
--    is not recorded again as a live-origin delete.
-- The capture function swallows every error: a tombstone
-- failure must never block or roll back a real delete.

CREATE TABLE IF NOT EXISTS offline_sync_tombstones (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    table_name text NOT NULL,
    pk         jsonb NOT NULL,
    deleted_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS offline_sync_tombstones_tenant_time_idx
    ON offline_sync_tombstones (tenant_id, deleted_at, id);

ALTER TABLE offline_sync_tombstones ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS offline_sync_tombstones_tenant_isolation ON offline_sync_tombstones;
CREATE POLICY offline_sync_tombstones_tenant_isolation ON offline_sync_tombstones
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON offline_sync_tombstones TO pos_app;

CREATE OR REPLACE FUNCTION offline_sync_tombstone_capture()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  row_json jsonb;
  pk_json  jsonb := '{}'::jsonb;
  col      text;
  tenant   uuid;
BEGIN
  IF current_setting('app.sync_tombstone_mute', true) = '1'
     OR current_setting('app.sync_import', true) = '1' THEN
    RETURN OLD;
  END IF;
  row_json := to_jsonb(OLD);
  FOREACH col IN ARRAY TG_ARGV LOOP
    pk_json := pk_json || jsonb_build_object(col, row_json -> col);
  END LOOP;
  tenant := NULLIF(row_json ->> 'tenant_id', '')::uuid;
  IF tenant IS NULL THEN
    RETURN OLD;
  END IF;
  INSERT INTO offline_sync_tombstones (tenant_id, table_name, pk, deleted_at)
  VALUES (tenant, TG_TABLE_NAME, pk_json, now());
  RETURN OLD;
EXCEPTION WHEN OTHERS THEN
  RETURN OLD;
END;
$fn$;

-- One trigger per pull-allowlist table (lib/offline-sync-
-- tables.ts), tenants itself excluded. Idempotent: the DROP
-- makes a re-run safe.
DO $do$
DECLARE
  spec record;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('branches',                ARRAY['id']),
      ('roles',                   ARRAY['id']),
      ('retail_line_items',       ARRAY['id']),
      ('retail_subcategories',    ARRAY['id']),
      ('retail_product_groups',   ARRAY['id']),
      ('departments',             ARRAY['id']),
      ('stock_locations',         ARRAY['id']),
      ('suppliers',               ARRAY['id']),
      ('retail_customer_types',   ARRAY['id']),
      ('users',                   ARRAY['id']),
      ('user_credentials',        ARRAY['user_id']),
      ('retail_salespersons',     ARRAY['id']),
      ('customers',               ARRAY['id']),
      ('products',                ARRAY['id']),
      ('product_units',           ARRAY['id']),
      ('product_barcodes',        ARRAY['id']),
      ('retail_branch_prices',    ARRAY['id']),
      ('retail_customer_prices',  ARRAY['id']),
      ('stock_batches',           ARRAY['id']),
      ('retail_stock_adjustments', ARRAY['id']),
      ('retail_stock_counts',     ARRAY['id']),
      ('retail_stock_count_lines', ARRAY['id']),
      ('stock_transfers',         ARRAY['id']),
      ('stock_transfer_items',    ARRAY['id']),
      ('stock_transfer_batches',  ARRAY['id']),
      ('retail_sales',            ARRAY['id']),
      ('retail_sale_items',       ARRAY['id']),
      ('retail_sale_returns',     ARRAY['id']),
      ('retail_sale_return_items', ARRAY['id']),
      ('retail_banks',            ARRAY['id']),
      ('accounts',                ARRAY['id']),
      ('expense_categories',      ARRAY['id']),
      ('h_office_accounts',       ARRAY['id']),
      ('retail_cash_counts',      ARRAY['id']),
      ('retail_held_receipts',    ARRAY['id']),
      ('expenses',                ARRAY['id']),
      ('retail_cash_movements',   ARRAY['id']),
      ('credit_transactions',     ARRAY['id']),
      ('retail_grns',             ARRAY['id']),
      ('retail_grn_items',        ARRAY['id']),
      ('retail_purchase_returns', ARRAY['id']),
      ('retail_purchase_return_lines', ARRAY['id']),
      ('supplier_transactions',   ARRAY['id']),
      ('retail_schemes',          ARRAY['id']),
      ('payment_methods',         ARRAY['id']),
      ('tax_profiles',            ARRAY['id']),
      ('retail_label_templates',  ARRAY['id']),
      ('retail_receipt_designs',  ARRAY['tenant_id', 'kind']),
      ('loyalty_settings',        ARRAY['tenant_id']),
      ('tenant_settings',         ARRAY['tenant_id']),
      ('offline_sync_settings',   ARRAY['tenant_id']),
      ('retail_role_permissions', ARRAY['tenant_id', 'role', 'module']),
      ('retail_user_permissions', ARRAY['tenant_id', 'user_id', 'permission'])
    ) AS v(table_name, pk_cols)
  LOOP
    IF to_regclass('public.' || spec.table_name) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS offline_sync_tombstone_%I ON %I',
                     spec.table_name, spec.table_name);
      EXECUTE format(
        'CREATE TRIGGER offline_sync_tombstone_%I AFTER DELETE ON %I
           FOR EACH ROW EXECUTE FUNCTION offline_sync_tombstone_capture(%s)',
        spec.table_name, spec.table_name,
        (SELECT string_agg(quote_literal(c), ', ') FROM unnest(spec.pk_cols) AS c));
    END IF;
  END LOOP;
END;
$do$;

INSERT INTO _meta.schema_version (version, description)
VALUES (265, 'Offline sync tombstones: hard deletes on live record into offline_sync_tombstones and pull down to the offline main (record-level delete dono taraf; Data Reset per-side rehta hai, owner Dec 27)')
ON CONFLICT (version) DO NOTHING;
