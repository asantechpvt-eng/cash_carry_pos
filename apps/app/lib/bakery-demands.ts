// ============================================================================
// Bakery demands — departments-as-sections (169, Nov 2026)
// ============================================================================
// Departments ARE the sections (owner decision 10 Nov 17:24, overrides
// spec §3.4): a karigar is assigned to a department, raises a demand
// for THAT department, and the demand is issued from karkhana raw
// stock — never a purchase, never a receive.
//
// Demand workflow: pending → approved → issued, or pending → rejected
// (a reason is required). Approved and issued are final; a demand is
// issued exactly once. Nobody decides their own demand — the approver
// is a different user than the requester. The approver TRIMS quantities
// before approving (qty_approved); the issuer then issues exactly what
// was approved (or less when karkhana stock runs short, and the
// shortfall becomes a re-demand in one tap when the setting allows).
//
// This file is PURE (no DB): the state machine, the body parsers, the
// demand settings, and the shortfall math. The DB layer lives in
// lib/bakery-demand-store.ts. Every error is a plain sentence — never
// a code — because the owner reads these on his own screen.
// ============================================================================

import { optString } from "@/lib/api";

// ---------------------------------------------------------------------------
// Statuses + urgency
// ---------------------------------------------------------------------------

export const BAKERY_DEMAND_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "issued",
] as const;
export type BakeryDemandStatus = (typeof BAKERY_DEMAND_STATUSES)[number];

export const BAKERY_DEMAND_URGENCIES = [
  "normal",
  "running_low",
  "finished",
] as const;
export type BakeryDemandUrgency = (typeof BAKERY_DEMAND_URGENCIES)[number];

export const BAKERY_DEMAND_URGENCY_LABELS: Record<BakeryDemandUrgency, string> =
  {
    normal: "Normal",
    running_low: "Running low",
    finished: "Finished",
  };

export const BAKERY_DEMAND_STATUS_LABELS: Record<BakeryDemandStatus, string> =
  {
    pending: "Pending",
    approved: "Approved",
    rejected: "Rejected",
    issued: "Issued",
  };

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

/**
 * A demand is issued exactly once, so the only valid forward moves
 * are from pending. approved and issued are final; rejected is final
 * (the karigar raises a fresh demand, or a re-demand of the shortfall).
 */
export function canDecideDemand(status: string): boolean {
  return status === "pending";
}

export function canIssueDemand(status: string): boolean {
  return status === "approved";
}

/**
 * Nobody decides their own demand — the owner may set an
 * auto-approve limit instead (a small demand the system approves by
 * rule, never by a person approving their own request).
 */
export function isOwnDemand(
  requestedBy: string | null,
  actorUserId: string | null,
): boolean {
  return requestedBy !== null && actorUserId !== null && requestedBy === actorUserId;
}

// ---------------------------------------------------------------------------
// Demand settings (tenant_settings columns, migration 169)
// ---------------------------------------------------------------------------

export type BakeryDemandApprovalMode = "required" | "auto_under_limit";

export interface BakeryDemandSettings {
  approvalMode: BakeryDemandApprovalMode;
  autoApproveLimitPaisa: number | null;
  shortfallRedemand: boolean;
  sectionStockVisibleToKarigar: boolean;
}

export const DEFAULT_BAKERY_DEMAND_SETTINGS: BakeryDemandSettings = {
  approvalMode: "required",
  autoApproveLimitPaisa: null,
  shortfallRedemand: true,
  sectionStockVisibleToKarigar: true,
};

export function resolveBakeryDemandSettings(
  row: Record<string, unknown> | null | undefined,
): BakeryDemandSettings {
  const rawMode = row?.bakery_demand_approval_mode;
  const approvalMode: BakeryDemandApprovalMode =
    rawMode === "auto_under_limit" ? "auto_under_limit" : "required";
  const rawLimit = row?.bakery_demand_auto_approve_limit_paisa;
  const autoApproveLimitPaisa =
    typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.trunc(rawLimit)
      : null;
  return {
    approvalMode,
    autoApproveLimitPaisa,
    shortfallRedemand: row?.bakery_demand_shortfall_redemand !== false,
    sectionStockVisibleToKarigar:
      row?.bakery_section_stock_visible_to_karigar !== false,
  };
}

export interface BakeryDemandSettingsPatch {
  approvalMode?: BakeryDemandApprovalMode;
  autoApproveLimitPaisa?: number | null;
  shortfallRedemand?: boolean;
  sectionStockVisibleToKarigar?: boolean;
}

