// Section inventory + stock demands — the PURE half (no DB, no DOM).
// The server half lives in lib/section-inventory-server.ts; the unit
// tests pin everything in this file.
//
// The model (owner-approved design, Oct 20, 2026 — 069):
//   * A desi tenant's kitchen runs in SECTIONS. Each ingredient has
//     ONE home section (a tag — stock stays the single ledger pool),
//     each staff member can be assigned ONE section, and a section's
//     staff raise a DEMAND when something is running low or finished.
//   * Demand lifecycle: pending → approved → received, or
//     pending → rejected (reason required). No other transition
//     exists — an approved demand is received exactly once, a
//     rejected or received demand is final.
//   * Nobody decides (approve / reject / receive) their OWN demand.
//   * Receiving writes stock through the existing purchase movement
//     path (lib/inventory.ts recordManualMovement) — this module
//     only decides WHAT may happen, never writes.

/** The eight sections every desi tenant starts with (the KKR list,
 *  owner-approved Oct 20, 2026). Seeded lazily on first read; the
 *  owner can add / rename / deactivate afterwards. "Store" is NOT a
 *  section — it is the single stock pool the ledger already is. */
export const DEFAULT_SECTION_NAMES = [
  "Pakistani",
  "Chinese",
  "Shinwari",
  "Tandoor",
  "BBQ",
  "Bar",
  "Staff Food",
  "Front",
] as const;

/* ------------------------------ demands ------------------------------ */

export const DEMAND_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "received",
] as const;
export type DemandStatus = (typeof DEMAND_STATUSES)[number];

export const DEMAND_STATUS_LABELS: Record<DemandStatus, string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  received: "Received",
};

export const DEMAND_URGENCIES = ["normal", "running_low", "finished"] as const;
export type DemandUrgency = (typeof DEMAND_URGENCIES)[number];

export const DEMAND_URGENCY_LABELS: Record<DemandUrgency, string> = {
  normal: "Normal",
  running_low: "Running low",
  finished: "Finished",
};

export function isDemandUrgency(v: unknown): v is DemandUrgency {
  return (
    typeof v === "string" &&
    (DEMAND_URGENCIES as readonly string[]).includes(v)
  );
}

/** Urgency rank for merging duplicate lines: the most urgent wins. */
const URGENCY_RANK: Record<DemandUrgency, number> = {
  normal: 0,
  running_low: 1,
  finished: 2,
};

export type DemandAction = "approve" | "reject" | "receive";

/** The lifecycle, in one place: which action may run from which
 *  status, and the status it lands in. Everything not listed here
 *  is an illegal transition and the API refuses it (409). */
const TRANSITIONS: Record<DemandAction, { from: DemandStatus; to: DemandStatus }> = {
  approve: { from: "pending", to: "approved" },
  reject: { from: "pending", to: "rejected" },
  receive: { from: "approved", to: "received" },
};

export function canTransitionDemand(
  status: DemandStatus,
  action: DemandAction,
): boolean {
  return TRANSITIONS[action].from === status;
}

export function demandStatusAfter(
  status: DemandStatus,
  action: DemandAction,
): DemandStatus | null {
  return canTransitionDemand(status, action) ? TRANSITIONS[action].to : null;
}

/** A demand is decided by someone OTHER than its requester — a
 *  person never approves, rejects or receives their own demand. */
export function canDecideDemand(
  actorUserId: string,
  requestedBy: string | null,
): boolean {
  return requestedBy === null || requestedBy !== actorUserId;
}

/* --------------------- demand role permissions ---------------------- */

/** The demand book's role lists (069; purchaser added 071;
 *  accountant added 078 — Adjust & Approve). DECIDE (plain
 *  approve/reject) is owner + supervisor + accountant; ADJUST
 *  (approve with changed quantities) is owner + accountant ONLY —
 *  the owner named those two roles for trimming a demand, and the
 *  accountant is thereby an approver, so he reads demands too.
 *  The section REPORT stays owner + supervisor — the accountant
 *  does NOT join DEMAND_MANAGER_ROLES (managers also create
 *  demands for any section and read the section stock book; none
 *  of that widens). READ (the demand list + the vendor purchase
 *  list) and RECEIVE add the purchaser: the demand reaches him the
 *  moment it is raised, the purchase list is his work queue, and
 *  receiving what he bought is his job. The accountant does NOT
 *  receive. The API routes gate on these very lists. */
