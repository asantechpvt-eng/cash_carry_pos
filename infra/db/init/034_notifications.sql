-- ============================================================================
-- AsanTech POS — 034: Notification system (bell history + per-user prefs)
-- ============================================================================
-- FINAL number 034 (settled at Batch-3 finisher merge time); the file
-- number and the schema_version row below move together.
--
-- The professional notification system (owner-approved plan, Oct 2026):
-- one persistent, per-user notification stream behind the top-bar bell,
-- fed by producers at the real domain moments (online order, KOT round,
-- order ready, rider transitions, reservations, feedback) plus sweeps
-- that re-state the Smart Alerts rules (lib/ai/alerts) as bell rows.
-- Toasts and sounds are presentation over these rows — a missed popup
-- is never a lost alert, because the ROW is the record.
--
--   * notifications — ONE ROW PER RECIPIENT USER (fan-out at creation
--     time, addressed by user_id, so role scoping is by construction:
--     a cashier's bell can only ever contain rows addressed to them).
--     payload carries the ids a surface needs (order_id, ...) plus an
--     optional `dedupe` subject for sweep kinds. dedupe_key is the
--     materialised dedupe identity (kind + subject) — stored as a
--     plain column so the unique partial index below stays a simple
--     btree and inserts can ON CONFLICT DO NOTHING.
--
--   * notification_prefs — one row per user: { muted, kinds: { <kind>:
--     { toast, sound } } } as jsonb. Absent row = everything on. The
--     bell row is ALWAYS recorded regardless of prefs — prefs govern
--     only the toast popup and the sound.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Notifications — per-recipient rows, newest-first read pattern.
-- ----------------------------------------------------------------------------
CREATE TABLE notifications (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind       text NOT NULL,
    title      text NOT NULL,
    body       text NOT NULL DEFAULT '',
    href       text,
    payload    jsonb NOT NULL DEFAULT '{}'::jsonb,
    dedupe_key text,
    read_at    timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_notifications_user_created
    ON notifications (tenant_id, user_id, created_at DESC);
CREATE INDEX idx_notifications_user_unread
    ON notifications (tenant_id, user_id) WHERE read_at IS NULL;
-- Sweep dedupe: at most one row per (tenant, user, dedupe identity).
CREATE UNIQUE INDEX uq_notifications_dedupe
    ON notifications (tenant_id, user_id, dedupe_key)
    WHERE dedupe_key IS NOT NULL;

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY notifications_tenant_isolation ON notifications
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Notification preferences — per user, jsonb (absent = all on).
-- ----------------------------------------------------------------------------
CREATE TABLE notification_prefs (
    tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    prefs     jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id)
);

ALTER TABLE notification_prefs ENABLE ROW LEVEL SECURITY;
CREATE POLICY notification_prefs_tenant_isolation ON notification_prefs
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD (RLS still applies).
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON notifications TO pos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_prefs TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (34, 'Notification system: notifications (one row per recipient user; kind/title/body/href/payload; dedupe_key with unique partial index for sweep kinds) + notification_prefs (per-user jsonb: master mute + per-kind toast/sound; absent = all on)')
ON CONFLICT (version) DO NOTHING;
