-- ============================================================================
-- AsanTech POS — 268: Server account flag (owner Dec 31, 2026)
-- ============================================================================
-- Candela-style "Server" login: on the main computer one separate
-- account exists only to keep the server running and to watch it —
-- server status, connected counters and the session history, read
-- only. It holds NO permission and may sign in ONLY inside the
-- offline app on the main computer itself; the live web and every
-- counter computer refuse it at login, and every API route except
-- its own Server page APIs refuses its session (app proxy gate).
--
-- The mark is a flag on the user row (is_server_account), NOT a
-- role: roles can be edited in Users, a flag cannot be granted by
-- ticking a permission. The offline seed creates exactly one such
-- account (username "server") on the main install; normal accounts
-- are untouched (default false).
--
-- auth_lookup() gains the flag so the login route can refuse the
-- server account BEFORE a session is issued. The return type
-- changes, so the function is dropped and recreated (the 011
-- pattern); the body is the 251 body plus the one new column.
-- ============================================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_server_account boolean NOT NULL DEFAULT false;

DROP FUNCTION IF EXISTS auth_lookup(text);
CREATE FUNCTION auth_lookup(p_email text)
RETURNS TABLE (
  user_id           uuid,
  tenant_id         uuid,
  full_name         text,
  email             text,
  is_active         boolean,
  password_hash     text,
  pin_hash          text,
  tenant_status     text,
  is_server_account boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH matches AS (
    SELECT u.id, u.tenant_id, u.full_name, u.email, u.is_active,
           c.password_hash, c.pin_hash, t.status,
           u.is_server_account,
           (lower(u.email) = lower(p_email)) AS exact_match
      FROM users u
      JOIN user_credentials c ON c.user_id = u.id
      JOIN tenants t ON t.id = u.tenant_id
     WHERE u.is_active
       AND u.email IS NOT NULL
       AND NOT (u.email LIKE 'deleted-%')
       AND (lower(u.email) = lower(p_email)
            OR (position('@' in p_email) = 0
                AND lower(split_part(u.email, '@', 1)) = lower(p_email)))
  )
  SELECT id, tenant_id, full_name, email, is_active,
         password_hash, pin_hash, status, is_server_account
    FROM matches
   WHERE exact_match
      OR (SELECT count(DISTINCT tenant_id) FROM matches) = 1
   ORDER BY exact_match DESC,
            (lower(email) LIKE '%@offline.local') ASC
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION auth_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_lookup(text) TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (268, 'Server account: users.is_server_account flag (default false) + auth_lookup returns it — one Server login on the offline main computer only, no permissions, read-only Server page (owner Dec 31)')
ON CONFLICT (version) DO NOTHING;
