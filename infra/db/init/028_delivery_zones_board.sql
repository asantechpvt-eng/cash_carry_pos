-- ============================================================================
-- AsanTech POS — 028: Delivery zones + the order's zone link
-- ============================================================================
-- PROVISIONAL NUMBER: assigned 028 at build time (024 till panel pack,
-- 025 reservations, 026 promotions, 027 invoice studio land first in the
-- serialized merge queue). If the queue order changes, renumber this file
-- AND the schema_version row below together — nothing else references 28.
--
-- Builds on 001–023. Two additions, both in service of the Delivery
-- Board (a map + list of the day's delivery orders):
--
--   delivery_zones — tenant-defined named areas, each with its own
--   delivery fee (DHA Phase 1, Gulberg, "Old City"…). Managed in
--   Settings (owner + PIN). The till's delivery panel offers the
--   active zones; choosing one auto-fills the delivery fee (the cashier
--   can still edit it, and an explicit 0 still waives the fee — the fee
--   on the order is always the stored delivery_fee_paisa, exactly as
--   before this migration).
--
--   orders.delivery_zone_id — the zone chosen for THIS order, set only
--   by the till at creation (or while the order is still editable).
--   NULL on every historical order, on storefront orders (the storefront
--   charges the tenant's flat fee in v1 and never picks a zone) and on
--   waiter orders. ON DELETE SET NULL: deleting a zone row can never
--   break an order; the Settings UI deactivates instead of deleting so
--   the label survives on old orders.
--
-- The storefront delivery-location guard (022) is NOT touched: this
-- migration only READS delivery_lat/delivery_lng (the board plots the
-- pins the guard guarantees); the columns, the checkout flow and the
-- server-side LOCATION_REQUIRED check stay exactly as they are.
-- ============================================================================

CREATE TABLE IF NOT EXISTS delivery_zones (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    fee_paisa  integer     NOT NULL DEFAULT 0 CHECK (fee_paisa >= 0),
    is_active  boolean     NOT NULL DEFAULT true,
    sort_order integer     NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_delivery_zones_tenant
    ON delivery_zones (tenant_id, is_active, sort_order, name);

ALTER TABLE delivery_zones ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS delivery_zones_tenant_isolation ON delivery_zones;
CREATE POLICY delivery_zones_tenant_isolation ON delivery_zones
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Grants — pos_app CRUD on the new table (RLS still applies). The
-- orders column rides the existing table grants. (Added at the
-- finisher's staging battery: without this line every zones query
-- failed 42501 for the app role — 026/027 carry the same grant.)
GRANT SELECT, INSERT, UPDATE, DELETE ON delivery_zones TO pos_app;

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS delivery_zone_id uuid
        REFERENCES delivery_zones (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_orders_delivery_zone
    ON orders (delivery_zone_id) WHERE delivery_zone_id IS NOT NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (28, 'Delivery zones: delivery_zones table (tenant RLS, name + fee_paisa + is_active) and orders.delivery_zone_id (till-set only; storefront orders keep the flat fee and a NULL zone). Storefront location guard (022) untouched — the Delivery Board only reads delivery_lat/lng.')
ON CONFLICT (version) DO NOTHING;