export const DEMAND_MANAGER_ROLES = ["owner", "supervisor"] as const;
export const DEMAND_DECIDE_ROLES: readonly string[] = [
  ...DEMAND_MANAGER_ROLES,
  "accountant",
];
export const DEMAND_ADJUST_ROLES: readonly string[] = ["owner", "accountant"];
export const DEMAND_READ_ROLES: readonly string[] = [
  ...DEMAND_MANAGER_ROLES,
  "purchaser",
  "accountant",
];
export const DEMAND_RECEIVE_ROLES: readonly string[] = [
  ...DEMAND_MANAGER_ROLES,
  "purchaser",
];

export type DemandPermissionAction =
  | "read"
  | "decide"
  | "adjust"
  | "receive"
  | "report";

/** The one pure permission rule behind every demand surface:
 *  - read:   owner / supervisor / purchaser / accountant;
 *  - decide: owner / supervisor / accountant, never the requester;
 *  - adjust: owner / accountant only, never the requester;
 *  - receive: owner / supervisor / purchaser, never the requester
 *    (the own-demand guard extends to the purchaser unchanged);
 *  - report: owner / supervisor only.
 *  Role names arrive lower-cased from the DB role row; anything
 *  unknown is refused (fail closed). */
export function canPerformDemandAction(args: {
  role: string | null | undefined;
  action: DemandPermissionAction;
  actorUserId: string;
  requestedBy?: string | null;
}): boolean {
  const role = (args.role ?? "").toLowerCase();
  switch (args.action) {
    case "read":
      return (DEMAND_READ_ROLES as readonly string[]).includes(role);
    case "report":
      return (DEMAND_MANAGER_ROLES as readonly string[]).includes(role);
    case "decide":
      return (
        (DEMAND_DECIDE_ROLES as readonly string[]).includes(role) &&
        canDecideDemand(args.actorUserId, args.requestedBy ?? null)
      );
    case "adjust":
      return (
        (DEMAND_ADJUST_ROLES as readonly string[]).includes(role) &&
        canDecideDemand(args.actorUserId, args.requestedBy ?? null)
      );
    case "receive":
      return (
        (DEMAND_RECEIVE_ROLES as readonly string[]).includes(role) &&
        canDecideDemand(args.actorUserId, args.requestedBy ?? null)
      );
  }
}

/* ---------------------- stock value visibility ---------------------- */

/** Who may see stock VALUE — the rupee worth of stock on hand
 *  (owner decision, Oct 22, 2026): Owner + Accountant + Supervisor +
 *  Purchaser. Section staff see stock QUANTITIES only, never values;
 *  cashier / waiter / kitchen / rider see no stock values at all.
 *  This is deliberately NOT the finance list (ACCOUNTING_BOOKS_ROLES
 *  keeps profit and margins at owner + accountant): a stock value is
 *  what is sitting on the shelf, and the supervisor (counts,
 *  variance) and the purchaser (rates, buying) cannot do their jobs
 *  without it. Fail closed: an unknown role is out. Most inventory
 *  surfaces enforce this by their route gates (owner/supervisor, the
 *  demand lists, warehouseGate); this predicate guards the surfaces
 *  that are NOT role-gated — the section-scoped my-section read and
 *  the demand-create response — where the shared demand read model
 *  would otherwise carry line costs to a section member. */
export const STOCK_VALUE_ROLES = [
  "owner",
  "accountant",
  "supervisor",
  "purchaser",
] as const;

export function canSeeStockValue(role: string | null | undefined): boolean {
  if (!role) return false;
  return (STOCK_VALUE_ROLES as readonly string[]).includes(role.toLowerCase());
}

/** A demand line as a role OUTSIDE STOCK_VALUE_ROLES may receive it:
 *  every field of the full line view EXCEPT the money — a received
 *  line's billed unit cost and the ingredient's standing rate
 *  (integer-paisa and milli-paisa shadows) never leave the server
 *  for such a role. The pick is an ALLOWLIST, not a delete-list: a
 *  field added to the full line view later does not silently start
 *  leaking to section members. */
export interface DemandLineMemberShape {
  id: string;
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  base_unit: string;
  qty_requested: number;
  /** Adjust & Approve (078): quantities, not money — the requester
   *  must see the FINAL approved qty and which lines the approver
   *  removed, or My Section's change line breaks. They ride the
   *  member allowlist; the three money fields below never do. */
  qty_approved: number | null;
  qty_final: number;
  removed: boolean;
  urgency: string;
  qty_received: number | null;
  /** Re-demand shortfall (081): what is still missing on a
   *  RECEIVED demand — final qty minus what arrived, never
   *  negative, 0 before receipt and on removed lines. A quantity,
   *  not money — it rides the member allowlist like every other
   *  quantity here. */
  qty_shortfall: number;
  purchase_unit_label: string | null;
  purchase_unit_qty: number | null;
  supplier_id: string | null;
  supplier_name: string | null;
}

