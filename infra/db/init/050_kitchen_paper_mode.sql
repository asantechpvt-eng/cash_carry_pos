-- ============================================================================
-- AsanTech POS — 050: Kitchen paper mode (run a kitchen with no KDS screen)
-- ============================================================================
-- Builds on 045 (schema v45). Owner order, 19 Oct 2026: a restaurant whose
-- kitchen has NO LCD/screen yet cannot work the KDS acknowledgement flow —
-- paid orders sat on the board as "In kitchen — awaiting ack" forever,
-- because only the kitchen screen can acknowledge, and serve is chained
-- behind it. This migration adds the tenant's kitchen handling mode:
--
--   tenant_settings.kitchen_mode — 'kds' (DEFAULT: today's behaviour,
--     byte-identical for every existing tenant) or 'paper' (tickets are
--     acknowledged automatically at creation and the kitchen works from
--     printed slips; the waiter can mark orders served).
--
--   kot_tickets.acknowledged_via — HOW a ticket got acknowledged:
--     'user' (a person pressed Acknowledge on the KDS) or 'paper_mode'
--     (the system auto-acknowledged it because the tenant runs paper
--     mode). NULL on rows acknowledged before this migration — history
--     is never rewritten. Auto-acks NEVER set acknowledged_by: no fake
--     kitchen user is ever invented.
--
-- Written only through PUT /api/settings/general (owner + PIN), which
-- also sweeps the tenant's outstanding 'new' tickets when the mode is
-- switched to 'paper'. No RLS change — both tables already carry the
-- tenant policy.

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS kitchen_mode text NOT NULL DEFAULT 'kds';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'tenant_settings_kitchen_mode_check'
           AND conrelid = 'tenant_settings'::regclass
    ) THEN
        ALTER TABLE tenant_settings
            ADD CONSTRAINT tenant_settings_kitchen_mode_check
            CHECK (kitchen_mode IN ('kds', 'paper'));
    END IF;
END $$;

ALTER TABLE kot_tickets
    ADD COLUMN IF NOT EXISTS acknowledged_via text NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'kot_tickets_acknowledged_via_check'
           AND conrelid = 'kot_tickets'::regclass
    ) THEN
        ALTER TABLE kot_tickets
            ADD CONSTRAINT kot_tickets_acknowledged_via_check
            CHECK (acknowledged_via IS NULL OR acknowledged_via IN ('user', 'paper_mode'));
    END IF;
END $$;

INSERT INTO _meta.schema_version (version, description)
VALUES (50, 'Kitchen paper mode: tenant_settings.kitchen_mode (kds default | paper) + kot_tickets.acknowledged_via (user | paper_mode) — paper-mode tickets auto-acknowledge at creation so a kitchen with no screen never blocks the board or the serve chain; kds stays the default and is unchanged')
ON CONFLICT (version) DO NOTHING;
