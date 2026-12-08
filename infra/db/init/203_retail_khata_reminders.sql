-- ============================================================================
-- AsanTech POS — 203: Udhaar (khata) reminders
-- (owner order Dec 8, 2026: "khata customers ko due date par auto
-- reminder jaye" — Udhaar reminder list with due dates + a
-- "Reminded on" record, WhatsApp one-click only, no SMS, no paid API)
-- ============================================================================
-- Customer khata has never had a due date: the ledger only ages
-- balances FIFO (0–30 / 31–60 / 60+ days). This migration adds the
-- two things the reminders list needs:
--   1. tenant_settings.khata_due_days — how many days after a credit
--      sale (or opening balance) the amount falls due. Default 30,
--      owner-changeable from the Udhaar Reminders screen. The due
--      date of a customer's unpaid balance is the OLDEST unpaid
--      FIFO lot's date + khata_due_days (lib/retail-khata-reminders).
--   2. khata_reminders — one row per reminder sent (WhatsApp
--      one-click): who was reminded, when, by whom, how much they
--      owed and what the due date was. The list shows "Reminded on
--      <date>" from the newest row; the log itself is the audit
--      trail that a reminder is never sent twice by accident.
-- No data or behaviour change: no existing row is touched, no
-- outstanding balance moves, no sale is re-dated.
-- ============================================================================

ALTER TABLE tenant_settings
  ADD COLUMN IF NOT EXISTS khata_due_days integer NOT NULL DEFAULT 30
  CHECK (khata_due_days >= 1 AND khata_due_days <= 365);

CREATE TABLE IF NOT EXISTS khata_reminders (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    customer_id      uuid NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
    reminded_at      timestamptz NOT NULL DEFAULT now(),
    reminded_by      uuid REFERENCES users (id) ON DELETE SET NULL,
    outstanding_paisa bigint NOT NULL CHECK (outstanding_paisa > 0),
    due_date         date NOT NULL,
    channel          text NOT NULL DEFAULT 'whatsapp',
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_khata_reminders_tenant_customer
    ON khata_reminders (tenant_id, customer_id, reminded_at DESC);

ALTER TABLE khata_reminders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS khata_reminders_tenant_isolation ON khata_reminders;
CREATE POLICY khata_reminders_tenant_isolation ON khata_reminders
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON khata_reminders TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (203, 'Udhaar reminders (owner Dec 8): tenant_settings.khata_due_days (default 30) + khata_reminders log (customer, when, by whom, amount owed, due date) so the Udhaar Reminders list can show due dates and "Reminded on". No existing data touched.')
ON CONFLICT (version) DO NOTHING;