export function memberDemandLine(
  line: DemandLineMemberShape,
): DemandLineMemberShape {
  return {
    id: line.id,
    ingredient_id: line.ingredient_id,
    ingredient_name: line.ingredient_name,
    unit: line.unit,
    base_unit: line.base_unit,
    qty_requested: line.qty_requested,
    qty_approved: line.qty_approved ?? null,
    qty_final: line.qty_final ?? line.qty_requested,
    removed: line.removed ?? false,
    urgency: line.urgency,
    qty_received: line.qty_received,
    qty_shortfall: line.qty_shortfall ?? 0,
    purchase_unit_label: line.purchase_unit_label,
    purchase_unit_qty: line.purchase_unit_qty,
    supplier_id: line.supplier_id,
    supplier_name: line.supplier_name,
  };
}

/** A whole demand (head + lines) reshaped for a member role: the
 *  head is untouched (it carries no money), every line passes
 *  through memberDemandLine. The input is never mutated. */
export function memberDemandView<
  D extends { lines: readonly DemandLineMemberShape[] },
>(demand: D): Omit<D, "lines"> & { lines: DemandLineMemberShape[] } {
  return { ...demand, lines: demand.lines.map((l) => memberDemandLine(l)) };
}

/* --------------------------- line input ------------------------------ */

export interface DemandLineInput {
  ingredient_id: string;
  qty: number;
  urgency: DemandUrgency;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validate + normalise a demand's lines from an API body. Pure
 *  shape rules (the route checks ingredient existence under RLS):
 *  1–50 lines, each a real ingredient id, a quantity > 0 with at
 *  most 3 decimals, and a known urgency. Duplicate ingredients are
 *  merged (quantities add, the most urgent urgency wins) — the
 *  lines table has one row per ingredient per demand. Returns null
 *  when the body is invalid. */
export function parseDemandLines(value: unknown): DemandLineInput[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50) {
    return null;
  }
  const byIngredient = new Map<string, DemandLineInput>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    const ingredientId = r.ingredientId ?? r.ingredient_id;
    if (typeof ingredientId !== "string" || !UUID_RE.test(ingredientId)) {
      return null;
    }
    const qtyRaw = r.qty;
    if (typeof qtyRaw !== "number" || !Number.isFinite(qtyRaw)) return null;
    if (qtyRaw <= 0 || qtyRaw > 1_000_000_000) return null;
    if (Math.abs(qtyRaw * 1000 - Math.round(qtyRaw * 1000)) > 1e-6) return null;
    const qty = Math.round(qtyRaw * 1000) / 1000;
    const urgency = r.urgency === undefined ? "normal" : r.urgency;
    if (!isDemandUrgency(urgency)) return null;
    const existing = byIngredient.get(ingredientId);
    if (existing) {
      existing.qty = Math.round((existing.qty + qty) * 1000) / 1000;
      if (URGENCY_RANK[urgency] > URGENCY_RANK[existing.urgency]) {
        existing.urgency = urgency;
      }
    } else {
      byIngredient.set(ingredientId, {
        ingredient_id: ingredientId,
        qty,
        urgency,
      });
    }
  }
  return [...byIngredient.values()];
}

/* --------------------- adjust & approve (078) ----------------------- */

/** A quantity in BASE units, written the way staff speak it:
 *  10000 with unit "kg" → "10 kg"; 500 with unit "g" → "500 g";
 *  8000 with unit "kg" → "8 kg". `unit` is the ingredient's own
 *  unit (the same presentation rule the Demands / My Section
 *  screens use) — used for the adjustment notification text and
 *  the requester's change lines so the bell and the record speak
 *  the same numbers the screens show. */
export function formatDemandQty(qty: number, unit: string): string {
  const factor =
    unit === "kg" || unit === "l"
      ? 1000
      : 1;
  const base =
    unit === "kg" || unit === "g"
      ? "g"
      : unit === "l" || unit === "ml"
        ? "ml"
        : "pcs";
  const v = factor === 1 ? qty : qty / factor;
  const s = Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  return `${s} ${factor === 1 ? base : unit}`;
}

export interface AdjustmentLineInput {
  line_id: string;
  qty: number;
}

