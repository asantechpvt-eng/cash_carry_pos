-- ============================================================================
-- AsanTech POS — 239: One account, one active login (owner Dec 15, 2026)
-- ============================================================================
-- Owner: "ak account just ak jga e login ho sky multiple or dosri jga
-- login na kr sky jb tk phly wala logout na ho" — an account may be
-- logged in at only one place; a second login is refused until the
-- first logs out.
--
-- user_active_sessions holds at most ONE row per user (user_id is the
-- primary key): the place that currently holds the account. source is
-- 'web' for a browser login or 'offline' for the offline POS sync
-- device, so the offline counter counts as the same one place.
-- last_seen_at is the heartbeat (touched by authenticated API calls);
-- a row unseen for 30 minutes is stale and the next login may take
-- the account over, so a closed/crashed device never locks the user
-- out for long. Logout deletes the row at once. The owner can force
-- logout from Users (deletes the row; the old token then fails its
-- next API check). Tokens issued before this migration carry no
-- session id and are grandfathered until logout/expiry (12h) — the
-- first /api/me call claims the account for them if it is free.
-- ============================================================================

CREATE TABLE IF NOT EXISTS user_active_sessions (
    user_id      uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    session_id   uuid NOT NULL,
    source       text NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'offline')),
    device_label text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_active_sessions_tenant
    ON user_active_sessions (tenant_id);

ALTER TABLE user_active_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_active_sessions_tenant_isolation ON user_active_sessions;
CREATE POLICY user_active_sessions_tenant_isolation ON user_active_sessions
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON user_active_sessions TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (239, 'One account one active login (owner Dec 15): user_active_sessions one row per user (web/offline source, heartbeat last_seen, 30-min stale takeover, logout/owner force-logout release); pre-239 tokens grandfathered to expiry')
ON CONFLICT (version) DO NOTHING;
