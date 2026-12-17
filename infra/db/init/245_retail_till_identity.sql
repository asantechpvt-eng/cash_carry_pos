-- 245: Session identity per user (owner Dec 17, 2026: "Shift closed
-- Counter1 closed Owner2 owner apna off dono same session identity
-- counter_no user device fix").
--
-- Owner till (99) se Owner 2 bhi wohi session share karta tha, aur
-- device par Counter 1 save ho to owner close Counter 1 band kar
-- deta tha. Har user ki apni till identity: users.till_counter_no
-- — owner 99, Owner 2 98, supervisor 89..., Counter 1 user 1,
-- Counter 2 user 2. Session/float/drawer/sales sab is number se
-- alag; ek ka shift close doosre ko nahi rokta.
ALTER TABLE users ADD COLUMN IF NOT EXISTS till_counter_no integer
  CHECK (till_counter_no IS NULL OR (till_counter_no >= 1 AND till_counter_no <= 999));

-- Backfill: owners 99 neeche (pehla owner 99 = "Owner", doosra 98
-- = "Owner 2"), supervisors 89 neeche, counter users apne naam/
-- email ke number par (counter1 -> 1, counter2 -> 2).
WITH ranked AS (
  SELECT u.id,
         CASE lower(r.name)
           WHEN 'owner' THEN 100 - ROW_NUMBER() OVER (PARTITION BY u.tenant_id, lower(r.name) ORDER BY u.created_at, u.id)
           WHEN 'supervisor' THEN 90 - ROW_NUMBER() OVER (PARTITION BY u.tenant_id, lower(r.name) ORDER BY u.created_at, u.id)
           ELSE NULL
         END AS till_no
    FROM users u JOIN roles r ON r.id = u.role_id
   WHERE lower(r.name) IN ('owner', 'supervisor')
)
UPDATE users u SET till_counter_no = ranked.till_no
  FROM ranked WHERE ranked.id = u.id AND u.till_counter_no IS NULL;

UPDATE users u SET till_counter_no = m.n
  FROM (
    SELECT u2.id,
           NULLIF(substring(lower(COALESCE(u2.email, '') || ' ' || COALESCE(u2.full_name, ''))
                           FROM 'counter[^0-9]*([0-9]+)'), '')::integer AS n
      FROM users u2 JOIN roles r ON r.id = u2.role_id
     WHERE lower(r.name) NOT IN ('owner', 'supervisor')
  ) m
 WHERE m.id = u.id AND u.till_counter_no IS NULL
   AND m.n IS NOT NULL AND m.n BETWEEN 1 AND 79;

INSERT INTO _meta.schema_version (version, description)
VALUES (245, 'Retail till identity per user: users.till_counter_no (owner 99, owner2 98, supervisor 89, counter users own number) so shift close never stops another till')
ON CONFLICT (version) DO NOTHING;
