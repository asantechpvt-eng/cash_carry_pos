// Payable everywhere (Nov 24 2026) — the word "Payable" on the
// counter header (Classic + Cards), the dashboard card and the
// Suppliers page, all showing ONE figure: the A-05 total
// outstanding supplier payable. Candela naming sweep in the same
// train: report names use Candela's exact words, and no new A-code
// is invented (the per-branch section is a subsection of A-05).
//
// The tie is pinned against a REAL store run, not a marker: the
// shared fixture below drives fetchTotalPayablePaisa,
// fetchReceivablePayable (A-05) and fetchPerBranchSupplierPayables
// (consolidated) and all three must agree to the paisa. Fixture
// (paisa, adapted from the 177 per-branch test): Ali Traders +
// Bilal Super Store, Main + Branch 2.
//   Consolidated: Ali 175000 + Bilal 35000 = 210000.
//   (Ali: GRNs 150000 + 80000, opening +5000, payments −20000,
//    returns −30000 −10000. Bilal: GRN 50000, legacy payment
//    −10000, legacy return −5000.)
// A negative per-supplier balance nets (signed sum, exactly as
// A-05 does) — it is NOT clamped to zero per supplier.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { PoolClient } from "pg";
import {
  fetchPerBranchSupplierPayables,
  fetchTotalPayablePaisa,
} from "./retail-supplier-ledger-store.ts";
import { fetchReceivablePayable } from "./retail-reports-a-suite-store.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const MAIN = "11111111-1111-4111-8111-111111111111";
const BR2 = "22222222-2222-4222-8222-222222222222";
const ALI = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BILAL = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ZED = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

type Row = Record<string, unknown>;

