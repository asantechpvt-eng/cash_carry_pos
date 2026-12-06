-- ============================================================================
-- AsanTech POS — 006: Offline-first till sync (Phase 5)
-- ============================================================================
-- Builds on 001–005. The till must keep selling when the internet or the
-- VPS drops (Guarantee #1 + master plan §2 standard: "internet jaye to
-- cashier ko pata bhi na chale"). Offline sales queue on the till in an
-- outbox; on reconnect they drain, IN ORDER, to POST /api/till/sync.
--
--   orders.client_ref            — the client-generated UUID idempotency
--                                  key of an offline-queued sale. The
--                                  partial UNIQUE index below makes a
--                                  duplicate sync physically impossible:
--                                  re-sending the same op returns the
--                                  existing order instead of creating a
--                                  twin (no duplicate orders, ever).
--   orders.synced_from_offline   — true for orders that were sold offline
--                                  and arrived via the sync endpoint.
--   orders.price_variance_paisa  — signed difference between what the
--                                  same cart costs at sync-time database
--                                  prices and what the customer actually
--                                  paid offline (current - sold). 0 when
--                                  prices did not move (or when a line's
--                                  menu row is gone and the comparison
--                                  cannot be made — that case is noted in
--                                  the order's audit entry instead).
--
-- Policy baked into the sync endpoint (lib/offline.ts): a completed sale
-- is NEVER rejected because prices moved while the till was offline. It
-- is accepted at the totals it was sold at, and the variance is recorded
-- here for the owner to see (GET /api/till/offline-flags).
--
-- Performance (Phase 5 audit): the hot read paths are
--   * reports/board: orders filtered by (tenant, trading_day, status)
--     — 004's indexes key on (tenant, branch, status, created_at) or
--     (tenant, trading_day) alone, so the status filter rides a scan of
--     the day's rows;
--   * items-sold: order_items joined to paid orders, grouped by item.
-- The two indexes below match those shapes exactly.
-- ============================================================================

ALTER TABLE orders
    ADD COLUMN client_ref uuid,
    ADD COLUMN synced_from_offline boolean NOT NULL DEFAULT false,
    ADD COLUMN price_variance_paisa integer NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX uq_orders_client_ref
    ON orders (tenant_id, client_ref)
    WHERE client_ref IS NOT NULL;

CREATE INDEX idx_orders_tenant_day_status
    ON orders (tenant_id, trading_day, status);

CREATE INDEX idx_order_items_tenant_item
    ON order_items (tenant_id, item_id, deal_id);

INSERT INTO _meta.schema_version (version, description)
VALUES (6, 'Phase 5: offline till sync — orders.client_ref idempotency, synced_from_offline, price_variance_paisa + report indexes')
ON CONFLICT (version) DO NOTHING;
