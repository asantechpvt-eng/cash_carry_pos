// Unit tests for the section-inventory pure core (069).
// Run: node --test lib/section-inventory.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SECTION_NAMES,
  canDecideDemand,
  canPerformDemandAction,
  canReadSectionStock,
  canRedemandDemand,
  canSeeStockValue,
  canTransitionDemand,
  consumedContribution,
  demandSectionFor,
  demandStatusAfter,
  describeAdjustmentChanges,
  formatDemandQty,
  groupLinesByVendor,
  lineShortfall,
  memberDemandLine,
  memberDemandView,
  parseAdjustmentLines,
  parseDemandLines,
  parseDemandTemplateName,
  parseReceiveQty,
  redemandBlockedByFollowup,
  redemandShortfallLines,
  planDemandAdjustment,
  receivedContribution,
  resolveDemandSection,
  receivedValuePaisa,
  STOCK_VALUE_ROLES,
  suggestDemandLines,
  summarizeIngredientUsage,
  summarizeSectionConsumption,
  usagePeriodDates,
} from "./section-inventory.ts";

const ING_A = "11111111-1111-4111-8111-111111111111";
const ING_B = "22222222-2222-4222-8222-222222222222";
const ING_C = "33333333-3333-4333-8333-333333333333";

test("default sections are the owner's eight, in order", () => {
  assert.deepEqual([...DEFAULT_SECTION_NAMES], [
    "Pakistani",
    "Chinese",
    "Shinwari",
    "Tandoor",
    "BBQ",
    "Bar",
    "Staff Food",
    "Front",
  ]);
});

/* ------------------------- state machine ------------------------- */

test("lifecycle: only pending→approved→received and pending→rejected exist", () => {
  assert.equal(canTransitionDemand("pending", "approve"), true);
  assert.equal(canTransitionDemand("pending", "reject"), true);
  assert.equal(canTransitionDemand("approved", "receive"), true);
  assert.equal(demandStatusAfter("pending", "approve"), "approved");
  assert.equal(demandStatusAfter("pending", "reject"), "rejected");
  assert.equal(demandStatusAfter("approved", "receive"), "received");
});

test("lifecycle: every other transition is illegal", () => {
  const illegal: [string, string][] = [
    ["pending", "receive"], // cannot receive what was never approved
    ["approved", "approve"],
    ["approved", "reject"], // an approved demand is bought, not rejected
    ["rejected", "approve"],
    ["rejected", "reject"],
    ["rejected", "receive"],
    ["received", "approve"],
    ["received", "reject"],
    ["received", "receive"], // received exactly once
  ];
  for (const [status, action] of illegal) {
    assert.equal(
      canTransitionDemand(status as never, action as never),
      false,
      `${status} + ${action} must be refused`,
    );
    assert.equal(demandStatusAfter(status as never, action as never), null);
  }
});

test("nobody decides their own demand; a null requester (deleted user) is decidable", () => {
  assert.equal(canDecideDemand("user-1", "user-1"), false);
  assert.equal(canDecideDemand("user-1", "user-2"), true);
  assert.equal(canDecideDemand("user-1", null), true);
});

/* --------------------- demand role permissions --------------------- */

const MANAGER = "user-manager";
const PURCHASER = "user-purchaser";
const REQUESTER = "user-kitchen";

test("demand permissions: owner and supervisor hold every action on others' demands", () => {
  for (const role of ["owner", "supervisor"]) {
    for (const action of ["read", "decide", "receive", "report"] as const) {
      assert.equal(
        canPerformDemandAction({ role, action, actorUserId: MANAGER, requestedBy: REQUESTER }),
        true,
        `${role} ${action}`,
      );
    }
  }
});

test("demand permissions: the purchaser reads and receives, but never decides or reports", () => {
  assert.equal(
    canPerformDemandAction({ role: "purchaser", action: "read", actorUserId: PURCHASER, requestedBy: REQUESTER }),
    true,
  );
  assert.equal(
    canPerformDemandAction({ role: "purchaser", action: "receive", actorUserId: PURCHASER, requestedBy: REQUESTER }),
    true,
  );
  assert.equal(
    canPerformDemandAction({ role: "purchaser", action: "decide", actorUserId: PURCHASER, requestedBy: REQUESTER }),
    false,
  );
  assert.equal(
    canPerformDemandAction({ role: "purchaser", action: "report", actorUserId: PURCHASER, requestedBy: REQUESTER }),
    false,
  );
});

test("demand permissions: the own-demand guard extends to the purchaser's receive", () => {
  assert.equal(
    canPerformDemandAction({ role: "purchaser", action: "receive", actorUserId: PURCHASER, requestedBy: PURCHASER }),
    false,
  );
  assert.equal(
    canPerformDemandAction({ role: "supervisor", action: "receive", actorUserId: MANAGER, requestedBy: MANAGER }),
    false,
  );
  assert.equal(
    canPerformDemandAction({ role: "owner", action: "decide", actorUserId: MANAGER, requestedBy: MANAGER }),
    false,
  );
  // A deleted requester (null) blocks nobody.
  assert.equal(
    canPerformDemandAction({ role: "purchaser", action: "receive", actorUserId: PURCHASER, requestedBy: null }),
    true,
  );
});

