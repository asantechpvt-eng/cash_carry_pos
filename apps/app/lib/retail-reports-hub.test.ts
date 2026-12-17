// Unit tests for the Retail Reports hub catalog
// (lib/retail-reports-hub.ts): catalog integrity (unique ids, every
// group non-empty, Candela's exact A-suite titles), role visibility
// (mirrors the server gates), and search filtering.
// Run: node --test lib/retail-reports-hub.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REPORT_GROUPS,
  allReports,
  findReport,
  defaultClosedGroups,
  isReportGroupOpen,
  reportVisibleToRole,
  searchReportGroups,
  toggleReportGroup,
  visibleReportGroups,
} from "./retail-reports-hub.ts";

test("catalog: ids are unique and URL-safe", () => {
  const ids = allReports().map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, "duplicate report id");
  for (const id of ids) {
    assert.match(id, /^[a-z0-9-]+$/, `id ${id} must be a safe ?report= value`);
  }
});

test("catalog: every group is non-empty and every report has a description", () => {
  for (const g of REPORT_GROUPS) {
    assert.ok(g.reports.length > 0, `group ${g.title} is empty`);
    for (const r of g.reports) {
      assert.ok(r.title.length > 0, `${r.id} has no title`);
      assert.ok(r.description.length > 0, `${r.id} has no description`);
      assert.ok(r.roles.length > 0, `${r.id} has no roles`);
    }
  }
});

test("catalog: Candela's exact A-suite titles are carried verbatim", () => {
  const titles = allReports().map((r) => r.title);
  for (const label of [
    "Ageing Receivable Report (A-25)",
    "Shop Income Statement Report (A-01)",
    "Net Inventory Worth Report (A-02)",
    "Receivable and Payable Report (A-05)",
    "Date Wise Supplier Payments Report (A-10)",
    "Date Wise Customer Receipt/Payment Report (A-09)",
    "Supplier Payables by Branch",
    "Bank Deposit Summary Report (A-21)",
    "Day Wise Bank Summary Report (A-27)",
    "Day wise Credit Card Banks Report (A-22)",
    "Daily Cash Position Report (A-23)",
    "Shop Accounting Transaction / Expense Report (A-06)",
    "Product Profit / Margin (G)",
    "Customer Sales / Visit Analysis (H)",
    "Sales by Salesperson (C-11)",
    "Audit Trail (B)",
  ]) {
    assert.ok(titles.includes(label), `catalog must carry "${label}"`);
  }
  assert.ok(!titles.some((t) => t.includes("A-05b")), "no invented A-codes");
  assert.ok(
    !titles.some((t) => /receivable & payable/i.test(t)),
    "no '&' form of the A-05 name",
  );
});

test("findReport resolves real ids and rejects junk", () => {
  assert.equal(findReport("stock-health")?.title, "Stock Health");
  assert.equal(findReport("income-statement")?.title, "Shop Income Statement Report (A-01)");
  assert.equal(findReport("nope"), undefined);
  assert.equal(findReport(""), undefined);
  assert.equal(findReport(null), undefined);
  assert.equal(findReport(undefined), undefined);
});

test("role visibility mirrors the server gates", () => {
  const ledgers = findReport("customer-ledgers")!;
  const ageing = findReport("customer-ageing")!;
  // /api/retail/credit allows cashier; /api/retail/reports/* does not.
  assert.equal(reportVisibleToRole(ledgers, "cashier"), true);
  assert.equal(reportVisibleToRole(ageing, "cashier"), true);
  assert.equal(reportVisibleToRole(ageing, "counter"), true);
  assert.equal(reportVisibleToRole(ageing, "accountant"), true);
  assert.equal(reportVisibleToRole(ageing, "owner"), true);
  assert.equal(reportVisibleToRole(ageing, "supervisor"), true);
  // Unknown role (still loading) hides nothing — APIs keep the gate.
  assert.equal(reportVisibleToRole(ageing, null), true);
  assert.equal(reportVisibleToRole(ageing, undefined), true);
});

test("visibleReportGroups: tick governs, counter/accountant catalog role-block nahi (Dec 17)", () => {
  // ReportsApp list ko report:* tick se filter karta hai; hub
  // role list counter ko khali nahi dikhayegi.
  const ownerIds = visibleReportGroups("owner").flatMap((g) => g.reports.map((r) => r.id));
  for (const role of ["cashier", "counter", "accountant"]) {
    const ids = visibleReportGroups(role).flatMap((g) => g.reports.map((r) => r.id));
    assert.deepEqual(ids, ownerIds, role);
  }
});