export function parseBakeryDemandSettingsPatch(
  body: Record<string, unknown> | null | undefined,
): { patch: BakeryDemandSettingsPatch; error?: string } {
  const patch: BakeryDemandSettingsPatch = {};
  if (body?.approvalMode !== undefined && body.approvalMode !== null) {
    if (body.approvalMode !== "required" && body.approvalMode !== "auto_under_limit")
      return { patch, error: "Approval mode must be Required or Auto-approve under a limit" };
    patch.approvalMode = body.approvalMode;
  }
  if (body?.autoApproveLimitRupees !== undefined && body.autoApproveLimitRupees !== null) {
    // The owner types rupees; the server stores paisa (the DB
    // column and the resolved settings are paisa).
    const limit = body.autoApproveLimitRupees;
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0)
      return { patch, error: "Auto-approve limit must be a positive amount in rupees" };
    patch.autoApproveLimitPaisa = Math.trunc(limit * 100);
  }
  if (body?.shortfallRedemand !== undefined && body.shortfallRedemand !== null) {
    if (typeof body.shortfallRedemand !== "boolean")
      return { patch, error: "Shortfall re-demand must be on or off" };
    patch.shortfallRedemand = body.shortfallRedemand;
  }
  if (body?.sectionStockVisibleToKarigar !== undefined && body.sectionStockVisibleToKarigar !== null) {
    if (typeof body.sectionStockVisibleToKarigar !== "boolean")
      return { patch, error: "Karigar stock visibility must be on or off" };
    patch.sectionStockVisibleToKarigar = body.sectionStockVisibleToKarigar;
  }
  return { patch };
}

// ---------------------------------------------------------------------------
// Body parsing
// ---------------------------------------------------------------------------

export interface BakeryDemandLineInput {
  rawMaterialProductId: string;
  qtyRequested: number;
  urgency: BakeryDemandUrgency;
  unit?: string;
}