test("demand permissions: every other role is refused everything (fail closed)", () => {
  for (const role of ["cashier", "waiter", "kitchen", "rider", "wizard", null, undefined]) {
    for (const action of ["read", "decide", "adjust", "receive", "report"] as const) {
      assert.equal(
        canPerformDemandAction({ role, action, actorUserId: REQUESTER, requestedBy: "user-other" }),
        false,
        `${String(role)} ${action}`,
      );
    }
  }
});

/* ------------------- adjust & approve (078) ------------------------ */

const ACCOUNTANT = "user-accountant";

test("demand permissions (078): the accountant reads and decides, but never receives or reports", () => {
  assert.equal(
    canPerformDemandAction({ role: "accountant", action: "read", actorUserId: ACCOUNTANT, requestedBy: REQUESTER }),
    true,
  );
  assert.equal(
    canPerformDemandAction({ role: "accountant", action: "decide", actorUserId: ACCOUNTANT, requestedBy: REQUESTER }),
    true,
  );
  assert.equal(
    canPerformDemandAction({ role: "accountant", action: "receive", actorUserId: ACCOUNTANT, requestedBy: REQUESTER }),
    false,
  );
  assert.equal(
    canPerformDemandAction({ role: "accountant", action: "report", actorUserId: ACCOUNTANT, requestedBy: REQUESTER }),
    false,
  );
});

test("demand permissions (078): adjust is owner + accountant ONLY — the supervisor never adjusts", () => {
  assert.equal(
    canPerformDemandAction({ role: "owner", action: "adjust", actorUserId: MANAGER, requestedBy: REQUESTER }),
    true,
  );
  assert.equal(
    canPerformDemandAction({ role: "accountant", action: "adjust", actorUserId: ACCOUNTANT, requestedBy: REQUESTER }),
    true,
  );
  assert.equal(
    canPerformDemandAction({ role: "supervisor", action: "adjust", actorUserId: MANAGER, requestedBy: REQUESTER }),
    false,
  );
  assert.equal(
    canPerformDemandAction({ role: "purchaser", action: "adjust", actorUserId: PURCHASER, requestedBy: REQUESTER }),
    false,
  );
});

test("demand permissions (078): the own-demand guard covers adjust and the accountant's decide", () => {
  assert.equal(
    canPerformDemandAction({ role: "owner", action: "adjust", actorUserId: MANAGER, requestedBy: MANAGER }),
    false,
  );
  assert.equal(
    canPerformDemandAction({ role: "accountant", action: "adjust", actorUserId: ACCOUNTANT, requestedBy: ACCOUNTANT }),
    false,
  );
  assert.equal(
    canPerformDemandAction({ role: "accountant", action: "decide", actorUserId: ACCOUNTANT, requestedBy: ACCOUNTANT }),
    false,
  );
  // A deleted requester (null) blocks nobody.
  assert.equal(
    canPerformDemandAction({ role: "accountant", action: "adjust", actorUserId: ACCOUNTANT, requestedBy: null }),
    true,
  );
});

const LINE_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LINE_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LINE_3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

test("adjustment lines: valid kept-lines pass, ids and quantities normalised", () => {
  assert.deepEqual(
    parseAdjustmentLines([{ lineId: LINE_1, qty: 8000 }]),
    [{ line_id: LINE_1, qty: 8000 }],
  );
  // An empty list is shape-valid: it is the all-removed attempt the
  // PLANNER refuses with guidance (not a malformed body).
  assert.deepEqual(parseAdjustmentLines([]), []);
});

test("adjustment lines: invalid bodies are refused", () => {
  assert.equal(parseAdjustmentLines(null), null);
  assert.equal(parseAdjustmentLines("x"), null);
  assert.equal(parseAdjustmentLines([{ lineId: "not-a-uuid", qty: 1 }]), null);
  assert.equal(parseAdjustmentLines([{ lineId: LINE_1, qty: 0 }]), null);
  assert.equal(parseAdjustmentLines([{ lineId: LINE_1, qty: -5 }]), null);
  assert.equal(parseAdjustmentLines([{ lineId: LINE_1, qty: 1.0001 }]), null);
  assert.equal(parseAdjustmentLines([{ lineId: LINE_1, qty: "8" }]), null);
  assert.equal(parseAdjustmentLines([{ qty: 5 }]), null);
  // The same line twice is a malformed editor state, not a merge.
  assert.equal(
    parseAdjustmentLines([
      { lineId: LINE_1, qty: 5 },
      { lineId: LINE_1, qty: 6 },
    ]),
    null,
  );
});

const DEMAND_LINES = [
  { id: LINE_1, ingredient_name: "Chicken Boneless", unit: "kg", qty_requested: 10000 },
  { id: LINE_2, ingredient_name: "Cooking Oil", unit: "l", qty_requested: 5000 },
  { id: LINE_3, ingredient_name: "Atta", unit: "kg", qty_requested: 20000 },
];

