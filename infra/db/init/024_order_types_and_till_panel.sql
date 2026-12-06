-- ============================================================================
-- AsanTech POS — 024: Service + Drive-Thru order types, per-type order
-- details, till panel layout, per-type prep estimates
-- ============================================================================
-- Builds on 001–023. All changes additive:
--
--   1. Two new order types: 'service' and 'drive_thru' — counter types
--      like takeaway (no table, no customer/address required, no
--      delivery fee; allowed offline exactly like dine_in/takeaway).
--      The orders CHECK from 007 is widened under its stable name
--      orders_type_check. Existing rows are untouched (the five values
--      are a superset). service_charges.applies_to is widened the same
--      way so a charge can target the new types; 'all' charges already
--      covered them.
--
--   2. Per-type order details: orders.guests (head-count for dine-in /
--      service) + orders.order_context (jsonb) for the rest —
--      drive_thru: vehicle_token, vehicle_number; takeaway: pickup_note,
--      handled_by_user_id; service: service_type, waiter_user_id.
--      Display data only: it never feeds the bill, and it is NEVER
--      printed on a receipt or slip (receipt output is unchanged).
--
--   3. tenant_settings.till_panel_layout (jsonb) — the per-tenant till
--      order-panel layout chosen in the till's Customize mode:
--        { "sections": [{ "id": "customer"|"dine"|"delivery"|"counter"
--                              |"discount",
--                         "visible": bool }, ...ordered],
--          "panelWidthPx": 360..480 | null }
--      NULL = the standard layout (default section order, all visible,
--      standard panel width). Core blocks (cart items, totals, the
--      Hold/KOT/Void row, Pay) are NOT in this JSON and can never be
--      hidden or moved — the money path is not customizable.
--
--   4. tenant_settings.est_prep_by_type (jsonb) — the kitchen's typical
--      prep window PER ORDER TYPE, shown on the till panel's order
--      strip ("EST. 20 – 25 min" / "EST. 15 min"):
--        { "dine_in": {"min": 20, "max": 25}, "takeaway": {"min": 15,
--          "max": null}, "delivery": {"min": 40, "max": null},
--          "service": {"min": 20, "max": 25},
--          "drive_thru": {"min": 15, "max": null} }
--      NULL column (or a missing type) = the defaults above; a type
--      with BOTH values null hides the strip for that type. Display
--      only — never printed.
-- ============================================================================

ALTER TABLE orders DROP CONSTRAINT orders_type_check;
ALTER TABLE orders ADD CONSTRAINT orders_type_check
    CHECK (type IN ('dine_in', 'takeaway', 'delivery', 'service', 'drive_thru'));

ALTER TABLE service_charges DROP CONSTRAINT IF EXISTS service_charges_applies_to_check;
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
   WHERE conrelid = 'service_charges'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%applies_to%';
  IF c IS NOT NULL AND c <> 'service_charges_applies_to_check' THEN
    EXECUTE format('ALTER TABLE service_charges DROP CONSTRAINT %I', c);
  END IF;
END $$;
ALTER TABLE service_charges ADD CONSTRAINT service_charges_applies_to_check
    CHECK (applies_to IN ('all', 'dine_in', 'takeaway', 'delivery', 'service', 'drive_thru'));

ALTER TABLE orders
    ADD COLUMN guests integer
        CHECK (guests IS NULL OR guests BETWEEN 1 AND 200),
    ADD COLUMN order_context jsonb;

ALTER TABLE tenant_settings
    ADD COLUMN till_panel_layout jsonb,
    ADD COLUMN est_prep_by_type jsonb;

INSERT INTO _meta.schema_version (version, description)
VALUES (24, 'Order types service + drive_thru (orders_type_check widened; service_charges.applies_to widened to match); orders.guests + orders.order_context jsonb for per-type details (vehicle token/number, pickup note, handled-by, service type, service waiter — display only, never printed); tenant_settings.till_panel_layout jsonb (till order-panel customize; NULL = standard layout, core money path never customizable); tenant_settings.est_prep_by_type jsonb (per-type prep estimates for the till EST strip; NULL = defaults dine_in 20-25 / takeaway 15 / delivery 40 / service 20-25 / drive_thru 15; a type with both null hides the strip)')
ON CONFLICT (version) DO NOTHING;
