-- ============================================================================
-- AsanTech POS — 086: Waiter offline round idempotency (kot_tickets.client_ref)
-- + section demand idempotency (stock_demands.client_ref)
-- ============================================================================
-- Builds on 083 (schema v83). It does NOT depend on 084 (Desi template)
-- or 085 (staff leave/advance requests) — those are sibling branches'
-- migrations; this one applies cleanly after any of them.
--
-- Owner order, 25 Oct 2026 ("offline b chlna chahye waiter k pas b yrr
-- ye"): the waiter tablet queues orders while offline and syncs them
-- on reconnect. An order's create is deduplicated by
-- orders.client_ref (006) — but a ROUND appended to an already-synced
-- order while offline needs its own key: without one, a replayed
-- round op (response lost mid-drain) would append the same lines a
-- second time as a NEW round, and the kitchen would cook the round
-- twice.
--
--   kot_tickets.client_ref — the client-generated UUID of the
--     waiter_round op that produced the round's tickets, stamped
--     by the waiter sync endpoint (POST /api/waiter/orders/sync).
--     NULL on every ticket the online paths create (the online
--     rounds route never sets it) — the column is purely the
--     offline sync's idempotency key.
--
--   Why no UNIQUE index: one round produces one ticket PER STATION,
--   and all of them share the round's single clientRef — a unique
--   (tenant, client_ref) would reject the round's own second
--   ticket. The dedupe is the sync endpoint's pre-check inside its
--   transaction (SELECT 1 FROM kot_tickets WHERE order_id + client_ref),
--   with the order row locked FOR UPDATE first, so two appends to
--   the same order serialise. The plain index below serves that
--   lookup. Drains are sequential per device, and a clientRef is
--   minted per device-op, so the check-then-insert cannot race in
--   practice; the (order_id, station_id, kot_round) UNIQUE already
--   on the table is the second line of defence for ticket rows.
-- ----------------------------------------------------------------------------

ALTER TABLE kot_tickets ADD COLUMN IF NOT EXISTS client_ref uuid;

CREATE INDEX IF NOT EXISTS idx_kot_tickets_client_ref
    ON kot_tickets (tenant_id, order_id, client_ref)
    WHERE client_ref IS NOT NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (86, 'Waiter offline round idempotency: kot_tickets.client_ref stamps the waiter_round op that produced a round''s tickets, so a replayed round sync answers duplicate instead of cooking the round twice; section demand idempotency: stock_demands.client_ref so a queued offline demand sends exactly once')
ON CONFLICT (version) DO NOTHING;

-- Section demand idempotency (owner order, 25 Oct 2026 — offline
-- must work for section staff too): a demand composed offline is
-- queued on the device and sent on reconnect. The device mints one
-- clientRef per queued demand; the demands POST route answers
-- duplicate when it sees the same key again (response lost
-- mid-drain), so the demand is raised exactly once. No UNIQUE
-- index: the dedupe is the route's pre-check inside its transaction,
-- mirroring the kot_tickets round key above.
ALTER TABLE stock_demands ADD COLUMN IF NOT EXISTS client_ref uuid;

CREATE INDEX IF NOT EXISTS idx_stock_demands_client_ref
    ON stock_demands (tenant_id, client_ref)
    WHERE client_ref IS NOT NULL;
