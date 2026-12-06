// Candela C3 (171) — pure helpers for product assembly (BOM), opening
// stock CSV import and alternate barcodes. No DB access here: the store
// functions in lib/retail-assembly-store.ts own the transactions, and
// these helpers are what the tests pin.
import { parseExpiryDate } from "./retail-stock.ts";

export interface BomLineInput {
  componentProductId: string;
  qty: number;
}

export interface BomProductInfo {
  exists: boolean;
  isActive: boolean;
}

const MAX_BOM_QTY = 1000000;

/**
 * Validate a BOM definition for one finished product. The resolver is
 * injected so the tests can answer without a database.
 * Rules: at least one line; every qty a finite number > 0 and
 * <= 1,000,000; no self-reference; no duplicate component; every
 * component exists and is active.
 */
export function validateBomLines(
  productId: string,
  lines: readonly BomLineInput[],
  resolveProduct: (id: string) => BomProductInfo | null,
): { ok: true } | { ok: false; error: string } {
  if (lines.length === 0) {
    return { ok: false, error: "Add at least one component to the assembly" };
  }
  const seen = new Set<string>();
  for (const line of lines) {
    if (
      typeof line.componentProductId !== "string" ||
      line.componentProductId.trim() === ""
    ) {
      return { ok: false, error: "Every component must be a product" };
    }
    if (line.componentProductId === productId) {
      return { ok: false, error: "A product cannot be a component of itself" };
    }
    if (seen.has(line.componentProductId)) {
      return { ok: false, error: "The same component is listed twice" };
    }
    seen.add(line.componentProductId);
    if (
      typeof line.qty !== "number" ||
      !Number.isFinite(line.qty) ||
      line.qty <= 0 ||
      line.qty > MAX_BOM_QTY ||
      Math.abs(line.qty * 1000 - Math.round(line.qty * 1000)) > 1e-6
    ) {
      return {
        ok: false,
        error: "Every component quantity must be more than 0 and at most 1,000,000",
      };
    }
    const info = resolveProduct(line.componentProductId);
    if (!info || !info.exists) {
      return { ok: false, error: "One of the components no longer exists" };
    }
    if (!info.isActive) {
      return { ok: false, error: "One of the components is inactive" };
    }
  }
  return { ok: true };
}

export interface CostAllocation {
  /** Base-unit quantity taken from the batch (may be fractional). */
  qty: number;
  /** That batch's cost, paisa per base unit. */
  costPaisa: number;
}

/**
 * Roll up the finished product's cost from the batches actually
 * consumed. Each allocation's cost is rounded to whole paisa first
 * (a fractional quantity times a per-unit cost can land between
 * paisa); the unit cost is the total rounded over the finished
 * quantity. All integer math after the per-allocation rounding, so
 * the result is exact and reproducible.
 */
export function rollUpAssemblyCost(
  allocations: readonly CostAllocation[],
  finishedQty: number,
): { totalCostPaisa: number; unitCostPaisa: number } {
  let total = 0;
  for (const a of allocations) {
    total += Math.round(a.qty * a.costPaisa);
  }
  const unitCostPaisa =
    finishedQty > 0 ? Math.round(total / finishedQty) : 0;
  return { totalCostPaisa: total, unitCostPaisa };
}

/** Qty-weighted average cost of one component's consumed batches. */
export function weightedComponentUnitCost(
  allocations: readonly CostAllocation[],
): number {
  let qty = 0;
  let cost = 0;
  for (const a of allocations) {
    qty += a.qty;
    cost += Math.round(a.qty * a.costPaisa);
  }
  return qty > 0 ? Math.round(cost / qty) : 0;
}

// ---------------------------------------------------------------------------
// Alternate barcodes.
// ---------------------------------------------------------------------------

/**
 * An alternate barcode must be printable ASCII (the Code 128-B rule
 * the label sheet already uses) and 1–64 characters after trimming.
 * Uniqueness across products / units / alternates is a DB check in
 * the store, not here.
 */