/** Validate the Adjust & Approve payload: the lines the approver
 *  KEPT, each with its final quantity (base units). A line of the
 *  demand that is ABSENT from this list was removed by the
 *  approver — removal is expressed by omission, never by qty 0.
 *  Pure shape rules (the server checks the ids against the real
 *  demand): 0–50 entries (an empty list is a shape-valid
 *  all-removed attempt — the planner refuses it with guidance),
 *  unique real line ids, every quantity > 0 with at most 3
 *  decimals (same scale as demand lines). Returns null when the
 *  body is invalid. */
export function parseAdjustmentLines(
  value: unknown,
): AdjustmentLineInput[] | null {
  if (!Array.isArray(value) || value.length > 50) return null;
  const seen = new Set<string>();
  const out: AdjustmentLineInput[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    const lineId = r.lineId ?? r.line_id;
    if (typeof lineId !== "string" || !UUID_RE.test(lineId)) return null;
    if (seen.has(lineId)) return null;
    seen.add(lineId);
    const qtyRaw = r.qty;
    if (typeof qtyRaw !== "number" || !Number.isFinite(qtyRaw)) return null;
    if (qtyRaw <= 0 || qtyRaw > 1_000_000_000) return null;
    if (Math.abs(qtyRaw * 1000 - Math.round(qtyRaw * 1000)) > 1e-6) return null;
    out.push({ line_id: lineId, qty: Math.round(qtyRaw * 1000) / 1000 });
  }
  return out;
}

export interface DemandLineLike {
  id: string;
  ingredient_name: string;
  unit: string;
  qty_requested: number;
}

export interface AdjustmentChange {
  line_id: string;
  ingredient_name: string;
  unit: string;
  /** What the requester asked (base units). */
  original_qty: number;
  /** What the approver settled (base units); 0 = line removed. */
  final_qty: number;
  removed: boolean;
}

export type AdjustmentPlan =
  | {
      ok: true;
      /** True when at least one line's final qty differs from the
       *  asked qty (a removal counts). When false the approval is
       *  a PLAIN approval — no adjustment record is written. */
      changed: boolean;
      changes: AdjustmentChange[];
      /** Final qty for EVERY line of the demand (removed = 0) —
       *  what the server persists as qty_approved when changed. */
      finals: { line_id: string; qty: number }[];
      kept_count: number;
    }
  | { ok: false; error: "unknown_line" | "all_lines_removed" };

/** Plan an Adjust & Approve against the demand's real lines.
 *  Submitted lines are the KEPT ones with their final quantities;
 *  every unsubmitted line is a removal. Refusals: a submitted id
 *  that is not a line of this demand ("unknown_line"), and the
 *  all-removed case ("all_lines_removed") — trimming everything
 *  away is a rejection, and the caller guides the approver to
 *  reject with a reason instead. */
export function planDemandAdjustment(
  currentLines: DemandLineLike[],
  submitted: AdjustmentLineInput[],
): AdjustmentPlan {
  const byId = new Map(currentLines.map((l) => [l.id, l]));
  for (const s of submitted) {
    if (!byId.has(s.line_id)) return { ok: false, error: "unknown_line" };
  }
  const finalById = new Map(submitted.map((s) => [s.line_id, s.qty]));
  const changes: AdjustmentChange[] = [];
  const finals: { line_id: string; qty: number }[] = [];
  let kept = 0;
  for (const line of currentLines) {
    const final = finalById.get(line.id) ?? 0;
    finals.push({ line_id: line.id, qty: final });
    if (final > 0) kept += 1;
    if (final !== line.qty_requested) {
      changes.push({
        line_id: line.id,
        ingredient_name: line.ingredient_name,
        unit: line.unit,
        original_qty: line.qty_requested,
        final_qty: final,
        removed: final === 0,
      });
    }
  }
  if (kept === 0) return { ok: false, error: "all_lines_removed" };
  return { ok: true, changed: changes.length > 0, changes, finals, kept_count: kept };
}

/** The change list as one readable line, e.g.
 *  "Chicken Boneless 10 kg → 8 kg · Cooking Oil — removed".
 *  Used verbatim in the requester's notification and audit row. */
export function describeAdjustmentChanges(
  changes: AdjustmentChange[],
): string {
  return changes
    .map((c) =>
      c.removed
        ? `${c.ingredient_name} — removed (asked ${formatDemandQty(c.original_qty, c.unit)})`
        : `${c.ingredient_name} ${formatDemandQty(c.original_qty, c.unit)} → ${formatDemandQty(c.final_qty, c.unit)}`,
    )
    .join(" · ");
}

/* ------------------------- section scoping --------------------------- */

