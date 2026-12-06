// Shared helpers for the branch-nested floors/tables routes.
import type { PoolClient } from "pg";

/** Confirm the branch exists for this tenant (RLS makes foreign ids invisible). */
export async function branchExists(
  client: PoolClient,
  branchId: string,
): Promise<boolean> {
  const res = await client.query("SELECT id FROM branches WHERE id = $1", [branchId]);
  return (res.rowCount ?? 0) > 0;
}

export const FLOOR_COLS =
  "id, branch_id, name, is_active, sort_order, created_at, updated_at";
export const TABLE_COLS =
  "id, branch_id, floor_id, name, seats, is_active, sort_order, created_at, updated_at";
