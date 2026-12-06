-- ============================================================================
-- AsanTech POS — 083: Server-side slip print records (cross-device REPRINT)
-- ============================================================================
-- Builds on 082 (schema v82). Owner order, 24 Oct 2026 ("apny hisb sy
-- sb logic correct set kr do"): the REPRINT mark's authority moves
-- from the till PC to the server. Until now the print record lived
-- ONLY in per-device localStorage (asantech.printedSlips.v1) — a
-- kitchen slip printed from the waiter's phone never marked the till
-- PC's record (and vice versa), so the other device could present
-- the same copy as a FIRST copy (unmarked) and the kitchen could
-- cook it twice.
--
--   slip_prints — one row per physical copy actually PRINTED:
--     (tenant_id, order_id, print_key) UNIQUE — a copy is marked
--       once, forever; a second print of the same copy inserts
--       nothing (ON CONFLICT DO NOTHING), so a mark can never
--       double.
--     print_key — the same key string the device record already
--       computes (ticket id — or order/round/fired-at fallback —
--       | banner kind | copy kind), so the server record and the
--       device cache name the same paper.
--     ticket_id / round / banner_kind / copy_kind — parsed columns
--       for reading/debugging; banner_kind 'kot' = the plain round
--       slip, 'additional' / 'updated' / 'cancel' are their own
--       documents with their own print state (a CANCEL's print
--       never taints the round's cook slip, and vice versa).
--     copy_kind 'kitchen' | 'cashier' — a cashier copy's print
--       never marks the kitchen copy (and vice versa).
--     printed_by / device_label — who printed, from which device
--       (display only; the mark itself is the fact).
--
-- The device cache stays as a fast local cache: clients merge the
-- server's marks for an order into it when a slip surface opens,
-- and POST new marks at the same moments they write the cache
-- today (browser Print with the copy as the job's document, or a
-- QZ job sent). Offline prints queue in the device's pending
-- queue and sync with the outbox drain; the server resolves a
-- `local:<clientRef>` order ref to the synced order (and answers
-- ORDER_NOT_SYNCED until the sale lands), so an offline print
-- still marks once it syncs, never twice. Mere presentation never
-- writes here — the REPRINT criterion (v2: PRINTED, not
-- presented) is unchanged, as are the converted-self-order
-- exception (confirm copies forced marked) and the fresh
-- self-order rule (unmarked).
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS slip_prints (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id     uuid        REFERENCES branches (id) ON DELETE CASCADE,
    order_id      uuid        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    ticket_id     text,
    round         integer,
    banner_kind   text        NOT NULL DEFAULT 'kot'
                  CHECK (banner_kind IN ('kot', 'additional', 'updated', 'cancel')),
    copy_kind     text        NOT NULL
                  CHECK (copy_kind IN ('kitchen', 'cashier')),
    print_key     text        NOT NULL,
    printed_at    timestamptz NOT NULL DEFAULT now(),
    printed_by    uuid        REFERENCES users (id) ON DELETE SET NULL,
    device_label  text,
    UNIQUE (tenant_id, order_id, print_key)
);
CREATE INDEX IF NOT EXISTS idx_slip_prints_order
    ON slip_prints (tenant_id, order_id);
CREATE INDEX IF NOT EXISTS idx_slip_prints_ticket
    ON slip_prints (tenant_id, ticket_id);

ALTER TABLE slip_prints ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE tablename = 'slip_prints'
           AND policyname = 'slip_prints_tenant_isolation'
    ) THEN
        CREATE POLICY slip_prints_tenant_isolation ON slip_prints
            USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
    END IF;
END $$;

GRANT SELECT, INSERT ON slip_prints TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (83, 'Server-side slip print records: slip_prints marks each physical copy actually printed (tenant+order+print_key unique — a copy marks once, never twice); the REPRINT mark is now cross-device (till, waiter phone, KDS all read the server record, localStorage stays a fast cache); offline prints queue and sync with the outbox drain')
ON CONFLICT (version) DO NOTHING;