test("search: empty query returns the full visible catalog", () => {
  assert.deepEqual(searchReportGroups("", "owner"), visibleReportGroups("owner"));
  assert.deepEqual(searchReportGroups("   ", "owner"), visibleReportGroups("owner"));
});

test("search: matches title, description and keywords, case-insensitive", () => {
  const byCode = searchReportGroups("a-01", "owner").flatMap((g) => g.reports.map((r) => r.id));
  assert.deepEqual(byCode, ["income-statement"]);
  // Owner Dec 12, 2026 (Roman Urdu sweep): the ledgers' synonym is
  // "credit" now — "khata"/"udhaar" were removed from the keywords.
  const byCredit = searchReportGroups("CREDIT", "owner").flatMap((g) => g.reports.map((r) => r.id));
  assert.ok(byCredit.includes("customer-ledgers"));
  assert.ok(byCredit.includes("customer-ageing"));
  const byDesc = searchReportGroups("dead stock", "owner").flatMap((g) => g.reports.map((r) => r.id));
  assert.deepEqual(byDesc, ["stock-health"]);
});

test("search: every query word must match (AND), role filter applies first", () => {
  const none = searchReportGroups("bank zzz", "owner");
  assert.deepEqual(none, []);
  const cashier = searchReportGroups("credit", "cashier").flatMap((g) => g.reports.map((r) => r.id));
  assert.ok(cashier.includes("customer-ledgers"));
  assert.ok(cashier.includes("customer-ageing"));
});

test("collapsible groups: every report group starts collapsed (owner Dec 16: Reports ke andar chote groups collapsed)", () => {
  const defaults = defaultClosedGroups();
  for (const g of REPORT_GROUPS) {
    assert.equal(isReportGroupOpen(g.title, defaults, false), false, `${g.title} starts closed`);
    assert.equal(isReportGroupOpen(g.title, defaults, true), true, `${g.title} auto-expands while searching`);
  }
});

test("collapsible groups: toggle closes and reopens", () => {
  const closed = new Set<string>();
  for (const g of REPORT_GROUPS) {
    assert.equal(isReportGroupOpen(g.title, closed, false), true, `${g.title} must start open`);
  }
  const afterClose = toggleReportGroup(closed, "C — Sales Reports");
  assert.equal(isReportGroupOpen("C — Sales Reports", afterClose, false), false);
  assert.equal(isReportGroupOpen("A — Account Reports", afterClose, false), true, "other groups untouched");
  const afterReopen = toggleReportGroup(afterClose, "C — Sales Reports");
  assert.equal(isReportGroupOpen("C — Sales Reports", afterReopen, false), true);
  // The input set is never mutated.
  assert.equal(closed.size, 0);
});

test("catalog: every group carries a plain description line", () => {
  for (const g of REPORT_GROUPS) {
    assert.ok(g.description.length > 0, `group ${g.title} has no description`);
  }
  // The mappers carry it through to the hub render.
  for (const g of visibleReportGroups("owner")) {
    assert.ok(g.description.length > 0, `visible group ${g.title} lost its description`);
  }
});

test("catalog: Return Items Report is in Sales and searchable as 'return'", () => {
  const entry = findReport("return-items");
  assert.equal(entry?.title, "Return Items Report");
  const sales = REPORT_GROUPS.find((g) => g.title === "C — Sales Reports");
  assert.ok(sales?.reports.some((r) => r.id === "return-items"), "return-items must sit in C — Sales Reports");
  const found = searchReportGroups("return", "owner").flatMap((g) => g.reports.map((r) => r.id));
  assert.ok(found.includes("return-items"), "searching 'return' must find the Return Items Report");
  // Owner Dec 12, 2026 (Roman Urdu sweep): "wapas" is gone from the
  // keywords — searching it must find nothing now.
  const wapas = searchReportGroups("wapas", "owner").flatMap((g) => g.reports.map((r) => r.id));
  assert.deepEqual(wapas, [], "searching 'wapas' must find nothing after the Roman Urdu sweep");
});

test("collapsible groups: searching auto-expands every matching group", () => {
  const closed = new Set<string>(["C — Sales Reports", "A — Account Reports"]);
  assert.equal(isReportGroupOpen("C — Sales Reports", closed, true), true, "search overrides closed state");
  assert.equal(isReportGroupOpen("A — Account Reports", closed, true), true);
  // Clearing the search restores the reader's closed state.
  assert.equal(isReportGroupOpen("C — Sales Reports", closed, false), false);
});
