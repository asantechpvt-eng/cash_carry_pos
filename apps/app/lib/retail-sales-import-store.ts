// DB writer for Load Sales CSV (190, Candela completion T7 —
// Candela O2). Turns the pure parser's bills
// (lib/retail-sales-import.ts) into completed sales flagged
// `imported`, dated at noon Asia/Karachi on the CSV date so
// date-keyed reports see the history where it belongs.
//
// Rules (migration-shop safety):
//  - Products resolve by barcode / SKU / alternate barcode
//    (case-insensitive, tenant-scoped); an unknown or ambiguous
//    code skips the whole bill with a warning — never a guess.
//  - Customers resolve by phone, then exact name; NEVER
//    created. An unmatched name rides as walk_in_name. A
//    credit bill with no matched customer is skipped (a credit
//    sale needs a customer — the same refusal as the counter).
//  - A matched credit bill books its khata entry
//    (credit_transactions 'credit_sale') at the CSV date, so
//    the outstanding history is right.
//  - Idempotent: client_ref is a deterministic UUID of
//    (tenant, bill_ref) — re-importing the same file skips
//    bills already present instead of doubling history.
//  - Stock deduction is OFF unless the caller asks: when ON,
//    FEFO batches are deducted like a counter sale, but a
//    shortfall only warns (history never drives stock
//    negative and never blocks the import).
//
// Runs inside the caller's withTenant transaction.
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { allocateFefoWithShortfall } from "@/lib/retail-sale";
import { fetchBranchFefoBatches } from "@/lib/branch-stock";
import type { SalesImportBill } from "@/lib/retail-sales-import";

export interface SalesImportOutcome {
  imported: number;
  skippedExisting: number;
  skipped: { billRef: string; reason: string }[];
  warnings: string[];
}

/** Deterministic UUID (v5-style) for (tenant, bill_ref) — the
 *  same file re-imported resolves to the same client_ref. */
