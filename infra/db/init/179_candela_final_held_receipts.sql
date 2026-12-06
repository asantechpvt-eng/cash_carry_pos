-- ============================================================================
-- 179 — Candela final: server-shared receipt holding.
-- ============================================================================
-- Candela audit row 135 ("Receipt Holding [0/2]") is partial: the
-- C5 hold (173) is device-local only — a bill held on counter A
-- cannot be retrieved on counter B, and the cap of 2 was enforced
-- only in the browser. This migration adds the shared table so a
-- hold is visible to every counter of the same tenant:
--
--   retail_held_receipts — one row per held bill. The bill column
--   carries the FULL HeldBill payload as JSON (lines + discount +
--   customer + tender + salesperson + bank + note + adjustment +
--   type + copies + stickers) — the server never interprets the
--   bill, it stores it; the counter's resumeHeld reprice logic
--   still runs on resume, exactly as for a local hold.
--
--   held_by / device_key are display only (who held it, on which
--   device) — the hold belongs to the TENANT, not the user, so any
--   counter role of the same tenant may resume or discard it.
--
--   The cap of 2 is enforced by the API (count-then-insert inside
--   the request, 409 when already 2) — the table itself carries no
--   cap constraint, because a hard DB cap would also block the
--   offline pending-sync path, which must be able to keep a local
--   hold when the server is already full.
--
-- Standing rules honoured (same as 001–178):
--   * tenant_id + hardened RLS from 002, policy exactly like
--     retail_grns (038).
--   * No existing table is altered.
-- ============================================================================

CREATE TABLE retail_held_receipts (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id   uuid        REFERENCES branches (id) ON DELETE SET NULL,
    held_by     uuid        REFERENCES users (id) ON DELETE SET NULL,
    device_key  text,
    bill        jsonb       NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_held_receipts_tenant_created
    ON retail_held_receipts (tenant_id, created_at DESC);

ALTER TABLE retail_held_receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_held_receipts_tenant_isolation ON retail_held_receipts
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_held_receipts TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (179, 'Candela final server-shared receipt holding: retail_held_receipts (tenant, branch, held_by, device_key, full HeldBill jsonb) — RLS tenant-isolated like retail_grns (038); cap of 2 enforced by the holds API, not the table')
ON CONFLICT (version) DO NOTHING;
