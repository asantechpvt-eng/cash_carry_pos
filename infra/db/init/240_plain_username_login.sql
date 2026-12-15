-- 240: plain username login (owner Dec 15: "username @ ke baghair set
-- kar sakain"). auth_lookup now also matches the part before @ when
-- the typed login has no @ (counter1 -> counter1@shop.local), but
-- only when exactly one active account matches — an ambiguous plain
-- name never logs anyone in. Exact email/plain matches unchanged.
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
       AND (lower(u.email) = lower(p_email)
            OR (position('@' in p_email) = 0
                AND lower(split_part(u.email, '@', 1)) = lower(p_email)))
  )
  SELECT id, tenant_id, full_name, email, is_active,
         password_hash, pin_hash, status
    FROM matches
   WHERE exact_match OR (SELECT count(*) FROM matches) = 1
   ORDER BY exact_match DESC
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION auth_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_lookup(text) TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (240, 'Plain username login: auth_lookup matches pre-@ part when typed login has no @ and exactly one active account matches (owner Dec 15)')
ON CONFLICT (version) DO NOTHING;