test("adjustment plan: a trim + a removal records finals for every line", () => {
  const plan = planDemandAdjustment(DEMAND_LINES, [
    { line_id: LINE_1, qty: 8000 }, // 10 kg → 8 kg
    { line_id: LINE_3, qty: 20000 }, // untouched
    // LINE_2 absent = removed
  ]);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.changed, true);
  assert.equal(plan.kept_count, 2);
  assert.deepEqual(plan.finals, [
    { line_id: LINE_1, qty: 8000 },
    { line_id: LINE_2, qty: 0 },
    { line_id: LINE_3, qty: 20000 },
  ]);
  assert.deepEqual(plan.changes, [
    {
      line_id: LINE_1,
      ingredient_name: "Chicken Boneless",
      unit: "kg",
      original_qty: 10000,
      final_qty: 8000,
      removed: false,
    },
    {
      line_id: LINE_2,
      ingredient_name: "Cooking Oil",
      unit: "l",
      original_qty: 5000,
      final_qty: 0,
      removed: true,
    },
  ]);
});

test("adjustment plan: submitting the asked quantities unchanged is NO adjustment", () => {
  const plan = planDemandAdjustment(DEMAND_LINES, [
    { line_id: LINE_1, qty: 10000 },
    { line_id: LINE_2, qty: 5000 },
    { line_id: LINE_3, qty: 20000 },
  ]);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  // changed=false — the server lands this as a plain approval and
  // writes no adjustment record.
  assert.equal(plan.changed, false);
  assert.deepEqual(plan.changes, []);
  assert.equal(plan.kept_count, 3);
});

test("adjustment plan: removing EVERY line is refused — that is a rejection", () => {
  assert.deepEqual(planDemandAdjustment(DEMAND_LINES, []), {
    ok: false,
    error: "all_lines_removed",
  });
});

