// DB access for the retail purchases report (Phase 5). Goods
// received notes in a date range, newest first — shared by the
// report route and the export route so a download can never
// disagree with the screen.
import type { PoolClient } from "pg";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface PurchaseReportGrn {
  /** The GRN id — the page's Receive action posts to /api/retail/grns/[id]/receive. */
  id: string;
  grn_no: string;
  created_at: string;
  supplier_name: string;
  status: string;
  item_count: number;
  total_cost_paisa: number;
  received_at: string | null;
  /** (180) When the stock landed — null until posted. */
  posted_at: string | null;
}

export async function fetchPurchases(
  client: PoolClient,
  args: {
    from: string;
    to: string;
    /** (Dec 8, 2026 — branch-wise stock) When set, only this
     *  branch's GRNs. A NULL branch_id is a legacy row and counts
     *  as the Main Branch (`mainBranchId`). Null = all branches,
     *  exactly as before. */
    branchId?: string | null;
    mainBranchId?: string | null;
    // Custom Report Builder (owner Dec 7, 2026): one supplier only —
    // the same filter the builder screen applies, so the export file
    // matches the filtered screen.
    supplierId?: string | null;
  },
): Promise<{
  grns: PurchaseReportGrn[];
  totals: { count: number; posted_count: number; total_cost_paisa: number };
}> {
  const values: unknown[] = [args.from, args.to, args.branchId ?? null, args.mainBranchId ?? null];
  let supplierWhere = "";
  if (args.supplierId) {
    values.push(args.supplierId);
    supplierWhere = ` AND g.supplier_id = $${values.length}`;
  }
  const res = await client.query(
    `SELECT g.id, g.grn_no, g.created_at::text AS created_at,
            g.supplier_name, g.status, g.total_cost_paisa,
            g.received_at::text AS received_at,
            g.posted_at::text AS posted_at,
            (SELECT count(*)::int FROM retail_grn_items i WHERE i.grn_id = g.id) AS item_count
       FROM retail_grns g
      WHERE (g.created_at AT TIME ZONE 'Asia/Karachi')::date >= $1::date
        AND (g.created_at AT TIME ZONE 'Asia/Karachi')::date <= $2::date
        AND ($3::uuid IS NULL OR g.branch_id = $3 OR (g.branch_id IS NULL AND $3 = $4))${supplierWhere}
      ORDER BY g.created_at DESC
      LIMIT 500`,
    values,
  );
  const grns: PurchaseReportGrn[] = res.rows.map((r) => ({
    id: r.id as string,
    grn_no: r.grn_no as string,
    created_at: r.created_at as string,
    supplier_name: r.supplier_name as string,
    status: r.status as string,
    item_count: num(r.item_count),
    total_cost_paisa: num(r.total_cost_paisa),
    received_at: (r.received_at as string | null) ?? null,
    posted_at: (r.posted_at as string | null) ?? null,
  }));
  return {
    grns,
    totals: {
      count: grns.length,
      // (180) Only POSTED notes have added stock / moved the
      // payable — a merely received note counts for nothing here.
      posted_count: grns.filter((g) => g.status === "posted").length,
      total_cost_paisa: grns.reduce((s, g) => s + g.total_cost_paisa, 0),
    },
  };
}
