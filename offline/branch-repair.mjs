// Branch mapping repair (owner Dec 16, 2026, URGENT: "data load
// baad Branch not found screen khali").
//
// Root cause: the offline seed creates its own Branch 1 (local id).
// The first live import archives that seed branch (renamed +
// inactive) and brings the live Branch 1 / Branch 2 with their
// live ids. Anything still pointing at the seed branch id — local
// users, stock locations, local sales/sessions, and the device's
// stored branch selection — then resolves to an inactive/missing
// branch: "Branch not found", empty screens.
//
// Repair (idempotent, runs on every import and on every app start
// via the seed upgrade path, so existing installs heal on update
// even before the next sync):
//   * the default branch is Branch 1 (name "Branch 1" / code
//     "MAIN", active; oldest active branch otherwise) and it is
//     always active;
//   * every row in the branch-carrying shop tables whose
//     branch_id points at an inactive or missing branch is mapped
//     onto Branch 1. Live-imported rows already carry live branch
//     ids and never move. Nothing is deleted.

// Shop tables whose branch_id must always name a live branch.
// Deliberately absent: retail_branch_prices (unique per product+
// branch; imported live rows are already correct), branch
// transfers (from/to are history), audit_log (history).
export const BRANCH_REPAIR_TABLES = [
  "users",
  "stock_locations",
  "departments",
  "printer_settings",
  "retail_sales",
  "till_sessions",
  "retail_cash_counts",
  "retail_cash_movements",
  "retail_held_receipts",
  "expenses",
  "credit_transactions",
  "supplier_transactions",
  "retail_grns",
  "retail_purchase_returns",
  "attendance_records",
];

/** Pick the default branch: active "Branch 1"/MAIN first, then the
 *  oldest active branch. Pure — unit-tested. */
export function pickDefaultBranch(branches) {
  const active = (branches ?? []).filter((b) => b && b.is_active !== false);
  if (!active.length) return null;
  return (
    active.find((b) => b.name === "Branch 1") ??
    active.find((b) => b.code === "MAIN") ??
    active[0]
  );
}

export async function repairBranchMapping(client, tenantId) {
  const branches = await client.query(
    `SELECT id, name, code, is_active FROM branches
      WHERE tenant_id = $1 ORDER BY created_at, name`,
    [tenantId],
  );
  if (!branches.rowCount) return { branchId: null, remapped: 0 };
  // Branch 1 must always be usable: if the imported/seed Branch 1
  // somehow landed inactive and no other active branch exists as
  // the default, reactivate it rather than locking the shop out.
  let def = pickDefaultBranch(branches.rows);
  if (!def) {
    const branch1 =
      branches.rows.find((b) => b.name === "Branch 1") ??
      branches.rows.find((b) => b.code === "MAIN") ??
      branches.rows[0];
    await client.query(
      "UPDATE branches SET is_active = true WHERE id = $1 AND tenant_id = $2",
      [branch1.id, tenantId],
    );
    def = { ...branch1, is_active: true };
  }
  let remapped = 0;
  for (const table of [...new Set(BRANCH_REPAIR_TABLES)]) {
    const res = await client
      .query(
        `UPDATE ${table} SET branch_id = $1
          WHERE tenant_id = $2
            AND branch_id IS NOT NULL
            AND branch_id NOT IN (
              SELECT id FROM branches
               WHERE tenant_id = $2 AND is_active = true
            )`,
        [def.id, tenantId],
      )
      .catch(() => ({ rowCount: 0 }));
    remapped += res.rowCount ?? 0;
  }
  // Users with no branch at all (owner row on live carries none):
  // staff default to Branch 1 so their screens are never empty.
  // The owner stays unbound by role, branch row or not.
  const filled = await client
    .query(
      `UPDATE users SET branch_id = $1
        WHERE tenant_id = $2 AND branch_id IS NULL AND is_active = true`,
      [def.id, tenantId],
    )
    .catch(() => ({ rowCount: 0 }));
  remapped += filled.rowCount ?? 0;
  return { branchId: def.id, remapped };
}