export function validateBarcodeFormat(
  raw: unknown,
): { ok: true; barcode: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "Barcode must be text" };
  }
  const barcode = raw.trim();
  if (barcode.length === 0) {
    return { ok: false, error: "Barcode cannot be empty" };
  }
  if (barcode.length > 64) {
    return { ok: false, error: "Barcode must be at most 64 characters" };
  }
  for (let i = 0; i < barcode.length; i++) {
    const code = barcode.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      return {
        ok: false,
        error: "Barcode must use printable characters only",
      };
    }
  }
  return { ok: true, barcode };
}

// ---------------------------------------------------------------------------
// Opening-stock CSV import.
// ---------------------------------------------------------------------------

export interface OpeningCsvLine {
  sku: string;
  qty: number;
  /** Cost in paisa (the CSV carries rupees, possibly decimal). */
  costPaisa: number;
  batchNo: string;
  expiryDate: string | null;
}

export interface OpeningCsvResult {
  lines: OpeningCsvLine[];
  /** One human-readable error per rejected row (1-based data rows). */
  errors: string[];
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;
  const pushField = () => {
    row.push(field);
    field = "";
    fieldStarted = false;
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      if (!fieldStarted && field === "") {
        inQuotes = true;
        fieldStarted = true;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === ",") {
      pushField();
      continue;
    }
    if (ch === "\r") continue;
    if (ch === "\n") {
      pushRow();
      continue;
    }
    field += ch;
    fieldStarted = true;
  }
  if (field !== "" || fieldStarted || row.length > 0) pushRow();
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const OPENING_CSV_COLUMNS = ["sku", "qty", "cost_rs", "batch_no", "expiry_date"];

/**
 * Parse an opening-stock CSV. Header row required; columns are
 * sku, qty, cost_rs, batch_no, expiry_date (batch_no and expiry_date
 * may be blank). Nothing is written here — the caller previews the
 * lines + errors and only posts the accepted lines after the user
 * confirms. A row with any error is dropped and reported; good rows
 * still import.
 */
export function parseOpeningCsv(text: string): OpeningCsvResult {
  const lines: OpeningCsvLine[] = [];
  const errors: string[] = [];
  const rows = parseCsvRows(text);
  if (rows.length === 0) {
    return { lines, errors: ["The file is empty"] };
  }
  const header = rows[0].map((c) => c.trim().toLowerCase());
  const missing = OPENING_CSV_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length > 0) {
    return {
      lines,
      errors: [
        `Missing columns: ${missing.join(", ")} — expected: ${OPENING_CSV_COLUMNS.join(", ")}`,
      ],
    };
  }
  const idx = (name: string) => header.indexOf(name);
  for (let r = 1; r < rows.length; r++) {
    const rowNo = r + 1;
    const cells = rows[r];
    const get = (name: string) => (cells[idx(name)] ?? "").trim();
    const sku = get("sku");
    if (!sku) {
      errors.push(`Row ${rowNo}: SKU is empty`);
      continue;
    }
    const qty = Number(get("qty"));
    if (get("qty") === "" || !Number.isFinite(qty) || qty <= 0 || qty > MAX_BOM_QTY) {
      errors.push(`Row ${rowNo} (${sku}): quantity must be more than 0`);
      continue;
    }
    const costRs = get("cost_rs") === "" ? 0 : Number(get("cost_rs"));
    if (!Number.isFinite(costRs) || costRs < 0) {
      errors.push(`Row ${rowNo} (${sku}): cost must be 0 or more`);
      continue;
    }
    const expiryRaw = get("expiry_date");
    let expiryDate: string | null = null;
    if (expiryRaw !== "") {
      const parsed = parseExpiryDate(expiryRaw);
      if (parsed === null || parsed === undefined) {
        errors.push(
          `Row ${rowNo} (${sku}): expiry date must be YYYY-MM-DD`,
        );
        continue;
      }
      expiryDate = parsed;
    }
    lines.push({
      sku,
      qty: Math.round(qty * 1000) / 1000,
      costPaisa: Math.round(costRs * 100),
      batchNo: get("batch_no") === "" ? "OPENING" : get("batch_no"),
      expiryDate,
    });
  }
  return { lines, errors };
}