export function salesImportClientRef(tenantId: string, billRef: string): string {
  const hash = createHash("sha256")
    .update(`retail-sales-import:${tenantId}:${billRef}`)
    .digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The CSV date at noon Asia/Karachi, as a timestamptz for
 *  parameter $n — imported history lands mid-day so PKT
 *  business-date reports file it on the right day. */
function noonPkt(param: number): string {
  return `($${param}::date + '12:00:00'::time) AT TIME ZONE 'Asia/Karachi'`;
}

interface ResolvedProduct {
  id: string;
  name: string;
  department_id: string | null;
}

async function resolveProduct(
  client: PoolClient,
  code: string,
): Promise<ResolvedProduct | "ambiguous" | null> {
  const res = await client.query(
    `SELECT p.id, p.name, p.department_id
       FROM products p
      WHERE p.is_active
        AND (LOWER(p.barcode) = LOWER($1)
             OR LOWER(p.sku) = LOWER($1)
             OR EXISTS (
                  SELECT 1 FROM product_barcodes pb
                   WHERE pb.product_id = p.id AND LOWER(pb.barcode) = LOWER($1)
                ))`,
    [code],
  );
  if (res.rows.length === 0) return null;
  if (res.rows.length > 1) return "ambiguous";
  return {
    id: res.rows[0].id as string,
    name: res.rows[0].name as string,
    department_id: (res.rows[0].department_id as string | null) ?? null,
  };
}

async function resolveCustomer(
  client: PoolClient,
  phone: string | null,
  name: string | null,
): Promise<string | null> {
  if (phone) {
    const byPhone = await client.query(
      "SELECT id FROM customers WHERE phone = $1 ORDER BY created_at LIMIT 1",
      [phone],
    );
    if (byPhone.rows.length > 0) return byPhone.rows[0].id as string;
  }
  if (name) {
    const byName = await client.query(
      "SELECT id FROM customers WHERE LOWER(name) = LOWER($1) ORDER BY created_at LIMIT 1",
      [name],
    );
    if (byName.rows.length > 0) return byName.rows[0].id as string;
  }
  return null;
}

export async function importSalesBills(
  client: PoolClient,
  tenantId: string,
  userId: string,
  bills: SalesImportBill[],
  opts: { deductStock: boolean },
): Promise<SalesImportOutcome> {
  // Branch (retail_sales.branch_id is NOT NULL): the importing
  // user's own branch, else the first active branch — the same
  // resolution as a counter sale (retail-sale-store).
  const userBranch = await client.query<{ branch_id: string | null }>(
    "SELECT branch_id FROM users WHERE id = $1",
    [userId],
  );
  let branchId = userBranch.rows[0]?.branch_id ?? null;
  if (!branchId) {
    const first = await client.query(
      "SELECT id FROM branches WHERE is_active = true ORDER BY created_at LIMIT 1",
    );
    branchId = (first.rows[0]?.id as string) ?? null;
  }
  if (!branchId) throw new Error("No active branch found");

  const outcome: SalesImportOutcome = {
    imported: 0,
    skippedExisting: 0,
    skipped: [],
    warnings: [],
  };

  for (const bill of bills) {
    const clientRef = salesImportClientRef(tenantId, bill.billRef);
    const existing = await client.query(
      "SELECT id FROM retail_sales WHERE client_ref = $1 LIMIT 1",
      [clientRef],
    );
    if (existing.rows.length > 0) {
      outcome.skippedExisting += 1;
      continue;
    }

    // Resolve every product first — an unknown code skips the
    // whole bill (a half-imported bill is worse than a skip).
    const resolvedLines: { product: ResolvedProduct; qty: number; ratePaisa: number; lineTotalPaisa: number }[] = [];
    let skipReason: string | null = null;
    for (const line of bill.lines) {
      const product = await resolveProduct(client, line.productCode);
      if (product === null) {
        skipReason = `product code "${line.productCode}" was not found`;
        break;
      }
      if (product === "ambiguous") {
        skipReason = `product code "${line.productCode}" matches more than one product`;
        break;
      }
      resolvedLines.push({
        product,
        qty: line.qty,
        ratePaisa: line.ratePaisa,
        lineTotalPaisa: line.lineTotalPaisa,
      });
    }
    if (skipReason) {
      outcome.skipped.push({ billRef: bill.billRef, reason: skipReason });
      continue;
    }

    const customerId = await resolveCustomer(client, bill.customerPhone, bill.customerName);
    const isCredit = bill.paymentMethod === "credit";
    if (isCredit && !customerId) {
      outcome.skipped.push({
        billRef: bill.billRef,
        reason: "a credit bill needs a matching customer (by phone or exact name)",
      });
      continue;
    }

    const saleRes = await client.query(
      `INSERT INTO retail_sales
         (tenant_id, branch_id, counter_no, cashier_user_id, customer_id,
          status, payment_method, payment_status, amount_received_paisa,
          sale_date, rate_type, subtotal_paisa, discount_paisa,
          total_paisa, given_paisa, change_paisa,
          client_ref, walk_in_name, imported, created_at, updated_at)
       VALUES ($1, $2, 1, $3, $4, 'completed', $5, $6, $7, $8, 'retail',
               $9, 0, $9, $10, 0, $11, $12, true, ${noonPkt(8)}, ${noonPkt(8)})
       RETURNING id`,
      [
        tenantId,
        branchId,
        userId,
        customerId,
        bill.paymentMethod,
        isCredit ? "unpaid" : "paid",
        isCredit ? 0 : bill.totalPaisa,
        bill.date,
        bill.totalPaisa,
        isCredit ? 0 : bill.totalPaisa,
        clientRef,
        customerId ? null : bill.customerName,
      ],
    );
    const saleId = saleRes.rows[0].id as string;

    for (const line of resolvedLines) {
      const itemRes = await client.query(
        `INSERT INTO retail_sale_items
           (tenant_id, sale_id, product_id, product_name,
            qty, factor_to_base, base_qty, unit_price_paisa,
            line_total_paisa, department_id, created_at)
         VALUES ($1,$2,$3,$4,$5,1,$5,$6,$7,$8, ${noonPkt(9)})
         RETURNING id`,
        [
          tenantId,
          saleId,
          line.product.id,
          line.product.name,
          line.qty,
          line.ratePaisa,
          line.lineTotalPaisa,
          line.product.department_id,
          bill.date,
        ],
      );
      const itemId = itemRes.rows[0].id as string;

      if (opts.deductStock) {
        const batches = await fetchBranchFefoBatches(client, line.product.id, {
          scoped: false,
          branchId: null,
          locationIds: [],
          includeNullPool: false,
        });
        const { allocations, shortfall } = allocateFefoWithShortfall(batches, line.qty);
        for (const alloc of allocations) {
          await client.query(
            `INSERT INTO retail_sale_batches (tenant_id, sale_item_id, batch_id, qty)
             VALUES ($1,$2,$3,$4)`,
            [tenantId, itemId, alloc.batch_id, alloc.qty],
          );
          await client.query(
            `UPDATE stock_batches
                SET qty_on_hand = qty_on_hand - $2, updated_at = now()
              WHERE id = $1`,
            [alloc.batch_id, alloc.qty],
          );
        }
        if (shortfall > 0) {
          outcome.warnings.push(
            `Bill ${bill.billRef}: stock for "${line.product.name}" was short by ${shortfall} — deducted what was on hand`,
          );
        }
      }
    }

    if (isCredit && customerId) {
      await client.query(
        `INSERT INTO credit_transactions
           (tenant_id, customer_id, kind, amount_paisa, sale_id, note,
            created_by, created_at)
         VALUES ($1, $2, 'credit_sale', $3, $4, $5, $6, ${noonPkt(7)})`,
        [
          tenantId,
          customerId,
          bill.totalPaisa,
          saleId,
          `Imported sale (bill ${bill.billRef})`,
          userId,
          bill.date,
        ],
      );
    }

    outcome.imported += 1;
  }

  return outcome;
}
