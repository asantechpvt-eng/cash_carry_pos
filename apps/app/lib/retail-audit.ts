// Retail Audit Stock (owner Dec 8, 2026) — pure logic. No DB, no
// server imports; the DB side is lib/retail-audit-store.ts.
//
// Audit = a physical count as a first-class flow on the existing
// stock-count tables (057): one session (an 'audit' count) with one
// PRODUCT-level line per product (batch_id NULL, expected = pooled
// on-hand at audit start). Variance = counted - expected:
//   negative variance (physical < system) is a LOSS — shown RED
//   (stock is missing: theft / damage / miscount).
//   positive variance (physical > system) is a GAIN — shown GREEN.
//   zero variance is neutral.
// Variance amount = |variance| x product cost (paisa).
//
// Optional fields stay optional (owner Dec 8, 2026): the audit
// date defaults to today (past allowed, future refused — the
// Record Payment Date pattern); counted_by defaults to the current
// user; remarks may be empty. An empty optional field never blocks
// a save or an adjust — the parsers below only reject what the
// feature truly needs (an item + a physical count).

import { computeVariance, isValidCountedQty } from "./retail-stock-counts.ts";

export type VarianceTone = "loss" | "gain" | "none";

export function varianceTone(varianceQty: number | null): VarianceTone {
  if (varianceQty !== null && varianceQty < 0) return "loss";
  if (varianceQty !== null && varianceQty > 0) return "gain";
  return "none";
}

/** |variance| x cost, in paisa — the money at stake on this line. */
export function auditVarianceValuePaisa(varianceQty: number, costPaisa: number): number {
  return Math.round(Math.abs(varianceQty) * costPaisa);
}

export function auditVarianceAmountPaisa(
  expectedQty: number,
  countedQty: number,
  costPaisa: number,
): number {
  return auditVarianceValuePaisa(computeVariance(expectedQty, countedQty), costPaisa);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function isRealDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export interface CreateAuditInput {
  branch_id: string | null;
  category: string | null;
  product_ids: string[] | null;
  audit_date: string;
  counted_by: string | null;
  remarks: string | null;
}

/**
 * Parse a create-audit body. auditDate defaults to today (PKT);
 * past dates are allowed, a future date is refused. countedBy and
 * remarks are optional — empty is fine and never blocks the audit.
 * The scope is category, an explicit product list, or (neither)
 * the whole active catalog.
 */
export function parseCreateAuditBody(
  body: Record<string, unknown>,
  today: string,
): CreateAuditInput | { error: string } {
  let branch_id: string | null = null;
  const rawBranch = body.branchId ?? body.branch_id;
  if (rawBranch !== undefined && rawBranch !== null && rawBranch !== "") {
    if (!isUuid(rawBranch)) return { error: "branchId must be a valid id" };
    branch_id = rawBranch;
  }
  let category: string | null = null;
  const rawCategory = body.category;
  if (rawCategory !== undefined && rawCategory !== null && rawCategory !== "") {
    if (typeof rawCategory !== "string" || rawCategory.trim().length > 120) {
      return { error: "category must be a string of at most 120 characters" };
    }
    category = rawCategory.trim();
  }
  let product_ids: string[] | null = null;
  const rawProducts = body.productIds ?? body.product_ids;
  if (rawProducts !== undefined && rawProducts !== null) {
    if (!Array.isArray(rawProducts) || rawProducts.length === 0 || rawProducts.length > 1000) {
      return { error: "productIds must be a non-empty array (max 1000)" };
    }
    for (const p of rawProducts) {
      if (!isUuid(p)) return { error: "productIds must all be valid ids" };
    }
    product_ids = [...new Set(rawProducts as string[])];
  }
  let audit_date = today;
  const rawDate = body.auditDate ?? body.audit_date;
  if (rawDate !== undefined && rawDate !== null && rawDate !== "") {
    if (typeof rawDate !== "string" || !DATE_RE.test(rawDate) || !isRealDate(rawDate)) {
      return { error: "auditDate must be a YYYY-MM-DD date" };
    }
    if (rawDate > today) {
      return { error: "auditDate must be today or earlier — a future audit date is not allowed" };
    }
    audit_date = rawDate;
  }
  let counted_by: string | null = null;
  const rawCountedBy = body.countedBy ?? body.counted_by;
  if (rawCountedBy !== undefined && rawCountedBy !== null && rawCountedBy !== "") {
    if (typeof rawCountedBy !== "string" || rawCountedBy.trim().length > 100) {
      return { error: "countedBy must be a string of at most 100 characters" };
    }
    // Whitespace-only counts as empty (optional field).
    counted_by = rawCountedBy.trim() || null;
  }
  let remarks: string | null = null;
  const rawRemarks = body.remarks;
  if (rawRemarks !== undefined && rawRemarks !== null && rawRemarks !== "") {
    if (typeof rawRemarks !== "string" || rawRemarks.trim().length > 500) {
      return { error: "remarks must be a string of at most 500 characters" };
    }
    // Whitespace-only counts as empty (optional field).
    remarks = rawRemarks.trim() || null;
  }
  return { branch_id, category, product_ids, audit_date, counted_by, remarks };
}

export interface AuditEntryInput {
  lines: { line_id: string; counted_qty: number }[];
}

/** Physical counts for audit lines: counted qty is required per
 *  line; nothing else on the line is needed to save it. */
export function parseAuditEntriesBody(body: Record<string, unknown>): AuditEntryInput | { error: string } {
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 1000) {
    return { error: "lines must be a non-empty array (max 1000)" };
  }
  const lines: AuditEntryInput["lines"] = [];
  for (let i = 0; i < body.lines.length; i++) {
    const raw = body.lines[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: `Line ${i + 1}: each line must be an object` };
    }
    const lineId = raw.lineId ?? raw.line_id;
    if (!isUuid(lineId)) return { error: `Line ${i + 1}: lineId is required` };
    const counted = raw.countedQty ?? raw.counted_qty;
    if (!isValidCountedQty(counted)) {
      return { error: `Line ${i + 1}: countedQty must be 0 or above (up to 3 decimals)` };
    }
    lines.push({ line_id: lineId, counted_qty: counted });
  }
  return { lines };
}

export type ApplyAuditInput = { line_id: string } | { all: true };

/** Apply one line, or every counted line that is still pending. */
export function parseApplyAuditBody(body: Record<string, unknown>): ApplyAuditInput | { error: string } {
  const lineId = body.lineId ?? body.line_id;
  if (body.all === true) {
    if (lineId !== undefined && lineId !== null) {
      return { error: "Pass lineId or all: true, not both" };
    }
    return { all: true };
  }
  if (!isUuid(lineId)) return { error: "lineId is required (or all: true)" };
  return { line_id: lineId };
}
