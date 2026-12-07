-- 199_retail_branch_switcher.sql — Branch Switcher (owner order,
-- Dec 8, 2026): Cash & Carry runs TWO branches, Branch 1 / Branch 2,
-- with branch-wise stock (no mixing, ever).
--
-- What this migration does (data only, no schema change — the
-- branches table, branch_id columns and stock_locations.branch_id
-- exist since 144/147):
--   1. Renames the single existing branch "Main Branch" -> "Branch 1"
--      (name only; code stays MAIN; all sales / stock / locations
--      stay on Branch 1 — nothing moves).
--   2. Creates "Branch 2" (code BRANCH2, address/phone NULL — the
--      owner fills those in later; never invented) plus its
--      "Main Store — Branch 2" stock location, so Branch 2 can
--      receive stock from day one.
--   3. Clears branch_id on owner/supervisor user rows (defense in
--      depth — head-office staff are never branch-bound; the role,
--      not the user row, decides. The live owner row carries a
--      branch_id today; the code no longer trusts it, and this
--      makes the stored data match the rule).
--
-- Scoped to the two retail tenants ONLY (slugs 'cashcarry' and
-- 'retail-demo') so no other staging tenant is touched. Idempotent:
-- every step is guarded (rename only when no "Branch 1" exists,
-- insert only when "Branch 2" / its location do not exist yet), so
-- re-running is a no-op. Does NOT depend on migration 197
-- (purchase-return): it applies cleanly on live at 196 and on
-- staging at 197 alike.

-- 1. Rename "Main Branch" -> "Branch 1".
UPDATE branches b
   SET name = 'Branch 1', updated_at = now()
  FROM tenants t
 WHERE b.tenant_id = t.id
   AND t.slug IN ('cashcarry', 'retail-demo')
   AND b.name = 'Main Branch'
   AND NOT EXISTS (
     SELECT 1 FROM branches b2
      WHERE b2.tenant_id = b.tenant_id AND b2.name = 'Branch 1'
   );

-- 2. Create "Branch 2" (address/phone NULL — owner fills later).
INSERT INTO branches (tenant_id, name, code, address, phone, is_active)
SELECT t.id, 'Branch 2', 'BRANCH2', NULL, NULL, true
  FROM tenants t
 WHERE t.slug IN ('cashcarry', 'retail-demo')
   AND NOT EXISTS (
     SELECT 1 FROM branches b
      WHERE b.tenant_id = t.id AND b.name = 'Branch 2'
   );

-- 2b. Its stock location, "Main Store — Branch 2".
INSERT INTO stock_locations (tenant_id, name, kind, branch_id, is_active)
SELECT b.tenant_id, 'Main Store — Branch 2', 'store', b.id, true
  FROM branches b
  JOIN tenants t ON t.id = b.tenant_id
 WHERE t.slug IN ('cashcarry', 'retail-demo')
   AND b.name = 'Branch 2'
   AND NOT EXISTS (
     SELECT 1 FROM stock_locations l
      WHERE l.tenant_id = b.tenant_id AND l.name = 'Main Store — Branch 2'
   );

-- 3. Head-office staff are never branch-bound: clear branch_id on
-- owner/supervisor user rows of the two tenants.
UPDATE users u
   SET branch_id = NULL
  FROM roles r
 WHERE r.id = u.role_id
   AND lower(r.name) IN ('owner', 'supervisor')
   AND u.tenant_id IN (
     SELECT id FROM tenants WHERE slug IN ('cashcarry', 'retail-demo')
   )
   AND u.branch_id IS NOT NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (199, 'Branch Switcher (owner Dec 8): rename Main Branch to Branch 1, create Branch 2 + its Main Store location, clear branch_id on owner/supervisor rows — branch-wise stock, no mixing.')
ON CONFLICT (version) DO NOTHING;
