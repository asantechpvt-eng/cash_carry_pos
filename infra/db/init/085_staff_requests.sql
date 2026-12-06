-- ============================================================================
-- AsanTech POS — 085: Staff leave + advance requests (My Requests)
-- ============================================================================
-- Builds on 083 (schema v83). Owner order, 25 Oct 2026 ("Dono banao"):
-- every staff member gets a "My Requests" tab — leave requests
-- (chhutti) and advance requests (peshgi) — filed by the staff
-- member themselves, decided by someone else, never by the
-- requester.
--
-- LEAVE half — the leave_requests table (011) already carries the
-- pending/approved/rejected lifecycle and the decide route already
-- writes 'leave' attendance rows on approval; what was missing was
-- the REASON for a rejection (the owner asked for it, and the
-- requester must see why they were refused). One column:
--   leave_requests.decided_reason — the decider's reason, stored
--     on reject (required by the decide route) and optional on
--     approve; surfaced on the requester's My Requests list and in
--     the payroll leaves tab.
--
-- ADVANCE half — a pending advance can NOT live in staff_advances
-- (031): that table IS the money — inserting a request there would
-- make it a real balance, deductible from the next salary sheet
-- before anyone approved it. So requests live in their own table
-- and become real only on approval, when the decide route inserts
-- the matching staff_advances row in the same transaction:
--   advance_requests — one row per request:
--     (tenant_id, user_id, amount_paisa, reason, status,
--       decided_by, decided_at, decided_reason) — status
--       pending/approved/rejected; a request is decided at most
--       once (the route 409s on a second decision).
--     On approve the row stays as the paper trail and the money
--     lands in staff_advances (given_on = decision day, note =
--     the request's reason, created_by = the decider) — from there
--     the existing machinery takes over: the advance appears in
--     the payroll advances list, in the member's My Salary record
--     and in the next finalized sheet's deduction, exactly like
--     an owner-entered advance. No parallel payroll logic anywhere.
-- ----------------------------------------------------------------------------

ALTER TABLE leave_requests
    ADD COLUMN IF NOT EXISTS decided_reason text;

CREATE TABLE IF NOT EXISTS advance_requests (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    user_id        uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    amount_paisa   bigint      NOT NULL CHECK (amount_paisa > 0),
    reason         text,
    status         text        NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'approved', 'rejected')),
    decided_by     uuid        REFERENCES users (id) ON DELETE SET NULL,
    decided_at     timestamptz,
    decided_reason text,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_advance_requests_tenant
    ON advance_requests (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_advance_requests_user
    ON advance_requests (tenant_id, user_id, created_at DESC);

ALTER TABLE advance_requests ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE tablename = 'advance_requests'
           AND policyname = 'advance_requests_tenant_isolation'
    ) THEN
        CREATE POLICY advance_requests_tenant_isolation ON advance_requests
            USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
    END IF;
END $$;

GRANT SELECT, INSERT, UPDATE ON advance_requests TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (85, 'Staff requests (My Requests): advance_requests table — a pending advance lives apart from staff_advances (the money) and becomes a real advance only on approval, in the same transaction; leave_requests gains decided_reason so a rejection carries its reason to the requester')
ON CONFLICT (version) DO NOTHING;
