-- 246: Session identity per user (owner Dec 17, 2026).
--
-- Every user has a permanent till identity: owner 99, Owner 2 98,
-- supervisors 89 downwards, Counter 1 user 1, Counter 2 user 2.
-- Session/float/drawer/sales are separated by this number; closing
-- one till never stops another.
ALTER TABLE users ADD COLUMN IF NOT EXISTS till_counter_no integer
  CHECK (till_counter_no IS NULL OR (till_counter_no >= 1 AND till_counter_no <= 999));

-- A partial earlier run may have assigned duplicates. Keep the
-- earliest user for each tenant/till and clear later duplicates;
-- ensureTillCounterNo assigns those users the next free identity.
WITH ranked AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY tenant_id, till_counter_no
           ORDER BY created_at, id
         ) AS rn
    FROM users
   WHERE till_counter_no IS NOT NULL
)
UPDATE users u SET till_counter_no = NULL
  FROM ranked
 WHERE ranked.id = u.id AND ranked.rn > 1;

-- Backfill owners/supervisors only into a free identity. The first
-- ten in each role get 99..90 / 89..80; later users stay NULL until
-- first use rather than colliding with a counter identity.
WITH ranked AS (
  SELECT u.id,
         u.tenant_id,
         CASE lower(r.name)
           WHEN 'owner' THEN 100 - ROW_NUMBER() OVER (
             PARTITION BY u.tenant_id, lower(r.name)
             ORDER BY u.created_at, u.id
           )
           WHEN 'supervisor' THEN 90 - ROW_NUMBER() OVER (
             PARTITION BY u.tenant_id, lower(r.name)
             ORDER BY u.created_at, u.id
           )
           ELSE NULL
         END AS till_no
    FROM users u JOIN roles r ON r.id = u.role_id
   WHERE lower(r.name) IN ('owner', 'supervisor')
     AND u.till_counter_no IS NULL
)
UPDATE users u SET till_counter_no = ranked.till_no
  FROM ranked
 WHERE ranked.id = u.id
   AND u.till_counter_no IS NULL
   AND ranked.till_no BETWEEN 80 AND 99
   AND NOT EXISTS (
     SELECT 1 FROM users taken
      WHERE taken.tenant_id = ranked.tenant_id
        AND taken.till_counter_no = ranked.till_no
        AND taken.id <> u.id
   );

-- Counter users take the number in their name/email only when it is
-- a real counter number (1-79). Test names such as
-- counter1797263465010 must never be cast to integer. If two users
-- claim the same number, only the earliest gets it.
WITH parsed AS (
  SELECT u2.id,
         u2.tenant_id,
         u2.created_at,
         CASE
           WHEN length(m.n_text) BETWEEN 1 AND 2 THEN m.n_text::integer
           ELSE NULL
         END AS n
    FROM users u2
    JOIN roles r ON r.id = u2.role_id
    CROSS JOIN LATERAL (
      SELECT substring(
        lower(COALESCE(u2.email, '') || ' ' || COALESCE(u2.full_name, ''))
        FROM 'counter[^0-9]*([0-9]+)'
      ) AS n_text
    ) m
   WHERE lower(r.name) NOT IN ('owner', 'supervisor')
     AND u2.till_counter_no IS NULL
), ranked AS (
  SELECT id,
         tenant_id,
         n,
         ROW_NUMBER() OVER (
           PARTITION BY tenant_id, n
           ORDER BY created_at, id
         ) AS rn
    FROM parsed
   WHERE n BETWEEN 1 AND 79
)
UPDATE users u SET till_counter_no = ranked.n
  FROM ranked
 WHERE ranked.id = u.id
   AND ranked.rn = 1
   AND u.till_counter_no IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM users taken
      WHERE taken.tenant_id = ranked.tenant_id
        AND taken.till_counter_no = ranked.n
        AND taken.id <> u.id
   );

CREATE UNIQUE INDEX IF NOT EXISTS users_tenant_till_counter_no_uidx
  ON users (tenant_id, till_counter_no)
  WHERE till_counter_no IS NOT NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (246, 'Retail till identity safe backfill and uniqueness: users.till_counter_no (owner 99, owner2 98, supervisor 89, counter users own number) so shift close never stops another till')
ON CONFLICT (version) DO NOTHING;
