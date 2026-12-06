// Load Sales CSV (190, Candela completion T7 — Candela O2):
// the pure core. A migration shop's historical bills arrive as
// one CSV row per sale line:
//
//   bill_ref,date,customer_name,customer_phone,payment_method,
//   product_code,qty,rate_rs
//
// Rows sharing a bill_ref form one bill; the bill's date,
// customer and payment come from its first row (a later row
// that disagrees is an error and drops the whole bill — a
// half-imported bill is worse than a skipped one). Money is
// the CSV's own rate (history is history — the catalog price
// is never substituted). The DB writer
// (lib/retail-sales-import-store.ts) resolves products and
// customers and stores the bills flagged `imported`.

import { parseCsv } from "@/lib/csv";
import type { PaymentMethod } from "@/lib/retail-sale";

/** Payment methods an import may carry — "split" needs legs a
 *  CSV cannot give, so it is refused with a plain message. */
export const IMPORT_PAYMENT_METHODS: readonly PaymentMethod[] = [
  "cash",
  "card",
  "credit",
  "jazzcash",
  "easypaisa",
  "bank_transfer",
  "cash_on_delivery",
];

export const SALES_IMPORT_MAX_BILLS = 500;
export const SALES_IMPORT_MAX_LINES = 5000;

export interface SalesImportLine {
  productCode: string;
  qty: number;
  ratePaisa: number;
  lineTotalPaisa: number;
}

export interface SalesImportBill {
  billRef: string;
  date: string;
  customerName: string | null;
  customerPhone: string | null;
  paymentMethod: PaymentMethod;
  lines: SalesImportLine[];
  totalPaisa: number;
}

export interface SalesImportRowError {
  line: number;
  message: string;
}

export type SalesImportParseResult =
  | { bills: SalesImportBill[]; errors: SalesImportRowError[] }
  | { error: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COLUMNS = [
  "bill_ref",
  "date",
  "customer_name",
  "customer_phone",
  "payment_method",
  "product_code",
  "qty",
  "rate_rs",
] as const;

function isValidDateString(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** qty: > 0, at most 3 decimal places (the sale-line rule). */
function parseQty(raw: string): number | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (Math.round(n * 1000) !== n * 1000) return null;
  return n;
}

/** rate_rs: >= 0, at most 2 decimal places → paisa. */
function parseRatePaisa(raw: string): number | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  const paisa = Math.round(n * 100);
  if (Math.abs(n * 100 - paisa) > 1e-9) return null;
  return paisa;
}

export function parseSalesImportCsv(
  text: string,
  today: string,
): SalesImportParseResult {
  const rows = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ""));
  if (rows.length === 0) return { error: "The CSV is empty" };
  const header = rows[0].map((c) => c.trim().toLowerCase());
  const index = new Map<string, number>();
  for (const col of COLUMNS) {
    const at = header.indexOf(col);
    if (at < 0) return { error: `The CSV is missing the "${col}" column` };
    index.set(col, at);
  }
  const cell = (row: string[], col: (typeof COLUMNS)[number]) =>
    (row[index.get(col) as number] ?? "").trim();

  const errors: SalesImportRowError[] = [];
  const bills = new Map<string, SalesImportBill>();
  const dropped = new Set<string>();

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const line = i + 1;
    const billRef = cell(row, "bill_ref");
    if (!billRef) {
      errors.push({ line, message: "bill_ref is empty" });
      continue;
    }
    const fail = (message: string) => {
      errors.push({ line, message: `Bill ${billRef}: ${message}` });
      dropped.add(billRef);
    };

    const date = cell(row, "date");
    if (!isValidDateString(date)) {
      fail(`date "${date}" is not a valid YYYY-MM-DD date`);
      continue;
    }
    if (date > today) {
      fail(`date ${date} is in the future`);
      continue;
    }
    const customerName = cell(row, "customer_name") || null;
    const customerPhone = cell(row, "customer_phone") || null;
    const methodRaw = cell(row, "payment_method").toLowerCase();
    const paymentMethod = (methodRaw === "" ? "cash" : methodRaw) as PaymentMethod;
    if (!(IMPORT_PAYMENT_METHODS as readonly string[]).includes(paymentMethod)) {
      fail(
        methodRaw === "split"
          ? "payment_method \"split\" cannot be imported — use the method that settled the bill"
          : `payment_method "${methodRaw}" is not one of ${IMPORT_PAYMENT_METHODS.join(", ")}`,
      );
      continue;
    }
    const productCode = cell(row, "product_code");
    if (!productCode) {
      fail("product_code is empty");
      continue;
    }
    const qty = parseQty(cell(row, "qty"));
    if (qty === null) {
      fail(`qty "${cell(row, "qty")}" must be a number above 0 (at most 3 decimal places)`);
      continue;
    }
    const ratePaisa = parseRatePaisa(cell(row, "rate_rs"));
    if (ratePaisa === null) {
      fail(`rate_rs "${cell(row, "rate_rs")}" must be a number of 0 or more (at most 2 decimal places)`);
      continue;
    }

    const existing = bills.get(billRef);
    if (existing) {
      if (existing.date !== date) {
        fail(`date ${date} does not match the bill's first date ${existing.date}`);
        continue;
      }
      if (existing.paymentMethod !== paymentMethod) {
        fail(
          `payment_method "${paymentMethod}" does not match the bill's first method "${existing.paymentMethod}"`,
        );
        continue;
      }
      if (
        (existing.customerName ?? "") !== (customerName ?? "") ||
        (existing.customerPhone ?? "") !== (customerPhone ?? "")
      ) {
        fail("the customer does not match the bill's first row");
        continue;
      }
      existing.lines.push({
        productCode,
        qty,
        ratePaisa,
        lineTotalPaisa: Math.round(qty * ratePaisa),
      });
      existing.totalPaisa += Math.round(qty * ratePaisa);
    } else {
      bills.set(billRef, {
        billRef,
        date,
        customerName,
        customerPhone,
        paymentMethod,
        lines: [
          {
            productCode,
            qty,
            ratePaisa,
            lineTotalPaisa: Math.round(qty * ratePaisa),
          },
        ],
        totalPaisa: Math.round(qty * ratePaisa),
      });
    }
  }

  const kept = [...bills.values()].filter((b) => !dropped.has(b.billRef));
  if (kept.length > SALES_IMPORT_MAX_BILLS) {
    return {
      error: `Too many bills (${kept.length}) — import at most ${SALES_IMPORT_MAX_BILLS} bills at a time`,
    };
  }
  const totalLines = kept.reduce((a, b) => a + b.lines.length, 0);
  if (totalLines > SALES_IMPORT_MAX_LINES) {
    return {
      error: `Too many lines (${totalLines}) — import at most ${SALES_IMPORT_MAX_LINES} lines at a time`,
    };
  }
  return { bills: kept, errors };
}