/** Who may read a section's stock view: the owner/manager roles see
 *  every section; a staff member sees ONLY the section they are
 *  assigned to. This is the server-side guard behind My Section —
 *  the API never returns another section's stock to a section user. */
export function canReadSectionStock(args: {
  isManager: boolean;
  userSectionId: string | null;
  sectionId: string;
}): boolean {
  if (args.isManager) return true;
  return args.userSectionId !== null && args.userSectionId === args.sectionId;
}

/** Which section a new demand belongs to for this caller: managers
 *  may demand for any section (the one they picked); a section user
 *  may only ever demand for their own. Returns null when the caller
 *  may not create a demand for the requested section at all. */
export function demandSectionFor(args: {
  isManager: boolean;
  userSectionId: string | null;
  requestedSectionId: string | null;
}): string | null {
  if (args.isManager) return args.requestedSectionId;
  if (!args.userSectionId) return null;
  if (args.requestedSectionId && args.requestedSectionId !== args.userSectionId) {
    return null;
  }
  return args.userSectionId;
}

/** Why a demand section resolution refused (audit fix, Oct 2026):
 *  the route's refusal text must tell the TRUE story — a user who
 *  HAS a section but named another one used to be told "You are
 *  not assigned to a section", sending staff on a wrong hunt. */
export type DemandSectionRefusal =
  | "manager_no_pick"
  | "no_section"
  | "not_your_section";

/** The section a demand lands in, resolved per role (076). For
 *  every role except section_staff this is exactly demandSectionFor
 *  above (a section user naming another section is refused). A
 *  section_staff member's demand is FORCED to his own section: his
 *  form only ever offers his section, so a payload naming another
 *  one is overridden rather than refused — the demand still lands
 *  where his work is, and `forced` tells the route an override
 *  happened so it can say so in the response. A section_staff
 *  member with no section on his row (his binding was removed out
 *  of band) gets null — the route refuses, there is nowhere his
 *  demand may land. Whenever the section is null, `refusal` names
 *  the reason so the route's message can be truthful. */
export function resolveDemandSection(args: {
  role: string | null | undefined;
  isManager: boolean;
  userSectionId: string | null;
  requestedSectionId: string | null;
}): {
  sectionId: string | null;
  forced: boolean;
  refusal: DemandSectionRefusal | null;
} {
  if ((args.role ?? "").toLowerCase() === "section_staff") {
    if (!args.userSectionId) {
      return { sectionId: null, forced: false, refusal: "no_section" };
    }
    return {
      sectionId: args.userSectionId,
      forced:
        args.requestedSectionId !== null &&
        args.requestedSectionId !== args.userSectionId,
      refusal: null,
    };
  }
  const sectionId = demandSectionFor(args);
  if (sectionId !== null) return { sectionId, forced: false, refusal: null };
  const refusal: DemandSectionRefusal = args.isManager
    ? "manager_no_pick"
    : !args.userSectionId
      ? "no_section"
      : "not_your_section";
  return { sectionId: null, forced: false, refusal };
}

/* ------------------------- vendor grouping --------------------------- */

export interface VendorGroupLine {
  ingredient_id: string;
  ingredient_name: string;
  /** The FINAL (approved) quantity — what the purchaser buys. */
  qty: number;
  unit: string;
  urgency: DemandUrgency;
  section_name: string;
  /** The quantity originally asked, when it DIFFERS from the
   *  final qty because the demand was adjusted (078). Null when
   *  the line was never trimmed — the purchase list then shows
   *  no "(asked …)" mark. */
  qty_asked?: number | null;
  /** Who adjusted the demand this line came from (078), shown
   *  next to a trimmed line: "Adjusted by <name>". */
  adjusted_by_name?: string | null;
}

export interface VendorGroup {
  vendor_id: string | null;
  vendor_name: string;
  lines: VendorGroupLine[];
}

/** Group approved demand lines into the purchase list: one group
 *  per vendor (the ingredient's usual vendor — the suppliers table),
 *  groups ordered by vendor name, lines by ingredient name, and the
 *  "No vendor" group always LAST so unassigned shopping is visible
 *  but never hides the vendor runs. */
