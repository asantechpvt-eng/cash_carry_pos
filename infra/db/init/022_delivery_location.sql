-- ============================================================================
-- AsanTech POS — 022: Storefront delivery location (customer drop pin)
-- ============================================================================
-- Builds on 001–021. Delivery orders placed on the PUBLIC STOREFRONT must
-- now carry the customer's location: at checkout the customer shares
-- their GPS position and/or confirms a pin on an OpenStreetMap, and the
-- coordinates are stored on the order:
--
--   orders.delivery_lat / orders.delivery_lng — double precision, NULL
--   except on storefront delivery orders.
--
-- Why: scam protection (a placed order carries where it was placed
-- from, next to the typed address) and a real drop pin for the rider
-- (Orders detail "Open in Maps", rider "Navigate"). The typed
-- delivery_address stays exactly as it was — the paper/receipt artifact;
-- coordinates are never printed.
--
-- Till-created and waiter delivery orders are untouched: they simply
-- leave both columns NULL (no customer device exists to capture a fix
-- from at the counter). The MUST is enforced for the storefront source
-- only, in lib/storefront.ts sanitizePublicOrder: a storefront delivery
-- body without valid coordinates is rejected 400 LOCATION_REQUIRED.
-- ============================================================================

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS delivery_lat double precision,
    ADD COLUMN IF NOT EXISTS delivery_lng double precision;

INSERT INTO _meta.schema_version (version, description)
VALUES (22, 'Storefront delivery location: orders.delivery_lat/delivery_lng (nullable) — required + validated for storefront delivery orders only; till/waiter delivery orders leave them NULL')
ON CONFLICT (version) DO NOTHING;
