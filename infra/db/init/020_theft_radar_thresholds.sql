-- ============================================================================
-- AsanTech POS — 020: Theft Radar thresholds
-- ============================================================================
-- Builds on 001–019. The Theft Radar (Reports) reads ONLY rows the till
-- already wrote (orders / order_voids / till_sessions) — this migration
-- adds no event data at all, only the tenant's alert limits, stored on
-- tenant_settings next to every other tenant preference (003):
--
--   radar_discount_percent      — flag a staff member whose discounts
--                                 exceed this % of their own gross sales
--                                 in the period (default 15).
--   radar_void_count            — flag a staff member with MORE than
--                                 this many voids in the period
--                                 (default 3).
--   radar_single_amount_paisa   — a single void, refund or discount at
--                                 or above this amount is listed as a
--                                 large single event (default Rs 500).
--   radar_session_variance_paisa — flag a staff member when one closed
--                                 session's cash variance exceeds this
--                                 amount either way (default Rs 100).
--
-- Defaults match the product defaults, so a tenant that never opens
-- the editor gets exactly the documented behaviour, and existing
-- tenant_settings rows pick the defaults up from the column defaults.
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN radar_discount_percent integer NOT NULL DEFAULT 15
        CHECK (radar_discount_percent BETWEEN 0 AND 100),
    ADD COLUMN radar_void_count integer NOT NULL DEFAULT 3
        CHECK (radar_void_count >= 0),
    ADD COLUMN radar_single_amount_paisa integer NOT NULL DEFAULT 50000
        CHECK (radar_single_amount_paisa >= 0),
    ADD COLUMN radar_session_variance_paisa integer NOT NULL DEFAULT 10000
        CHECK (radar_session_variance_paisa >= 0);

INSERT INTO _meta.schema_version (version, description)
VALUES (20, 'Theft Radar thresholds on tenant_settings: radar_discount_percent (15), radar_void_count (3), radar_single_amount_paisa (Rs 500), radar_session_variance_paisa (Rs 100) — limits only; the radar itself reads orders/order_voids/till_sessions')
ON CONFLICT (version) DO NOTHING;