export function groupLinesByVendor(
  lines: (VendorGroupLine & {
    vendor_id: string | null;
    vendor_name: string | null;
  })[],
): VendorGroup[] {
  const groups = new Map<string, VendorGroup>();
  for (const line of lines) {
    const key = line.vendor_id ?? "__none__";
    let group = groups.get(key);
    if (!group) {
      group = {
        vendor_id: line.vendor_id,
        vendor_name: line.vendor_name ?? "No vendor",
        lines: [],
      };
      groups.set(key, group);
    }
    group.lines.push({
      ingredient_id: line.ingredient_id,
      ingredient_name: line.ingredient_name,
      qty: line.qty,
      unit: line.unit,
      urgency: line.urgency,
      section_name: line.section_name,
      qty_asked: line.qty_asked ?? null,
      adjusted_by_name: line.adjusted_by_name ?? null,
    });
  }
  const out = [...groups.values()];
  for (const g of out) {
    g.lines.sort((a, b) => a.ingredient_name.localeCompare(b.ingredient_name));
  }
  out.sort((a, b) => {
    if (a.vendor_id === null) return 1;
    if (b.vendor_id === null) return -1;
    return a.vendor_name.localeCompare(b.vendor_name);
  });
  return out;
}

/* ------------------------ low-stock suggestions ---------------------- */

export interface StockLevelLike {
  ingredient_id: string;
  stock_qty: number;
  reorder_level: number;
  low_stock: boolean;
}

export interface DemandSuggestion {
  ingredient_id: string;
  suggested_qty: number;
  /** A suggestion is by definition short on stock — never "normal". */
  urgency: "running_low" | "finished";
}

/** One-tap demand suggestions from stock levels: an ingredient that
 *  is tracked (a reorder level was set) and at/below it. The
 *  suggested quantity tops the shelf back up to the reorder level
 *  (or one reorder level when it is already empty); urgency is
 *  "finished" at zero, "running low" otherwise. Untracked
 *  ingredients (reorder 0, never stocked) never suggest — same rule
 *  as the low-stock sweep. */
export function suggestDemandLines(
  levels: (StockLevelLike & { has_movements: boolean })[],
): DemandSuggestion[] {
  const out: DemandSuggestion[] = [];
  for (const l of levels) {
    if (!l.low_stock) continue;
    if (!(l.reorder_level > 0 || l.has_movements)) continue;
    const qty =
      l.reorder_level > l.stock_qty
        ? Math.round((l.reorder_level - l.stock_qty) * 1000) / 1000
        : l.reorder_level > 0
          ? l.reorder_level
          : 1;
    out.push({
      ingredient_id: l.ingredient_id,
      suggested_qty: qty,
      urgency: l.stock_qty <= 0 ? "finished" : "running_low",
    });
  }
  return out;
}

/* --------------------- per-ingredient usage ------------------------ */

export interface IngredientMovementSum {
  ingredient_id: string;
  kind: string;
  qty_delta: number;
}

/** Per-ingredient usage for ONE section (the My Section Usage
 *  view): net consumed quantity per ingredient, through the SAME
 *  consumedContribution rule the owner's report uses. Rows naming
 *  an ingredient outside `taggedIngredientIds` (the section's own
 *  tagged ingredients) are EXCLUDED — an untagged ingredient's usage
 *  belongs to no section and is never shown to section staff.
 *  Returns a map ingredient_id → used qty (base units), with an
 *  entry for every tagged ingredient that had any consumed-kind
 *  movement in the period (even when a full reversal nets it to 0). */
export function summarizeIngredientUsage(
  rows: IngredientMovementSum[],
  taggedIngredientIds: ReadonlySet<string>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    if (!taggedIngredientIds.has(r.ingredient_id)) continue;
    if (!(CONSUMED_KINDS as readonly string[]).includes(r.kind)) continue;
    out.set(
      r.ingredient_id,
      Math.round(
        ((out.get(r.ingredient_id) ?? 0) +
          consumedContribution(r.kind, r.qty_delta)) *
          1000,
      ) / 1000,
    );
  }
  return out;
}

/* ------------------------- usage periods --------------------------- */

export const USAGE_PERIODS = ["today", "week", "month"] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number];

export const USAGE_PERIOD_LABELS: Record<UsagePeriod, string> = {
  today: "Today",
  week: "This week",
  month: "This month",
};

export function isUsagePeriod(v: unknown): v is UsagePeriod {
  return (
    typeof v === "string" && (USAGE_PERIODS as readonly string[]).includes(v)
  );
}