test("adjustment plan: a line that is not part of the demand is refused", () => {
  assert.deepEqual(
    planDemandAdjustment(DEMAND_LINES, [
      { line_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", qty: 1000 },
    ]),
    { ok: false, error: "unknown_line" },
  );
});

test("adjustment text: the change line speaks human units, removals named", () => {
  const plan = planDemandAdjustment(DEMAND_LINES, [
    { line_id: LINE_1, qty: 8000 },
    { line_id: LINE_3, qty: 20000 },
  ]);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(
    describeAdjustmentChanges(plan.changes),
    "Chicken Boneless 10 kg → 8 kg · Cooking Oil — removed (asked 5 l)",
  );
  assert.equal(formatDemandQty(10000, "kg"), "10 kg");
  assert.equal(formatDemandQty(500, "g"), "500 g");
  assert.equal(formatDemandQty(2500, "l"), "2.5 l");
  assert.equal(formatDemandQty(12, "pcs"), "12 pcs");
});

/* --------------------------- line input ---------------------------- */

test("demand lines: valid body passes, urgency defaults to normal", () => {
  const lines = parseDemandLines([{ ingredientId: ING_A, qty: 20 }]);
  assert.deepEqual(lines, [{ ingredient_id: ING_A, qty: 20, urgency: "normal" }]);
});

test("demand lines: duplicates merge — qty adds, most urgent wins", () => {
  const lines = parseDemandLines([
    { ingredientId: ING_A, qty: 5, urgency: "normal" },
    { ingredientId: ING_B, qty: 2, urgency: "running_low" },
    { ingredientId: ING_A, qty: 3, urgency: "finished" },
  ]);
  assert.equal(lines?.length, 2);
  const a = lines?.find((l) => l.ingredient_id === ING_A);
  assert.equal(a?.qty, 8);
  assert.equal(a?.urgency, "finished");
});

test("demand lines: invalid bodies are refused", () => {
  assert.equal(parseDemandLines(null), null);
  assert.equal(parseDemandLines([]), null);
  assert.equal(parseDemandLines([{ ingredientId: "not-a-uuid", qty: 1 }]), null);
  assert.equal(parseDemandLines([{ ingredientId: ING_A, qty: 0 }]), null);
  assert.equal(parseDemandLines([{ ingredientId: ING_A, qty: -2 }]), null);
  assert.equal(parseDemandLines([{ ingredientId: ING_A, qty: 1.0001 }]), null);
  assert.equal(parseDemandLines([{ ingredientId: ING_A, qty: "5" }]), null);
  assert.equal(
    parseDemandLines([{ ingredientId: ING_A, qty: 1, urgency: "urgent" }]),
    null,
  );
  assert.equal(parseDemandLines([{ qty: 1 }]), null);
});

/* --------------------------- scoping ------------------------------- */

test("section stock: a section user reads ONLY their own section; managers read all", () => {
  assert.equal(
    canReadSectionStock({ isManager: false, userSectionId: "s1", sectionId: "s1" }),
    true,
  );
  assert.equal(
    canReadSectionStock({ isManager: false, userSectionId: "s1", sectionId: "s2" }),
    false,
  );
  assert.equal(
    canReadSectionStock({ isManager: false, userSectionId: null, sectionId: "s1" }),
    false,
  );
  assert.equal(
    canReadSectionStock({ isManager: true, userSectionId: null, sectionId: "s2" }),
    true,
  );
});

test("demand section: staff are pinned to their section; managers choose", () => {
  assert.equal(
    demandSectionFor({ isManager: false, userSectionId: "s1", requestedSectionId: null }),
    "s1",
  );
  assert.equal(
    demandSectionFor({ isManager: false, userSectionId: "s1", requestedSectionId: "s1" }),
    "s1",
  );
  assert.equal(
    demandSectionFor({ isManager: false, userSectionId: "s1", requestedSectionId: "s2" }),
    null, // a section user can never demand for another section
  );
  assert.equal(
    demandSectionFor({ isManager: false, userSectionId: null, requestedSectionId: "s1" }),
    null, // no section, no demand
  );
  assert.equal(
    demandSectionFor({ isManager: true, userSectionId: null, requestedSectionId: "s2" }),
    "s2",
  );
  assert.equal(
    demandSectionFor({ isManager: true, userSectionId: null, requestedSectionId: null }),
    null, // a manager still has to pick one
  );
});

test("demand section (076): section_staff demands are FORCED to his own section", () => {
  // No section named in the payload → his section, nothing forced.
  assert.deepEqual(
    resolveDemandSection({ role: "section_staff", isManager: false, userSectionId: "s1", requestedSectionId: null }),
    { sectionId: "s1", forced: false, refusal: null },
  );
  // His own section named → his section, nothing forced.
  assert.deepEqual(
    resolveDemandSection({ role: "section_staff", isManager: false, userSectionId: "s1", requestedSectionId: "s1" }),
    { sectionId: "s1", forced: false, refusal: null },
  );
  // ANOTHER section named → overridden to his own, and flagged.
  assert.deepEqual(
    resolveDemandSection({ role: "section_staff", isManager: false, userSectionId: "s1", requestedSectionId: "s2" }),
    { sectionId: "s1", forced: true, refusal: null },
  );
  // No section on his row (binding removed out of band) → refused.
  assert.deepEqual(
    resolveDemandSection({ role: "section_staff", isManager: false, userSectionId: null, requestedSectionId: "s1" }),
    { sectionId: null, forced: false, refusal: "no_section" },
  );
});

test("demand section (076): every other role resolves exactly as demandSectionFor", () => {
  // A kitchen user naming another section is still REFUSED (not forced).
  assert.deepEqual(
    resolveDemandSection({ role: "kitchen", isManager: false, userSectionId: "s1", requestedSectionId: "s2" }),
    { sectionId: null, forced: false, refusal: "not_your_section" },
  );
  assert.deepEqual(
    resolveDemandSection({ role: "waiter", isManager: false, userSectionId: "s1", requestedSectionId: null }),
    { sectionId: "s1", forced: false, refusal: null },
  );
  // A manager still picks freely.
  assert.deepEqual(
    resolveDemandSection({ role: "owner", isManager: true, userSectionId: null, requestedSectionId: "s2" }),
    { sectionId: "s2", forced: false, refusal: null },
  );
  // The purchaser raises no demands of his own, but the rule is the
  // same shared one if he ever posted: pinned like any section user.
  assert.deepEqual(
    resolveDemandSection({ role: "purchaser", isManager: false, userSectionId: "s1", requestedSectionId: "s2" }),
    { sectionId: null, forced: false, refusal: "not_your_section" },
  );
});

test("demand permissions (076): section_staff can neither decide nor receive nor report", () => {
  const me = "user-secstaff";
  const other = "user-other";
  for (const action of ["decide", "receive", "report"] as const) {
    assert.equal(
      canPerformDemandAction({ role: "section_staff", action, actorUserId: me, requestedBy: other }),
      false,
      action,
    );
    // Not even someone else's demand, and never his own.
    assert.equal(
      canPerformDemandAction({ role: "section_staff", action, actorUserId: me, requestedBy: me }),
      false,
      `${action} (own)`,
    );
  }
  // The demand BOOK read list does not include him either — his
  // demands reach him scoped through My Section, not the book.
  assert.equal(
    canPerformDemandAction({ role: "section_staff", action: "read", actorUserId: me }),
    false,
  );
});

/* ------------------------- vendor grouping -------------------------- */

test("purchase list groups by vendor — named groups A→Z, No vendor last", () => {
  const groups = groupLinesByVendor([
    { ingredient_id: ING_A, ingredient_name: "Milk", qty: 10, unit: "ml", urgency: "normal", section_name: "Pakistani", vendor_id: "v2", vendor_name: "Dairy Wala" },
    { ingredient_id: ING_B, ingredient_name: "Cola", qty: 24, unit: "pcs", urgency: "running_low", section_name: "Bar", vendor_id: "v1", vendor_name: "Beverage Co" },
    { ingredient_id: ING_C, ingredient_name: "Ghee", qty: 5, unit: "g", urgency: "finished", section_name: "Pakistani", vendor_id: null, vendor_name: null },
    { ingredient_id: ING_A, ingredient_name: "Yogurt", qty: 4, unit: "g", urgency: "normal", section_name: "Front", vendor_id: "v2", vendor_name: "Dairy Wala" },
  ]);
  assert.deepEqual(groups.map((g) => g.vendor_name), ["Beverage Co", "Dairy Wala", "No vendor"]);
  assert.deepEqual(groups[1].lines.map((l) => l.ingredient_name), ["Milk", "Yogurt"]);
  assert.equal(groups[2].vendor_id, null);
  assert.equal(groups[2].lines[0].ingredient_name, "Ghee");
});

/* --------------------------- suggestions ---------------------------- */

test("suggestions: at/below reorder suggests a top-up; empty shelf is 'finished'", () => {
  const out = suggestDemandLines([
    { ingredient_id: ING_A, stock_qty: 200, reorder_level: 1000, low_stock: true, has_movements: true },
    { ingredient_id: ING_B, stock_qty: 0, reorder_level: 500, low_stock: true, has_movements: true },
    { ingredient_id: ING_C, stock_qty: 5000, reorder_level: 1000, low_stock: false, has_movements: true },
  ]);
  assert.deepEqual(out, [
    { ingredient_id: ING_A, suggested_qty: 800, urgency: "running_low" },
    { ingredient_id: ING_B, suggested_qty: 500, urgency: "finished" },
  ]);
});

test("suggestions: never-stocked, never-configured ingredients stay silent", () => {
  const out = suggestDemandLines([
    { ingredient_id: ING_A, stock_qty: 0, reorder_level: 0, low_stock: true, has_movements: false },
  ]);
  assert.deepEqual(out, []);
});

/* ------------------------------ receive ----------------------------- */

test("receive math: value = round(qty × unit cost) — the ledger's own formula", () => {
  assert.equal(receivedValuePaisa(2000, 640), 1_280_000); // 2 kg chicken at Rs 6.40/g
  assert.equal(receivedValuePaisa(0, 640), 0);
  assert.equal(receivedValuePaisa(2.5, 333), 833); // rounds like movementValuePaisa
});

test("receive qty: 0 is allowed (line did not arrive); negatives and 4dp are not", () => {
  assert.equal(parseReceiveQty(0), 0);
  assert.equal(parseReceiveQty(12.375), 12.375);
  assert.equal(parseReceiveQty(-1), null);
  assert.equal(parseReceiveQty(1.0001), null);
  assert.equal(parseReceiveQty("5"), null);
});

/* --------------------------- consumption ---------------------------- */

test("consumption: received vs consumed by section; refund reversal nets off; No section last", () => {
  const out = summarizeSectionConsumption([
    { section_name: "Tandoor", kind: "purchase", qty_delta: 20000, value_paisa: 90000 },
    { section_name: "Tandoor", kind: "deduction", qty_delta: -5000, value_paisa: -22500 },
    { section_name: "Tandoor", kind: "reversal", qty_delta: 1000, value_paisa: 4500 },
    { section_name: "Tandoor", kind: "wastage", qty_delta: -500, value_paisa: -2250 },
    { section_name: null, kind: "purchase", qty_delta: 100, value_paisa: 1000 },
    { section_name: null, kind: "deduction", qty_delta: -40, value_paisa: -400 },
    { section_name: "BBQ", kind: "transfer_in", qty_delta: 3000, value_paisa: 60000 },
    { section_name: "BBQ", kind: "transfer_out", qty_delta: -3000, value_paisa: -60000 }, // ignored kind pair side
  ]);
  const tandoor = out.find((s) => s.section_name === "Tandoor");
  assert.equal(tandoor?.received_qty, 20000);
  assert.equal(tandoor?.received_value_paisa, 90000);
  // consumed = −(−5000 + 1000 − 500) = 4500 qty; value −(−22500 + 4500 − 2250) = 20250
  assert.equal(tandoor?.consumed_qty, 4500);
  assert.equal(tandoor?.consumed_value_paisa, 20250);
  const none = out[out.length - 1];
  assert.equal(none.section_name, "No section");
  assert.equal(none.received_qty, 100);
  assert.equal(none.consumed_qty, 40);
  const bbq = out.find((s) => s.section_name === "BBQ");
  assert.equal(bbq?.received_qty, 3000); // transfer_in counts as received
  assert.equal(bbq?.consumed_qty, 0); // transfer_out is not consumption
});

/* ------------------- shared attribution rule ----------------------- */

test("attribution: ONE netting rule — consumed kinds net by −qty, others are 0", () => {
  assert.equal(consumedContribution("deduction", -5000), 5000);
  assert.equal(consumedContribution("reversal", 1000), -1000); // refund nets usage down
  assert.equal(consumedContribution("wastage", -200), 200);
  assert.equal(consumedContribution("adjustment", -50), 50);
  assert.equal(consumedContribution("count_variance", 25), -25);
  assert.equal(consumedContribution("purchase", 5000), 0);
  assert.equal(consumedContribution("transfer_in", 5000), 0);
  assert.equal(receivedContribution("purchase", 5000), 5000);
  assert.equal(receivedContribution("transfer_in", 3000), 3000);
  assert.equal(receivedContribution("deduction", -5000), 0);
});

test("usage: per-ingredient net usage — reversals net off, purchases ignored, untagged excluded", () => {
  const tagged = new Set([ING_A, ING_B]);
  const usage = summarizeIngredientUsage(
    [
      { ingredient_id: ING_A, kind: "deduction", qty_delta: -12000 }, // 12 kg sold
      { ingredient_id: ING_A, kind: "reversal", qty_delta: 2000 }, // a refund returned 2 kg
      { ingredient_id: ING_A, kind: "wastage", qty_delta: -500 },
      { ingredient_id: ING_A, kind: "purchase", qty_delta: 50000 }, // not usage
      { ingredient_id: ING_B, kind: "deduction", qty_delta: -3000 },
      { ingredient_id: ING_B, kind: "reversal", qty_delta: 3000 }, // fully refunded → nets to 0, still listed
      { ingredient_id: ING_C, kind: "deduction", qty_delta: -9999 }, // NOT tagged to the section
    ],
    tagged,
  );
  assert.equal(usage.get(ING_A), 10500); // 12000 − 2000 + 500
  assert.equal(usage.get(ING_B), 0);
  assert.equal(usage.has(ING_C), false); // untagged ingredients never appear in a section's usage
  assert.equal(usage.size, 2);
});

/* ------------------------- usage periods --------------------------- */

// Noon Karachi (07:00 UTC) on a date = that date's trading day.
const at = (date: string) => new Date(`${date}T07:00:00Z`);

test("periods: today is exactly the current trading day (the Karachi calendar date)", () => {
  assert.deepEqual(usagePeriodDates("today", at("2026-10-20")), {
    from: "2026-10-20",
    to: "2026-10-20",
  });
  // 03:30 Karachi on Oct 21 IS Oct 21 (midnight rule, Oct 21 2026 —
  // under the retired 04:00 rule this was still Oct 20).
  assert.deepEqual(usagePeriodDates("today", new Date("2026-10-20T22:30:00Z")), {
    from: "2026-10-21",
    to: "2026-10-21",
  });
  // 01:00 Karachi on Oct 21 (20:00 UTC Oct 20) is Oct 21 too.
  assert.deepEqual(usagePeriodDates("today", new Date("2026-10-20T20:00:00Z")), {
    from: "2026-10-21",
    to: "2026-10-21",
  });
  // 23:59 Karachi on Oct 20 (18:59 UTC) is still Oct 20.
  assert.deepEqual(usagePeriodDates("today", new Date("2026-10-20T18:59:00Z")), {
    from: "2026-10-20",
    to: "2026-10-20",
  });
});

test("periods: week runs Monday → today, including on Monday and Sunday edges", () => {
  // Wednesday Oct 21 → Monday Oct 19.
  assert.deepEqual(usagePeriodDates("week", at("2026-10-21")), {
    from: "2026-10-19",
    to: "2026-10-21",
  });
  // Monday itself → the week starts today.
  assert.deepEqual(usagePeriodDates("week", at("2026-10-19")), {
    from: "2026-10-19",
    to: "2026-10-19",
  });
  // Sunday Oct 25 still belongs to the week that began Monday Oct 19.
  assert.deepEqual(usagePeriodDates("week", at("2026-10-25")), {
    from: "2026-10-19",
    to: "2026-10-25",
  });
  // Sunday Nov 1 → its Monday is Oct 26 (week crosses the month edge).
  assert.deepEqual(usagePeriodDates("week", at("2026-11-01")), {
    from: "2026-10-26",
    to: "2026-11-01",
  });
});

test("periods: month runs the 1st → today, including on the 1st itself", () => {
  assert.deepEqual(usagePeriodDates("month", at("2026-10-20")), {
    from: "2026-10-01",
    to: "2026-10-20",
  });
  assert.deepEqual(usagePeriodDates("month", at("2026-10-01")), {
    from: "2026-10-01",
    to: "2026-10-01",
  });
  assert.deepEqual(usagePeriodDates("month", at("2026-11-01")), {
    from: "2026-11-01",
    to: "2026-11-01",
  });
});

test("demand section refusal reasons (audit fix): the route can tell the true story", () => {
  // A section user naming ANOTHER section: he HAS a section — the
  // refusal must say so, not claim he has none (§03 I-2).
  assert.equal(
    resolveDemandSection({ role: "kitchen", isManager: false, userSectionId: "s1", requestedSectionId: "s2" }).refusal,
    "not_your_section",
  );
  // A user with no section at all: the original message's case.
  assert.equal(
    resolveDemandSection({ role: "cashier", isManager: false, userSectionId: null, requestedSectionId: "s1" }).refusal,
    "no_section",
  );
  assert.equal(
    resolveDemandSection({ role: "cashier", isManager: false, userSectionId: null, requestedSectionId: null }).refusal,
    "no_section",
  );
  // A manager who picked nothing.
  assert.equal(
    resolveDemandSection({ role: "owner", isManager: true, userSectionId: null, requestedSectionId: null }).refusal,
    "manager_no_pick",
  );
  // A resolved demand never carries a refusal.
  assert.equal(
    resolveDemandSection({ role: "kitchen", isManager: false, userSectionId: "s1", requestedSectionId: "s1" }).refusal,
    null,
  );
});

/* --------------------- stock value visibility ----------------------- */

test("stock value roles are exactly the owner's four (Oct 22, 2026)", () => {
  assert.deepEqual([...STOCK_VALUE_ROLES], [
    "owner",
    "accountant",
    "supervisor",
    "purchaser",
  ]);
  for (const role of STOCK_VALUE_ROLES) {
    assert.equal(canSeeStockValue(role), true, role);
  }
  // DB role names arrive lower-cased, but the check is case-safe.
  assert.equal(canSeeStockValue("Owner"), true);
  assert.equal(canSeeStockValue("PURCHASER"), true);
});

test("stock value is refused to every other role, fail closed", () => {
  for (const role of [
    "section_staff",
    "cashier",
    "waiter",
    "kitchen",
    "rider",
    "manager",
    "admin",
    "",
    null,
    undefined,
  ]) {
    assert.equal(canSeeStockValue(role), false, String(role));
  }
});

const FULL_LINE = {
  id: "line-1",
  ingredient_id: ING_A,
  ingredient_name: "Chicken Boneless",
  unit: "kg",
  base_unit: "g",
  qty_requested: 5,
  qty_approved: 4,
  qty_final: 4,
  removed: false,
  urgency: "running_low",
  qty_received: 4.5,
  unit_cost_paisa: 660,
  ingredient_cost_paisa: 640,
  ingredient_cost_milli_paisa: 640000,
  purchase_unit_label: "Pack",
  purchase_unit_qty: 1000,
  supplier_id: "sup-1",
  supplier_name: "SV Meats",
};

test("memberDemandLine drops exactly the three money fields", () => {
  const member = memberDemandLine(FULL_LINE);
  assert.deepEqual(Object.keys(member).sort(), [
    "base_unit",
    "id",
    "ingredient_id",
    "ingredient_name",
    "purchase_unit_label",
    "purchase_unit_qty",
    "qty_approved",
    "qty_final",
    "qty_received",
    "qty_requested",
    "qty_shortfall",
    "removed",
    "supplier_id",
    "supplier_name",
    "unit",
    "urgency",
  ]);
  assert.equal("unit_cost_paisa" in member, false);
  assert.equal("ingredient_cost_paisa" in member, false);
  assert.equal("ingredient_cost_milli_paisa" in member, false);
  // Everything else is carried across untouched.
  assert.equal(member.ingredient_name, "Chicken Boneless");
  assert.equal(member.qty_requested, 5);
  // The 078 quantity fields ride along (the requester's change
  // line depends on them); only money is stripped.
  assert.equal(member.qty_approved, 4);
  assert.equal(member.qty_final, 4);
  assert.equal(member.removed, false);
  assert.equal(member.qty_received, 4.5);
  // The 081 shortfall is a quantity too — FULL_LINE carries none,
  // so it defaults to 0 rather than leaking a money-shaped hole.
  assert.equal(member.qty_shortfall, 0);
  assert.equal(member.purchase_unit_qty, 1000);
  assert.equal(member.supplier_name, "SV Meats");
  // The full line is not mutated.
  assert.equal(FULL_LINE.unit_cost_paisa, 660);
});

test("memberDemandView strips every line and keeps the head intact", () => {
  const demand = {
    id: "d-1",
    branch_id: "b-1",
    section_name: "Pakistani",
    status: "received",
    lines: [FULL_LINE, { ...FULL_LINE, id: "line-2", qty_received: null }],
  };
  const view = memberDemandView(demand);
  assert.equal(view.id, "d-1");
  assert.equal(view.section_name, "Pakistani");
  assert.equal(view.status, "received");
  assert.equal(view.lines.length, 2);
  for (const line of view.lines) {
    assert.equal("unit_cost_paisa" in line, false);
    assert.equal("ingredient_cost_paisa" in line, false);
    assert.equal("ingredient_cost_milli_paisa" in line, false);
  }
  assert.equal(view.lines[1].qty_received, null);
  // Input untouched.
  assert.equal(demand.lines[0].ingredient_cost_milli_paisa, 640000);
});

/* --------------------- templates + shortfall (081) --------------------- */

test("template name: trims, bounds 1–80 chars, rejects non-strings", () => {
  assert.equal(parseDemandTemplateName("  Weekly BBQ order  "), "Weekly BBQ order");
  assert.equal(parseDemandTemplateName("x".repeat(80)), "x".repeat(80));
  assert.equal(parseDemandTemplateName("x".repeat(81)), null);
  assert.equal(parseDemandTemplateName("   "), null);
  assert.equal(parseDemandTemplateName(""), null);
  assert.equal(parseDemandTemplateName(42), null);
  assert.equal(parseDemandTemplateName(null), null);
  assert.equal(parseDemandTemplateName(undefined), null);
});

test("line shortfall: final minus received, clamped, receipt-gated", () => {
  // The brief's case: approved 10 kg, received 8 kg → 2 kg missing.
  assert.equal(lineShortfall({ qty_final: 10000, qty_received: 8000, removed: false }), 2000);
  // Fully received, and over-received: nothing missing.
  assert.equal(lineShortfall({ qty_final: 10000, qty_received: 10000, removed: false }), 0);
  assert.equal(lineShortfall({ qty_final: 10000, qty_received: 12000, removed: false }), 0);
  // Nothing arrived at all.
  assert.equal(lineShortfall({ qty_final: 10000, qty_received: 0, removed: false }), 10000);
  // A removed line was closed at 0 — it is missing nothing.
  assert.equal(lineShortfall({ qty_final: 0, qty_received: 0, removed: true }), 0);
  // Not received yet: no shortfall exists yet.
  assert.equal(lineShortfall({ qty_final: 10000, qty_received: null, removed: false }), 0);
  // 3-decimal scale survives exactly (800 g of 0.8 kg typed freely).
  assert.equal(lineShortfall({ qty_final: 800, qty_received: 300, removed: false }), 500);
});

test("redemand lines: exactly the missing quantities, urgency rides along", () => {
  const lines = redemandShortfallLines([
    { ingredient_id: ING_A, qty_final: 10000, qty_received: 8000, removed: false, urgency: "finished" },
    { ingredient_id: ING_B, qty_final: 5000, qty_received: 5000, removed: false, urgency: "normal" },
    { ingredient_id: ING_C, qty_final: 0, qty_received: 0, removed: true, urgency: "running_low" },
  ]);
  assert.deepEqual(lines, [{ ingredient_id: ING_A, qty: 2000, urgency: "finished" }]);
});

test("redemand lines: a fully received demand has no re-demand", () => {
  assert.deepEqual(
    redemandShortfallLines([
      { ingredient_id: ING_A, qty_final: 10000, qty_received: 10000, removed: false, urgency: "normal" },
    ]),
    [],
  );
});

test("redemand lines: the shortfall is against the FINAL qty, never the ask (078)", () => {
  // Asked 10 kg, adjusted to 8 kg, received 8 kg → nothing missing,
  // even though 2 kg of the original ASK never arrived.
  const lines = redemandShortfallLines([
    { ingredient_id: ING_A, qty_final: 8000, qty_received: 8000, removed: false, urgency: "normal" },
  ]);
  assert.deepEqual(lines, []);
});

test("redemand follow-up: live statuses block, a rejected follow-up does not", () => {
  assert.equal(redemandBlockedByFollowup("pending"), true);
  assert.equal(redemandBlockedByFollowup("approved"), true);
  assert.equal(redemandBlockedByFollowup("received"), true);
  assert.equal(redemandBlockedByFollowup("rejected"), false);
  assert.equal(redemandBlockedByFollowup(null), false);
  assert.equal(redemandBlockedByFollowup(undefined), false);
});

test("redemand permission: managers and the purchaser act for any section", () => {
  for (const role of ["owner", "supervisor", "purchaser"]) {
    assert.equal(
      canRedemandDemand({ role, userSectionId: null, demandSectionId: "sec-bbq" }),
      true,
      role,
    );
    assert.equal(
      canRedemandDemand({ role, userSectionId: "sec-other", demandSectionId: "sec-bbq" }),
      true,
      role,
    );
  }
});

test("redemand permission: a section member acts only for their own section", () => {
  assert.equal(
    canRedemandDemand({ role: "section_staff", userSectionId: "sec-bbq", demandSectionId: "sec-bbq" }),
    true,
  );
  assert.equal(
    canRedemandDemand({ role: "section_staff", userSectionId: "sec-bbq", demandSectionId: "sec-tandoor" }),
    false,
  );
  assert.equal(
    canRedemandDemand({ role: "section_staff", userSectionId: null, demandSectionId: "sec-bbq" }),
    false,
  );
});

test("redemand permission: everyone else is refused (fail closed)", () => {
  // The accountant never creates demands (078) and does not start here.
  assert.equal(
    canRedemandDemand({ role: "accountant", userSectionId: null, demandSectionId: "sec-bbq" }),
    false,
  );
  // No section assignment, no manager/purchaser role → no.
  assert.equal(
    canRedemandDemand({ role: "cashier", userSectionId: null, demandSectionId: "sec-bbq" }),
    false,
  );
  assert.equal(
    canRedemandDemand({ role: null, userSectionId: null, demandSectionId: "sec-bbq" }),
    false,
  );
  // The member branch mirrors the demand-create contract exactly:
  // ANY signed-in user whose assigned section IS the demand's
  // section may raise for it (that is how demand creation itself
  // has always resolved — the route has no role list either).
  assert.equal(
    canRedemandDemand({ role: "waiter", userSectionId: "sec-bbq", demandSectionId: "sec-bbq" }),
    true,
  );
});

test("member view (081): qty_shortfall rides the allowlist, money never does", () => {
  const line = memberDemandLine({
    id: "line-1",
    ingredient_id: ING_A,
    ingredient_name: "Chicken Boneless",
    unit: "kg",
    base_unit: "g",
    qty_requested: 10000,
    qty_approved: null,
    qty_final: 10000,
    removed: false,
    urgency: "normal",
    qty_received: 8000,
    qty_shortfall: 2000,
    purchase_unit_label: null,
    purchase_unit_qty: null,
    supplier_id: null,
    supplier_name: null,
  });
  assert.equal(line.qty_shortfall, 2000);
  assert.equal("unit_cost_paisa" in line, false);
});