class FakeDb {
  branches: Row[] = [
    { id: MAIN, name: "Main Branch", is_active: true },
    { id: BR2, name: "Branch 2", is_active: true },
  ];
  suppliers: Row[] = [
    { id: ALI, name: "Ali Traders", phone: "03001111111", address: "", contact_name: "", email: "", is_active: true },
    { id: BILAL, name: "Bilal Super Store", phone: "03002222222", address: "", contact_name: "", email: "", is_active: true },
  ];
  supplierTx: Row[] = [
    { id: "tx-ali-pay", supplier_id: ALI, kind: "payment", amount_paisa: -20000, branch_id: MAIN, note: "Payment by Cash", created_at: "2026-11-09T10:00:00" },
    { id: "tx-ali-open-br2", supplier_id: ALI, kind: "opening", amount_paisa: 5000, branch_id: BR2, note: "Opening", created_at: "2026-11-08T09:00:00" },
    { id: "tx-bilal-pay", supplier_id: BILAL, kind: "payment", amount_paisa: -10000, branch_id: null, note: "Payment by Cash", created_at: "2026-11-09T09:00:00" },
  ];
  grns: Row[] = [
    { id: "grn-ali-main", supplier_id: ALI, supplier_name: "Ali Traders", total_cost_paisa: 150000, branch_id: MAIN, received_at: "2026-11-07T09:00:00", created_at: "2026-11-07T09:00:00", grn_no: "GRN-1", status: "received" },
    { id: "grn-ali-br2", supplier_id: ALI, supplier_name: "Ali Traders", total_cost_paisa: 80000, branch_id: BR2, received_at: "2026-11-07T09:00:00", created_at: "2026-11-07T09:00:00", grn_no: "GRN-2", status: "received" },
    { id: "grn-bilal-null", supplier_id: BILAL, supplier_name: "Bilal Super Store", total_cost_paisa: 50000, branch_id: null, received_at: "2026-11-07T09:00:00", created_at: "2026-11-07T09:00:00", grn_no: "GRN-3", status: "received" },
  ];
  returns: Row[] = [
    { id: "rtv-ali-br2", supplier_id: ALI, supplier_name: "Ali Traders", total_claim_paisa: 30000, branch_id: BR2, sent_at: "2026-11-08T10:00:00", created_at: "2026-11-08T10:00:00", return_no: "RTV-1", status: "sent" },
    { id: "rtv-ali-null", supplier_id: ALI, supplier_name: "Ali Traders", total_claim_paisa: 10000, branch_id: null, sent_at: "2026-11-08T11:00:00", created_at: "2026-11-08T11:00:00", return_no: "RTV-2", status: "sent" },
    { id: "rtv-bilal-null", supplier_id: BILAL, supplier_name: "Bilal Super Store", total_claim_paisa: 5000, branch_id: null, sent_at: "2026-11-08T12:00:00", created_at: "2026-11-08T12:00:00", return_no: "RTV-3", status: "sent" },
  ];
  returnLines: Row[] = [
    { return_id: "rtv-ali-null", batch_id: "batch-main-1", batch_branch_id: MAIN },
  ];
  customers: Row[] = [
    { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", name: "Bilal Kiryana", phone: "03004445556", customer_type: "retail", credit_limit_paisa: 5000000, is_active: true, merged_into_id: null },
  ];

  asClient(): PoolClient {
    return this as unknown as PoolClient;
  }
  private q(rows: Row[]) {
    return Promise.resolve({ rows, rowCount: rows.length });
  }
  async query(text: string, params?: unknown[]) {
    const s = String(text);
    const p = (params ?? []) as unknown[];
    if (s.includes("FROM retail_purchase_return_lines")) {
      return this.q(this.returnLines.map((r) => ({ ...r })));
    }
    if (s.includes("FROM supplier_transactions")) {
      const scoped = p.length === 1 ? (p[0] as string | null) : null;
      const rows = this.supplierTx.filter(
        (t) => scoped === null || t.branch_id === scoped,
      );
      return this.q(
        rows.map((t) => ({
          ...t,
          ref: `TX-${(t.id as string).slice(0, 8)}`,
        })),
      );
    }
    if (s.includes("FROM retail_grns")) {
      return this.q(
        this.grns
          .filter((g) => g.status === "received")
          .map((g) => ({
            supplier_id: g.supplier_id,
            supplier_name: g.supplier_name,
            total_cost_paisa: g.total_cost_paisa,
            branch_id: g.branch_id,
            at: (g.received_at as string | null) ?? (g.created_at as string),
            grn_no: g.grn_no,
            id: g.id,
          })),
      );
    }
    if (s.includes("FROM retail_purchase_returns")) {
      return this.q(
        this.returns
          .filter((r) => r.status === "sent")
          .map((r) => ({
            supplier_id: r.supplier_id,
            supplier_name: r.supplier_name,
            total_claim_paisa: r.total_claim_paisa,
            branch_id: r.branch_id,
            at: (r.sent_at as string | null) ?? (r.created_at as string),
            return_no: r.return_no,
            id: r.id,
          })),
      );
    }
    if (s.includes("FROM branches WHERE id = $1 AND is_active = true")) {
      const br = this.branches.find((b) => b.id === p[0] && b.is_active === true);
      return this.q(br ? [{ id: br.id }] : []);
    }
    if (s.includes("FROM branches") && s.includes("WHERE is_active = true")) {
      return this.q(this.branches.map((b) => ({ id: b.id, name: b.name })));
    }
    if (s.includes("FROM branches") && s.includes("LIMIT 1")) {
      return this.q([{ id: MAIN }]);
    }
    if (s.includes("FROM suppliers") && s.includes("WHERE id = $1 AND is_active = true")) {
      const sup = this.suppliers.find((x) => x.id === p[0] && x.is_active === true);
      return this.q(sup ? [{ ...sup }] : []);
    }
    if (s.includes("FROM suppliers") && s.includes("WHERE is_active = true")) {
      return this.q(
        this.suppliers
          .filter((x) => x.is_active === true)
          .sort((a, b) => ((a.name as string) < (b.name as string) ? -1 : 1))
          .map((x) => ({ ...x })),
      );
    }
    if (s.includes("FROM customers")) {
      return this.q(this.customers.map((c) => ({ ...c })));
    }
    if (s.includes("FROM credit_transactions")) {
      return this.q([]);
    }
    throw new Error(`FakeDb: unexpected query: ${s.slice(0, 120)}`);
  }
}

test("payable total: fetchTotalPayablePaisa is the signed A-05 total (210000 on the fixture)", async () => {
  const db = new FakeDb();
  assert.equal(await fetchTotalPayablePaisa(db.asClient()), 210000);
});

test("payable total: the helper ties exactly to A-05 payable_paisa on the same fixture", async () => {
  const db = new FakeDb();
  const a05 = await fetchReceivablePayable(db.asClient(), "2026-11-01", "2026-11-30");
  assert.equal(a05.payable_paisa, 210000);
  assert.equal(await fetchTotalPayablePaisa(db.asClient()), a05.payable_paisa);
});

test("payable total: the helper ties exactly to the per-branch consolidated total", async () => {
  const db = new FakeDb();
  const perBranch = await fetchPerBranchSupplierPayables(db.asClient());
  assert.equal(perBranch.consolidated_total_paisa, 210000);
  assert.equal(await fetchTotalPayablePaisa(db.asClient()), perBranch.consolidated_total_paisa);
});

test("payable total: a negative supplier balance nets (signed sum, never clamped per supplier)", async () => {
  const db = new FakeDb();
  db.suppliers.push({ id: ZED, name: "Zed Traders", phone: "", address: "", contact_name: "", email: "", is_active: true });
  db.supplierTx.push({ id: "tx-zed-credit", supplier_id: ZED, kind: "opening", amount_paisa: -7000, branch_id: null, note: "Credit note", created_at: "2026-11-09T11:00:00" });
  assert.equal(await fetchTotalPayablePaisa(db.asClient()), 203000);
});

// ---------------------------------------------------------------------------
// Source pins — the word "Payable" where the owner asked for it, and
// Candela's exact report names where this train touched a label.
// ---------------------------------------------------------------------------

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");
const counterRoute = read("../app/api/retail/counter/route.ts");
const dashboardRoute = read("../app/api/retail/dashboard/route.ts");
const dashboardApp = read("../app/retail/dashboard/DashboardApp.tsx");
const suppliersApp = read("../app/retail/suppliers/SuppliersApp.tsx");
const reportsApp = read("../app/retail/reports/ReportsApp.tsx");
const retailExport = read("../lib/retail-export.ts");
const customerLedger = read("../app/retail/ledgers/customers/CustomerLedgerApp.tsx");
const supplierLedger = read("../app/retail/ledgers/suppliers/SupplierLedgerApp.tsx");

test("payable counter: the counter load does NOT scan all-time payable (speed Dec 18)", () => {
  // Owner Dec 18 speed audit: payable_paisa ran an all-time
  // supplier-ledger scan on every counter load and no consumer
  // read it (header shows Prev. Bal only, Dec 2). Removed from
  // the counter payload; dashboard / day-close / A-05 keep the
  // shared helper and the exact figure (pinned above).
  assert.ok(
    !counterRoute.includes("fetchTotalPayablePaisa(client)"),
    "GET /api/retail/counter must not run the all-time payable scan",
  );
});

test("payable counter: header shows ONE figure, Prev. Bal (Dec 2)", () => {
  // Owner order Dec 2: the Nov 30 Receivable + Payable pair
  // showed the attached customer's outstanding twice and
  // confused ("dono price same ki vja sy confusion arahi h").
  // Candela-style, the header now shows ONE figure: "Prev. Bal"
  // = the attached customer's outstanding khata balance (Rs 0
  // for a Walking Customer). No supplier figure on the counter
  // header; the A-05 report (pinned above) is untouched.
  assert.ok(
    counterApp.includes("Prev. Bal {formatPaisa(selectedCustomer.khata_balance_paisa ?? 0)}"),
    "Cards customer box must show the attached customer's Prev. Bal",
  );
  assert.ok(
    counterApp.includes("Prev. Bal {formatPaisa(0)}"),
    "Cards no-customer state must show Prev. Bal Rs 0",
  );
  assert.ok(
    !counterApp.includes("Receivable {formatPaisa("),
    "Cards header must no longer render a Receivable figure",
  );
  assert.ok(
    !counterApp.includes("Payable {formatPaisa("),
    "Cards header must no longer render a Payable figure",
  );
  assert.ok(
    !counterApp.includes("supplierPayablePaisa"),
    "CounterApp must not build a supplier-payable header figure",
  );
});

test("payable counter: Classic header strip shows Prev. Bal after Credit Limit, always", () => {
  // Dec 2: ONE balance figure on the strip — "Prev. Bal" reads
  // the attached customer's khata balance (prevBalPaisa), Rs 0
  // walking. The Receivable + Payable labels are gone.
  assert.ok(
    classic.includes('<span className="text-muted">Prev. Bal</span>'),
    "Classic header strip must carry a Prev. Bal field",
  );
  assert.ok(
    !classic.includes('<span className="text-muted">Receivable</span>'),
    "Classic header strip must no longer carry a Receivable field",
  );
  assert.ok(
    !classic.includes('<span className="text-muted">Payable</span>'),
    "Classic header strip must no longer carry a Payable field",
  );
  assert.ok(
    classic.indexOf("Prev. Bal") > classic.indexOf("Credit Limit"),
    "Prev. Bal must sit after Credit Limit in the header strip",
  );
  assert.ok(
    classic.includes("const prevBalPaisa = selectedCustomer?.khata_balance_paisa ?? 0;"),
    "Prev. Bal reads the attached customer's khata balance, 0 walking",
  );
  assert.equal(
    classic.split("{formatPaisa(prevBalPaisa)}").length - 1,
    1,
    "prevBalPaisa renders exactly once — the single Prev. Bal figure",
  );
  assert.ok(
    !classic.includes("supplierPayablePaisa"),
    "ClassicCounterView must not build a supplier-payable header figure",
  );
});

test("payable dashboard: the dashboard card is labelled Payable and uses the shared helper", () => {
  assert.ok(
    dashboardApp.includes('label="Payable"'),
    "dashboard must have a StatCard labelled Payable",
  );
  assert.ok(
    !dashboardApp.includes("Suppliers Balance To Give"),
    "the old 'Suppliers Balance To Give' label must be gone",
  );
  assert.ok(
    dashboardRoute.includes("await fetchTotalPayablePaisa(client)"),
    "dashboard route must compute suppliers_to_give_paisa from the shared helper",
  );
  assert.ok(
    dashboardRoute.includes(
      "fetchSupplierLedger(client, null, { branchId: scope.branchId })",
    ),
    "branch-scoped dashboard must sum the same ledger's branch balances",
  );
  assert.ok(
    !dashboardRoute.includes("remainingBalancePaisa > 0"),
    "the old positives-only sum must be gone — it could disagree with A-05",
  );
});

test("payable suppliers: per-supplier Payable column, Total Payable footer, Payable stat", () => {
  assert.ok(
    suppliersApp.includes('label="Payable"'),
    "Suppliers page must have a StatCard labelled Payable",
  );
  assert.ok(
    suppliersApp.includes('<th className={thNumCls}>Payable</th>'),
    "supplier list must have a Payable column",
  );
  assert.ok(
    suppliersApp.includes("<strong>Total Payable</strong>"),
    "supplier list must have a Total Payable footer row",
  );
  assert.ok(
    suppliersApp.includes('title="Ageing Payable Report (A-24)"'),
    "supplier ageing card must use Candela's exact name",
  );
  assert.ok(
    suppliersApp.includes("Payable {formatPaisa(balances.get(`unlinked:${supplierName}`) ?? 0)}"),
    "unlinked GRN names (the ones that hold the money when no supplier record exists) must show their own Payable",
  );
});

test("naming: report labels use Candela's exact words (no '&', no invented A-codes)", () => {
  for (const label of [
    "Ageing Receivable Report (A-25)",
    // (181, Candela combined) The screenshot proves A-01/A-02 carry
    // "Report" — the audit rows that drop it are a transcription
    // error. The payable train's no-"Report" expectation was wrong.
    "Shop Income Statement Report (A-01)",
    "Net Inventory Worth Report (A-02)",
    "Receivable and Payable Report (A-05)",
    "Date Wise Supplier Payments Report (A-10)",
    // (181) A-09 has NO spaces, per the screenshot.
    "Date Wise Customer Receipt/Payment Report (A-09)",
  ]) {
    assert.ok(reportsApp.includes(label), `Reports page must label the report "${label}"`);
  }
  assert.ok(
    reportsApp.includes("Supplier Payables by Branch"),
    "per-branch section must be a subsection of A-05, not a new code",
  );
  assert.ok(!reportsApp.includes("A-05b"), "no A-05b code may appear in the Reports page");
  assert.ok(!reportsApp.includes("Receivable & Payable"), "no '&' form of the A-05 name may remain");
  assert.ok(
    !/receivable & payable/i.test(reportsApp),
    "no '&' form of the A-05 name may remain anywhere, including the page subtitle",
  );
  assert.ok(
    !/receivable &amp;? payable/i.test(reportsApp),
    "no '&' form may hide behind an HTML entity either (the A-05 loading placeholder did)",
  );
  assert.ok(
    retailExport.includes('title: "Date Wise Supplier Payments Report (A-10)"'),
    "supplier-payments export must use Candela's exact name",
  );
  assert.ok(
    retailExport.includes('title: "Supplier Payables by Branch"'),
    "per-branch export must be a subsection of A-05, not a new code",
  );
  // (181) The export titles must carry the same screenshot wording
  // as the screen — the old C6-era titles dropped "Report" and
  // spaced A-09.
  for (const title of [
    'title: "Shop Income Statement Report (A-01)"',
    'title: "Net Inventory Worth Report (A-02)"',
    'title: "Date Wise Customer Receipt/Payment Report (A-09)"',
    'title: "Bank Deposit Summary Report (A-21)"',
    'title: "Credit Card Banks Report (A-22 / A-26)"',
    'title: "Daily Cash Position Report (A-23)"',
    'title: "Day Wise Bank Summary Report (A-27)"',
  ]) {
    assert.ok(retailExport.includes(title), `export title must be ${title}`);
  }
  assert.ok(!retailExport.includes("A-05b"), "no A-05b code may appear in the export titles");
  assert.ok(
    retailExport.includes('["Balances", "Payable", "", input.suppliers_to_give_paisa]'),
    "dashboard export balances row must read Payable",
  );
});

test("naming: ledger pages use the owner names (Dec 15: Customer Ledger / Supplier Ledger)", () => {
  assert.ok(
    customerLedger.includes('title="Customer Ledger (A-03)"'),
    "customer ledger page must be titled Customer Ledger (A-03)",
  );
  // (Dec 15, client feedback) The word "Ledger" must be prominent
  // in the sidebar, page and report — one name, Supplier (never
  // Vendor), so the client can find the ledger at a glance.
  assert.ok(
    supplierLedger.includes('title="Supplier Ledger"'),
    "supplier ledger page must be titled Supplier Ledger",
  );
  assert.ok(
    !supplierLedger.includes("Supplier/Vendor"),
    "supplier ledger page must never read Supplier/Vendor",
  );
});