const fmtDate = (d: Date): string => {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

/** The trading-day date range (YYYY-MM-DD, Asia/Karachi calendar
 *  dates — the same day the whole POS books to) for a usage
 *  period, both ends inclusive:
 *    today → the current trading day only;
 *    week  → Monday of the current trading week → today;
 *    month → the 1st of the current trading month → today.
 *  Pure and clock-injected so the boundaries are unit-testable. */
export function usagePeriodDates(
  period: UsagePeriod,
  now: Date,
): { from: string; to: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const wall = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  // The trading day = the Karachi calendar date (midnight boundary,
  // owner decision Oct 21, 2026).
  const trading = new Date(wall);
  const to = fmtDate(trading);
  if (period === "today") return { from: to, to };
  if (period === "month") {
    return {
      from: fmtDate(
        new Date(Date.UTC(trading.getUTCFullYear(), trading.getUTCMonth(), 1)),
      ),
      to,
    };
  }
  // week: back to Monday (getUTCDay: 0 = Sunday … 6 = Saturday).
  const dow = trading.getUTCDay();
  const sinceMonday = (dow + 6) % 7;
  const monday = new Date(trading.getTime() - sinceMonday * 24 * 60 * 60 * 1000);
  return { from: fmtDate(monday), to };
}

/* ------------------------------ receive ------------------------------ */

/** The paisa value of a received line — the same math the ledger's
 *  movementValuePaisa uses at write time (round(|qty| × unit cost);
 *  received quantities are never negative). */
export function receivedValuePaisa(qty: number, unitCostPaisa: number): number {
  return Math.round(Math.abs(qty) * unitCostPaisa);
}

/** Validate one receive line from an API body: a quantity ≥ 0 with
 *  at most 3 decimals (0 = this line did not arrive) and an optional
 *  non-negative integer unit cost in paisa. */
export function parseReceiveQty(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > 1_000_000_000) return null;
  if (Math.abs(value * 1000 - Math.round(value * 1000)) > 1e-6) return null;
  return Math.round(value * 1000) / 1000;
}

/* ----------------- demand templates + shortfall (081) --------------- */

/** A demand template's name: 1–80 characters after trimming.
 *  Uniqueness per section is the table's job (081's
 *  case-insensitive unique index); this is the shape rule the
 *  route checks first. A template's LINES validate through
 *  parseDemandLines — a template line is a demand line (usual qty
 *  + urgency per ingredient), so there is one line rule, not two. */
export function parseDemandTemplateName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (name.length === 0 || name.length > 80) return null;
  return name;
}

/** What is still missing on ONE line of a RECEIVED demand: the
 *  FINAL approved quantity (078 — never the original ask) minus
 *  what actually arrived, at the lines' 3-decimal scale, never
 *  negative (an over-delivery is not a shortfall). A line the
 *  approver removed was closed at 0 and is missing nothing; a
 *  line with no receipt recorded yet (the demand is not received)
 *  is missing nothing YET — the shortfall only exists once the
 *  receive has happened and closed the demand short. */
export function lineShortfall(line: {
  qty_final: number;
  qty_received: number | null;
  removed: boolean;
}): number {
  if (line.removed) return 0;
  if (line.qty_received === null) return 0;
  const missing =
    Math.round((line.qty_final - line.qty_received) * 1000) / 1000;
  return missing > 0 ? missing : 0;
}

export interface ShortfallLineLike {
  ingredient_id: string;
  qty_final: number;
  qty_received: number | null;
  removed: boolean;
  urgency: string;
}

/** The lines of a re-demand for a partly received demand: exactly
 *  the missing quantities, nothing else — each short line rides
 *  with its original urgency (the section said "finished" once;
 *  the missing part is still finished). Lines fully received,
 *  over-received or removed contribute nothing; an empty result
 *  means the demand has no shortfall and no re-demand exists. */
export function redemandShortfallLines(
  lines: readonly ShortfallLineLike[],
): DemandLineInput[] {
  const out: DemandLineInput[] = [];
  for (const l of lines) {
    const missing = lineShortfall(l);
    if (missing <= 0) continue;
    out.push({
      ingredient_id: l.ingredient_id,
      qty: missing,
      urgency: isDemandUrgency(l.urgency) ? l.urgency : "normal",
    });
  }
  return out;
}

/** A re-demand follow-up blocks another re-demand of the same
 *  shortfall while it is still live — pending, approved or
 *  received (a partly received follow-up carries its OWN shortfall
 *  forward, so the chain continues from the follow-up, never by
 *  re-asking the original). A REJECTED follow-up bought nothing
 *  and blocks nothing: the shortfall is still owed and may be
 *  re-demanded again. */
export function redemandBlockedByFollowup(
  status: DemandStatus | null | undefined,
): boolean {
  return status === "pending" || status === "approved" || status === "received";
}