export interface BakeryDemandInput {
  departmentId: string;
  note?: string;
  lines: BakeryDemandLineInput[];
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function parseQty(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

/**
 * Raise a demand: a department (the section) and at least one line.
 * The same raw material twice in one demand is a duplicate — the
 * karigar fixes the quantity instead of adding a second line.
 */
export function parseDemandBody(
  body: Record<string, unknown> | null | undefined,
): { demand: BakeryDemandInput; error?: string } {
  const empty: BakeryDemandInput = { departmentId: "", lines: [] };
  if (!body || typeof body !== "object") return { demand: empty, error: "Demand details are missing" };
  // NOTE: no ?? here — an explicit null must stay null.
  const rawDept =
    body.departmentId !== undefined ? body.departmentId : body.department_id;
  if (!isUuid(rawDept))
    return { demand: empty, error: "Choose the department this demand is for" };
  const note = optString(body.note, 500);
  if (note === undefined)
    return { demand: empty, error: "Note is too long — keep it under 500 characters" };
  const rawLines = body.lines;
  if (!Array.isArray(rawLines) || rawLines.length === 0)
    return { demand: empty, error: "Add at least one raw material to this demand" };
  if (rawLines.length > 50)
    return { demand: empty, error: "A demand can have at most 50 lines" };
  const seen = new Set<string>();
  const lines: BakeryDemandLineInput[] = [];
  for (const raw of rawLines) {
    if (!raw || typeof raw !== "object")
      return { demand: empty, error: "One demand line is incomplete" };
    const line = raw as Record<string, unknown>;
    if (!isUuid(line.rawMaterialProductId))
      return { demand: empty, error: "One demand line has no raw material" };
    if (seen.has(line.rawMaterialProductId as string))
      return { demand: empty, error: "The same raw material is listed twice — fix the quantity instead" };
    seen.add(line.rawMaterialProductId as string);
    const qty = parseQty(line.qtyRequested);
    if (qty === null)
      return { demand: empty, error: "Every demand line needs a quantity greater than zero" };
    const urgency =
      line.urgency === "running_low" || line.urgency === "finished"
        ? line.urgency
        : "normal";
    const unit =
      typeof line.unit === "string" ? line.unit.trim().slice(0, 20) || undefined : undefined;
    lines.push({
      rawMaterialProductId: line.rawMaterialProductId as string,
      qtyRequested: qty,
      urgency,
      unit,
    });
  }
  return { demand: { departmentId: rawDept as string, note: note ?? undefined, lines } };
}

export interface BakeryDemandDecisionInput {
  approvedLines: Array<{ rawMaterialProductId: string; qtyApproved: number }>;
  rejectReason?: string;
}

/**
 * Decide a demand. Approve: every line gets an approved quantity
 * (the approver may TRIM a line, never raise it — a trimmed line is
 * the owner cutting waste, and the shortfall is re-demanded later).
 * Reject: a reason is required, because the karigar must know what
 * to fix instead of guessing.
 */
export function parseDemandDecisionBody(
  body: Record<string, unknown> | null | undefined,
): { decision: BakeryDemandDecisionInput; error?: string } {
  const empty: BakeryDemandDecisionInput = { approvedLines: [] };
  if (!body || typeof body !== "object")
    return { decision: empty, error: "Decision details are missing" };
  if (body.action === "reject") {
    const reason = optString(body.rejectReason, 500);
    if (reason === undefined)
      return { decision: empty, error: "Rejection reason is too long — keep it under 500 characters" };
    if (!reason)
      return { decision: empty, error: "Give a reason for rejecting this demand — the karigar needs to know what to fix" };
    return { decision: { approvedLines: [], rejectReason: reason } };
  }
  if (body.action !== "approve")
    return { decision: empty, error: "Choose Approve or Reject" };
  const rawLines = body.approvedLines;
  if (!Array.isArray(rawLines) || rawLines.length === 0)
    return { decision: empty, error: "Approve at least one line" };
  const seen = new Set<string>();
  const approvedLines: BakeryDemandDecisionInput["approvedLines"] = [];
  for (const raw of rawLines) {
    if (!raw || typeof raw !== "object")
      return { decision: empty, error: "One approved line is incomplete" };
    const line = raw as Record<string, unknown>;
    if (!isUuid(line.rawMaterialProductId))
      return { decision: empty, error: "One approved line has no raw material" };
    if (seen.has(line.rawMaterialProductId as string))
      return { decision: empty, error: "The same raw material is approved twice" };
    seen.add(line.rawMaterialProductId as string);
    const qty = line.qtyApproved;
    if (typeof qty !== "number" || !Number.isFinite(qty) || qty < 0)
      return { decision: empty, error: "Approved quantity must be zero or more" };
    approvedLines.push({ rawMaterialProductId: line.rawMaterialProductId as string, qtyApproved: qty });
  }
  return { decision: { approvedLines } };
}

export interface BakeryDemandTemplateInput {
  departmentId: string;
  name: string;
  lines: Array<{ rawMaterialProductId: string; qty: number; urgency: BakeryDemandUrgency }>;
}

export function parseDemandTemplateBody(
  body: Record<string, unknown> | null | undefined,
): { template: BakeryDemandTemplateInput; error?: string } {
  const empty: BakeryDemandTemplateInput = { departmentId: "", name: "", lines: [] };
  if (!body || typeof body !== "object")
    return { template: empty, error: "Template details are missing" };
  const rawDept =
    body.departmentId !== undefined ? body.departmentId : body.department_id;
  if (!isUuid(rawDept))
    return { template: empty, error: "Choose the department this template is for" };
  const name = optString(body.name, 100);
  if (name === undefined)
    return { template: empty, error: "Template name is too long — keep it under 100 characters" };
  if (!name) return { template: empty, error: "Give the template a name" };
  const rawLines = body.lines;
  if (!Array.isArray(rawLines) || rawLines.length === 0)
    return { template: empty, error: "Add at least one raw material to this template" };
  const seen = new Set<string>();
  const lines: BakeryDemandTemplateInput["lines"] = [];
  for (const raw of rawLines) {
    if (!raw || typeof raw !== "object")
      return { template: empty, error: "One template line is incomplete" };
    const line = raw as Record<string, unknown>;
    if (!isUuid(line.rawMaterialProductId))
      return { template: empty, error: "One template line has no raw material" };
    if (seen.has(line.rawMaterialProductId as string))
      return { template: empty, error: "The same raw material is listed twice in this template" };
    seen.add(line.rawMaterialProductId as string);
    const qty = parseQty(line.qty);
    if (qty === null)
      return { template: empty, error: "Every template line needs a quantity greater than zero" };
    const urgency =
      line.urgency === "running_low" || line.urgency === "finished"
        ? line.urgency
        : "normal";
    lines.push({ rawMaterialProductId: line.rawMaterialProductId as string, qty, urgency });
  }
  return { template: { departmentId: rawDept as string, name, lines } };
}

// ---------------------------------------------------------------------------
// Shortfall math (pure)
// ---------------------------------------------------------------------------

export interface DemandLineQty {
  rawMaterialProductId: string;
  qtyApproved: number | null;
  qtyIssued: number | null;
}

/**
 * A line is short when the karkhana could not issue everything that
 * was approved. The shortfall is what the karigar re-demands in one
 * tap (only when the setting allows it).
 */
export function demandLineShortfall(line: DemandLineQty): number {
  const approved = line.qtyApproved ?? 0;
  const issued = line.qtyIssued ?? 0;
  const short = approved - issued;
  return short > 0 ? short : 0;
}

export function demandHasShortfall(lines: DemandLineQty[]): boolean {
  return lines.some((line) => demandLineShortfall(line) > 0);
}

export function shortfallLines(lines: DemandLineQty[]): DemandLineQty[] {
  return lines.filter((line) => demandLineShortfall(line) > 0);
}
