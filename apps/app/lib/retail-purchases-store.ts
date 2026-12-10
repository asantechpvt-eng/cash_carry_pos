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

export interface PurchaseReportReturn {
  id: string;
  return_no: string;
  sent_at: string;
  supplier_name: string;
  total_claim_paisa: number;
  grn_no: string | null;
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
  purchase_returns: PurchaseReportReturn[];
  totals: {
    count: number;
    posted_count: number;
    total_cost_paisa: number;
    posted_cost_paisa: number;
    returns_count: number;
    returns_claim_paisa: number;
    net_posted_cost_paisa: number;
  };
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
  // (228, owner Dec 10 full-sweep) Purchases report NET: sent
  // purchase returns in the same range/branch/supplier scope
  // come off the posted purchases figure — gross Rs 2,850 with
  // Rs 1,140 returned must read net Rs 1,710, not gross.
  const retValues: unknown[] = [args.from, args.to, args.branchId ?? null, args.mainBranchId ?? null];
  let retSupplierWhere = "";
  if (args.supplierId) {
    retValues.push(args.supplierId);
    retSupplierWhere = ` AND r.supplier_id = $${retValues.length}`;
  }
  const retRes = await client.query(
    `SELECT r.id, r.return_no, r.sent_at::text AS sent_at,
            r.supplier_name, r.total_claim_paisa, g.grn_no
       FROM retail_purchase_returns r
       LEFT JOIN retail_grns g ON g.id = r.grn_id
      WHERE r.status = 'sent' AND r.sent_at IS NOT NULL
        AND (r.sent_at AT TIME ZONE 'Asia/Karachi')::date >= $1::date
        AND (r.sent_at AT TIME ZONE 'Asia/Karachi')::date <= $2::date
        AND ($3::uuid IS NULL OR r.branch_id = $3 OR (r.branch_id IS NULL AND $3 = $4))${retSupplierWhere}
      ORDER BY r.sent_at DESC
      LIMIT 500`,
    retValues,
  );
  const purchaseReturns: PurchaseReportReturn[] = retRes.rows.map((r) => ({
    id: r.id as string,
    return_no: r.return_no as string,
    sent_at: r.sent_at as string,
    supplier_name: r.supplier_name as string,
    total_claim_paisa: num(r.total_claim_paisa),
    grn_no: (r.grn_no as string | null) ?? null,
  }));
  const postedCost = grns
    .filter((g) => g.status === "posted")
    .reduce((sum, g) => sum + g.total_cost_paisa, 0);
  const returnsClaim = purchaseReturns.reduce(
    (sum, r) => sum + r.total_claim_paisa,
    0,
  );
  return {
    grns,
    purchase_returns: purchaseReturns,
    totals: {
      count: grns.length,
      // (180) Only POSTED notes have added stock / moved the
      // payable — a merely received note counts for nothing here.
      posted_count: grns.filter((g) => g.status === "posted").length,
      total_cost_paisa: grns.reduce((s, g) => s + g.total_cost_paisa, 0),
      posted_cost_paisa: postedCost,
      returns_count: purchaseReturns.length,
      returns_claim_paisa: returnsClaim,
      net_posted_cost_paisa: postedCost - returnsClaim,
    },
  };
}