/** Who may re-demand a received demand's shortfall (081). The
 *  re-demand inherits the ORIGINAL demand's section and branch —
 *  the actor never picks a section — so the rule is about the
 *  demand, not about a form: managers (owner / supervisor) for
 *  any section's demand; the PURCHASER for any section (the
 *  shortfall sits in his buying queue — the design's Flow B names
 *  his inability to re-demand as the stuck point this fixes); a
 *  section-assigned member only for their OWN section's demand.
 *  The accountant never creates demands (078) and does not start
 *  here; everyone else is refused (fail closed). The actor
 *  becomes the new demand's requester, so the own-demand rule
 *  then bars them from deciding or receiving it, exactly like
 *  any demand they raise. */
export function canRedemandDemand(args: {
  role: string | null | undefined;
  userSectionId: string | null;
  demandSectionId: string;
}): boolean {
  const role = (args.role ?? "").toLowerCase();
  if ((DEMAND_MANAGER_ROLES as readonly string[]).includes(role)) return true;
  if (role === "purchaser") return true;
  return args.userSectionId !== null && args.userSectionId === args.demandSectionId;
}

/* ---------------------- consumption attribution ---------------------- */

/** Movement kinds that bring stock IN (the report's "received"). */
export const RECEIVED_KINDS = ["purchase", "transfer_in", "production_in"] as const;
/** Movement kinds that take stock OUT or correct it (the report's
 *  "consumed" side: sale deductions net of refund reversals, plus
 *  wastage, manual adjustments and count variances — the same signed
 *  treatment cogsReport gives the deduction/reversal pair). */
export const CONSUMED_KINDS = [
  "deduction",
  "reversal",
  "wastage",
  "adjustment",
  "count_variance",
] as const;

/** The ONE netting rule both consumption surfaces share — the
 *  owner's section report and the section member's Usage view read
 *  the same ledger through these two functions, so the two screens
 *  can never disagree about what "used" means. A movement of a
 *  CONSUMED kind contributes −qty_delta (a deduction of −5000 is
 *  5000 used; its refund reversal of +1000 nets usage back to
 *  4000 — exactly the COGS treatment). Kinds outside the consumed
 *  list contribute 0. */
export function consumedContribution(kind: string, qtyDelta: number): number {
  return (CONSUMED_KINDS as readonly string[]).includes(kind) ? -qtyDelta : 0;
}

/** The received-side twin: a movement of a RECEIVED kind
 *  contributes its signed qty_delta (purchases and transfers in). */
export function receivedContribution(kind: string, qtyDelta: number): number {
  return (RECEIVED_KINDS as readonly string[]).includes(kind) ? qtyDelta : 0;
}

export interface SectionMovementSum {
  section_name: string | null;
  kind: string;
  qty_delta: number;
  value_paisa: number;
}

export interface SectionConsumption {
  section_name: string;
  received_qty: number;
  received_value_paisa: number;
  consumed_qty: number;
  consumed_value_paisa: number;
}

/** Attribute period movement sums to sections by the ingredient's
 *  home-section tag (ingredients without a section land in
 *  "No section", always last). Received = the IN kinds' signed
 *  sums; consumed = the OUT kinds' signed sums negated, so a refund
 *  reversal (positive delta) reduces consumption exactly like it
 *  does in COGS. Kinds outside both lists are ignored. */
export function summarizeSectionConsumption(
  rows: SectionMovementSum[],
): SectionConsumption[] {
  const bySection = new Map<string, SectionConsumption>();
  const get = (name: string): SectionConsumption => {
    let s = bySection.get(name);
    if (!s) {
      s = {
        section_name: name,
        received_qty: 0,
        received_value_paisa: 0,
        consumed_qty: 0,
        consumed_value_paisa: 0,
      };
      bySection.set(name, s);
    }
    return s;
  };
  for (const r of rows) {
    const s = get(r.section_name ?? "No section");
    if ((RECEIVED_KINDS as readonly string[]).includes(r.kind)) {
      s.received_qty += receivedContribution(r.kind, r.qty_delta);
      s.received_value_paisa += r.value_paisa;
    } else if ((CONSUMED_KINDS as readonly string[]).includes(r.kind)) {
      s.consumed_qty += consumedContribution(r.kind, r.qty_delta);
      s.consumed_value_paisa -= r.value_paisa;
    }
  }
  const round = (n: number) => Math.round(n * 1000) / 1000;
  const out = [...bySection.values()].map((s) => ({
    ...s,
    received_qty: round(s.received_qty),
    consumed_qty: round(s.consumed_qty),
  }));
  out.sort((a, b) => {
    if (a.section_name === "No section") return 1;
    if (b.section_name === "No section") return -1;
    return a.section_name.localeCompare(b.section_name);
  });
  return out;
}
