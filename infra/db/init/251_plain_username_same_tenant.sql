-- 251: plain username login duplicate local/live (owner Dec 19:
-- "Counter2 login nahi"). Offline seed Counter 2
-- (counter2@offline.local) aur live-imported Counter 2
-- (counter2@shop.local) dono active hon to plain "counter2"
-- ambiguous tha aur login band ho jata tha. Ab: exact email
-- hamesha jeet-ta hai; plain username ke saare matches ek hi
-- tenant ke hon to live (non-@offline.local) account jeet-ta
-- hai; alag tenants mein ambiguous plain naam ab bhi band hai.
CREATE OR REPLACE FUNCTION auth_lookup(p_email text)
RETURNS TABLE (
  user_id       uuid,
  tenant_id     uuid,
  full_name     text,
  email         text,
  is_active     boolean,
  password_hash text,
  pin_hash      text,
  tenant_status text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH matches AS (
    SELECT u.id, u.tenant_id, u.full_name, u.email, u.is_active,
           c.password_hash, c.pin_hash, t.status,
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
         password_hash, pin_hash, status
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
VALUES (251, 'Plain username login: same-tenant duplicate local/live resolves to live account, cross-tenant ambiguous stays blocked (owner Dec 19)')
ON CONFLICT (version) DO NOTHING;
