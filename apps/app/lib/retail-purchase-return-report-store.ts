// DB access for the Purchase Return Report (owner Dec 13, 2026:
// "iski report kaha h ? or iski report ka shorcut link ku ni h
// idr" — the Purchase Return screen had no report and no shortcut
// to one; sent returns only netted inside the Purchases report).
// One query shape shared by the report route and the export route
// so screen, CSV, PDF and Excel can never disagree.
//
// Date basis: the day the return was CREATED (shift date), so a
// draft and the sent return it becomes sit in the same period;
// the sent date rides as its own column. Claim totals are kept
// apart by status — only SENT claim has moved stock/payable,
// draft claim is still pending, cancelled claim counts for
// nothing and is shown only so it is never silently missing.
import type { PoolClient } from "pg";
import { shiftDateSql } from "@/lib/retail-shift-time";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface PurchaseReturnReportRow {
  id: string;
  return_no: string;
  /** Shift date the return was created (YYYY-MM-DD). */
  created_date: string;
  sent_date: string | null;
  supplier_name: string;
  status: string;
  reason: string | null;
  grn_no: string | null;
  line_count: number;
  total_qty: number;
  total_claim_paisa: number;
}

export interface PurchaseReturnReportTotals {
  count: number;
  sent_count: number;
  sent_claim_paisa: number;
  draft_count: number;
  draft_claim_paisa: number;
  cancelled_count: number;
  cancelled_claim_paisa: number;
}

export interface PurchaseReturnReportArgs {
  /** Inclusive shift-date bounds; null = no bound (all time). */
  from: string | null;
  to: string | null;
  supplierId?: string | null;
  /** draft | sent | cancelled | all */
  status?: string;
  q?: string;
  /** Branch scope: null = all branches; a NULL branch_id row is a
   *  legacy row and counts as the Main Branch (`mainBranchId`). */
  branchId?: string | null;
  mainBranchId?: string | null;
  /** 1-based page; omit (or pageSize null) for the full filtered
   *  set — the export path. */
  page?: number;
  pageSize?: number | null;
}

export async function fetchPurchaseReturnReport(
  client: PoolClient,
  args: PurchaseReturnReportArgs,
): Promise<{
  rows: PurchaseReturnReportRow[];
  totals: PurchaseReturnReportTotals;
  total_rows: number;
  page: number;
  page_size: number | null;
  total_pages: number;
}> {
  const values: unknown[] = [];
  const where: string[] = [];
  const push = (v: unknown) => {
    values.push(v);
    return `$${values.length}`;
  };
  if (args.from) where.push(`${shiftDateSql("r.created_at")} >= ${push(args.from)}::date`);
  if (args.to) where.push(`${shiftDateSql("r.created_at")} <= ${push(args.to)}::date`);
  if (args.supplierId) where.push(`r.supplier_id = ${push(args.supplierId)}`);
  const status = args.status ?? "all";
  if (status !== "all") where.push(`r.status = ${push(status)}`);
  const q = (args.q ?? "").trim();
  if (q !== "") {
    const p = push(`%${q}%`);
    where.push(
      `(r.return_no ILIKE ${p} OR r.supplier_name ILIKE ${p} OR COALESCE(r.reason, '') ILIKE ${p} OR COALESCE(g.grn_no, '') ILIKE ${p})`,
    );
  }
  const branchId = args.branchId ?? null;
  if (branchId !== null) {
    const bp = push(branchId);
    const mp = push(args.mainBranchId ?? null);
    where.push(`(r.branch_id = ${bp} OR (r.branch_id IS NULL AND ${bp} = ${mp}))`);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const fromSql = `FROM retail_purchase_returns r
       LEFT JOIN retail_grns g ON g.id = r.grn_id
      ${whereSql}`;

  const totalsRes = await client.query(
    `SELECT count(*)::int AS count,
            count(*) FILTER (WHERE r.status = 'sent')::int AS sent_count,
            COALESCE(sum(r.total_claim_paisa) FILTER (WHERE r.status = 'sent'), 0) AS sent_claim_paisa,
            count(*) FILTER (WHERE r.status = 'draft')::int AS draft_count,
            COALESCE(sum(r.total_claim_paisa) FILTER (WHERE r.status = 'draft'), 0) AS draft_claim_paisa,
            count(*) FILTER (WHERE r.status = 'cancelled')::int AS cancelled_count,
            COALESCE(sum(r.total_claim_paisa) FILTER (WHERE r.status = 'cancelled'), 0) AS cancelled_claim_paisa
       ${fromSql}`,
    values,
  );
  const t = totalsRes.rows[0] as Record<string, unknown>;
  const totals: PurchaseReturnReportTotals = {
    count: num(t.count),
    sent_count: num(t.sent_count),
    sent_claim_paisa: num(t.sent_claim_paisa),
    draft_count: num(t.draft_count),
    draft_claim_paisa: num(t.draft_claim_paisa),
    cancelled_count: num(t.cancelled_count),
    cancelled_claim_paisa: num(t.cancelled_claim_paisa),
  };

  const pageSize = args.pageSize === undefined ? 100 : args.pageSize;
  const page = Math.max(1, args.page ?? 1);
  const limitSql =
    pageSize === null ? "" : `LIMIT ${push(pageSize)} OFFSET ${push((page - 1) * pageSize)}`;
  const res = await client.query(
    `SELECT r.id, r.return_no,
            ${shiftDateSql("r.created_at")}::text AS created_date,
            CASE WHEN r.sent_at IS NULL THEN NULL
                 ELSE ${shiftDateSql("r.sent_at")}::text END AS sent_date,
            r.supplier_name, r.status, r.reason, g.grn_no,
            (SELECT count(*)::int FROM retail_purchase_return_lines l WHERE l.return_id = r.id) AS line_count,
            (SELECT COALESCE(sum(l.qty), 0) FROM retail_purchase_return_lines l WHERE l.return_id = r.id) AS total_qty,
            r.total_claim_paisa
       ${fromSql}
      ORDER BY r.created_at DESC, r.return_no DESC
      ${limitSql}`,
    values,
  );
  const rows: PurchaseReturnReportRow[] = res.rows.map((r) => ({
    id: r.id as string,
    return_no: r.return_no as string,
    created_date: r.created_date as string,
    sent_date: (r.sent_date as string | null) ?? null,
    supplier_name: r.supplier_name as string,
    status: r.status as string,
    reason: (r.reason as string | null) ?? null,
    grn_no: (r.grn_no as string | null) ?? null,
    line_count: num(r.line_count),
    total_qty: num(r.total_qty),
    total_claim_paisa: num(r.total_claim_paisa),
  }));
  return {
    rows,
    totals,
    total_rows: totals.count,
    page,
    page_size: pageSize,
    total_pages: pageSize === null ? 1 : Math.max(1, Math.ceil(totals.count / pageSize)),
  };
}
