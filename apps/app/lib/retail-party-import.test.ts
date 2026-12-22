// Tests for lib/retail-party-import.ts (dashboard #50) — the
// export -> import roundtrip: a file produced by the real export
// tables (lib/retail-export.ts) parses back and plans to the same
// parties / balances, re-importing it changes nothing, and bad
// rows fail in plain English.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import {
  customerLedgerExportTable,
  customersExportTable,
  renderCsv,
  renderXlsx,
  supplierLedgerExportTable,
  suppliersExportTable,
} from "./retail-export.ts";
import {
  existingLedgerEntryImportKey,
  importedLedgerNote,
  parseImportDate,
  parseImportMoneyPaisa,
  parsePartyImportCsv,
  parsePartyImportRows,
  planDirectoryImport,
  planLedgerImport,
} from "./retail-party-import.ts";

/** Read an .xlsx buffer the way the import route does. */
function xlsxRows(buffer: Buffer): unknown[][] {
  const wb = XLSX.read(buffer, { type: "buffer", cellDates: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(ws, {
    header: 1,
    defval: "",
    raw: true,
  }) as unknown[][];
}

const TODAY = "2026-12-22";

// ---------------------------------------------------------------------------
// Directory roundtrip
// ---------------------------------------------------------------------------

test("customers export CSV re-imports: fields, opening = Outstanding incl. advance", () => {
  const csv = renderCsv(
    customersExportTable([
      {
        name: "Bilal Kiryana Store",
        phone: "03004445556",
        phone2: "03214445556",
        email: "bilal@example.com",
        address: "Main Bazaar, Hasilpur",
        group_name: "Wholesale",
        customer_type_name: "Gold",
        customer_type: "wholesale",
        credit_limit_paisa: 5000000,
        outstanding_paisa: 1254000,
        over_limit: false,
        card_no: "CARD-7",
        added_on: "2026-11-01",
      },
      {
        name: "Advance Ahmed",
        phone: "",
        phone2: null,
        email: null,
        address: null,
        group_name: null,
        customer_type_name: null,
        customer_type: "retail",
        credit_limit_paisa: 0,
        outstanding_paisa: -25000,
        over_limit: false,
        card_no: null,
        added_on: "2026-11-02",
      },
    ]),
  );
  const parsed = parsePartyImportCsv("customers", csv, { today: TODAY });
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows.length, 2);
  const [bilal, ahmed] = parsed.rows;
  assert.equal(bilal.name, "Bilal Kiryana Store");
  assert.equal(bilal.phoneNormalized, "923004445556");
  assert.equal(bilal.phone2, "03214445556");
  assert.equal(bilal.groupName, "Wholesale");
  assert.equal(bilal.customerTypeName, "Gold");
  assert.equal(bilal.rateType, "wholesale");
  assert.equal(bilal.creditLimitPaisa, 5000000);
  assert.equal(bilal.balancePaisa, 1254000);
  assert.equal(bilal.cardNo, "CARD-7");
  assert.equal(ahmed.balancePaisa, -25000);

  const plan = planDirectoryImport("customers", parsed.rows, [], "skip", {
    knownCustomerTypeNames: new Set(["Gold"]),
  });
  assert.equal(plan.counts.create, 2);
  // Opening entries make each new balance exact — advance included.
  assert.equal(plan.items[0].openingPaisa, 1254000);
  assert.equal(plan.items[1].openingPaisa, -25000);
  assert.equal(plan.counts.openingTotalPaisa, 1229000);
});

test("suppliers export Excel re-imports past the heading block", async () => {
  const table = suppliersExportTable([
    {
      name: "Ali Traders",
      contact_name: "Ali",
      phone: "03001112223",
      email: null,
      address: "Industrial Estate",
      payable_paisa: 3440000,
      added_on: "2026-10-05",
    },
    {
      name: "Settled Supplier",
      contact_name: null,
      phone: null,
      email: null,
      address: null,
      payable_paisa: 0,
      added_on: "2026-10-06",
    },
  ]);
  table.shopName = "Alkareem Cash and Carry";
  const parsed = parsePartyImportRows(
    "suppliers",
    xlsxRows(await renderXlsx(table)),
    { today: TODAY },
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].name, "Ali Traders");
  assert.equal(parsed.rows[0].contactName, "Ali");
  assert.equal(parsed.rows[0].balancePaisa, 3440000);
  const plan = planDirectoryImport("suppliers", parsed.rows, [], "skip");
  assert.equal(plan.counts.create, 2);
  assert.equal(plan.items[0].openingPaisa, 3440000);
  assert.equal(plan.items[1].openingPaisa, 0);
});

test("builder directory headings also parse (Type = rate type, Purchased/Paid ignored)", () => {
  const parsed = parsePartyImportCsv(
    "customers",
    "Customer,Phone,Type,Salesman,Credit Limit (Rs),Outstanding (Rs),Last Purchase,Last Payment\r\n" +
      "Bilal,03004445556,wholesale,,1000.00,250.50,,\r\n",
    { today: TODAY },
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].rateType, "wholesale");
  assert.equal(parsed.rows[0].balancePaisa, 25050);

  const sup = parsePartyImportCsv(
    "suppliers",
    "Supplier,Phone,Contact,Purchased (Rs),Paid (Rs),Payable (Rs)\r\n" +
      "Ali Traders,03001112223,Ali,5000.00,1500.00,3500.00\r\n",
    { today: TODAY },
  );
  assert.deepEqual(sup.errors, []);
  assert.equal(sup.rows[0].balancePaisa, 350000);
});

test("directory duplicate: phone match wins, balance never applied, skip vs update", () => {
  const parsed = parsePartyImportCsv(
    "customers",
    "Customer,Phone,Outstanding (Rs)\r\n" +
      "Bilal Renamed,+92 300 4445556,999.00\r\n" +
      "New Person,03009998887,100.00\r\n" +
      "new person,03009998887,100.00\r\n",
    { today: TODAY },
  );
  assert.deepEqual(parsed.errors, []);
  const existing = [
    { id: "c1", name: "Bilal Kiryana Store", phone: "03004445556", phoneNormalized: "923004445556" },
  ];
  const skip = planDirectoryImport("customers", parsed.rows, existing, "skip");
  assert.equal(skip.items[0].action, "skip-duplicate");
  assert.equal(skip.items[0].existingId, "c1");
  assert.equal(skip.items[0].openingPaisa, 0);
  assert.equal(skip.items[0].balanceSkippedPaisa, 99900);
  assert.equal(skip.items[1].action, "create");
  // Same party twice in one file: the second row is a duplicate of
  // the first, never a second create.
  assert.equal(skip.items[2].action, "skip-duplicate");
  assert.equal(skip.items[2].existingId, "new:3");
  assert.equal(skip.counts.create, 1);
  assert.equal(skip.counts.duplicate, 2);
  assert.equal(skip.counts.balanceSkippedCount, 2);

  const update = planDirectoryImport("customers", parsed.rows, existing, "update");
  assert.equal(update.items[0].action, "update");
  assert.equal(update.items[0].balanceSkippedPaisa, 99900);
  assert.equal(update.counts.update, 2);
});

test("directory errors are plain English; card held by another blocks the row", () => {
  const parsed = parsePartyImportCsv(
    "customers",
    "Customer,Phone,Outstanding (Rs),Card No.\r\n" +
      ",03001112223,10.00,\r\n" +
      "Bad Phone,123,10.00,\r\n" +
      "Bad Money,03001112224,10.999,\r\n" +
      "Card Thief,03001112225,10.00,CARD-7\r\n" +
      "Type Missing,03001112226,0.00,\r\n",
    { today: TODAY },
  );
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.errors.length, 3);
  assert.match(parsed.errors[0].message, /name is missing/);
  assert.match(parsed.errors[1].message, /does not look like a valid phone/);
  assert.match(parsed.errors[2].message, /more than 2 decimal places/);

  const plan = planDirectoryImport(
    "customers",
    parsed.rows,
    [{ id: "c9", name: "Card Owner", phone: null, cardNo: "CARD-7" }],
    "skip",
  );
  assert.equal(plan.items[0].action, "error");
  assert.match(plan.items[0].message ?? "", /already belongs to Card Owner/);
  assert.equal(plan.items[1].action, "create");
});

test("unknown customer type warns, does not block", () => {
  const parsed = parsePartyImportCsv(
    "customers",
    "Customer,Phone,Customer Type\r\nBilal,03004445556,Platinum\r\n",
    { today: TODAY },
  );
  const plan = planDirectoryImport("customers", parsed.rows, [], "skip", {
    knownCustomerTypeNames: new Set(["Gold"]),
  });
  assert.equal(plan.items[0].action, "create");
  assert.match(plan.items[0].warnings[0], /does not exist here/);
});

// ---------------------------------------------------------------------------
// Ledger roundtrip + signs
// ---------------------------------------------------------------------------

function customerLedgerCsv(): string {
  // Newest first, as fetchCustomerLedger returns.
  return renderCsv(
    customerLedgerExportTable(
      { name: "Bilal Kiryana Store", phone: "03004445556" },
      {
        totalBilledPaisa: 1254000,
        salesPendingPaisa: 54000,
        manualPendingPaisa: 1200000,
        manualPaidPaisa: 0,
        remainingBalancePaisa: 1254000,
      },
      [
        {
          created_at: "2026-11-18T10:00:00Z",
          kind: "credit_sale",
          label: "Credit Sale",
          pay_mode: "Credit",
          ref: "AB12CD34",
          description: "",
          amount_paisa: 54000,
          balance_after_paisa: 1254000,
        },
        {
          created_at: "2026-11-10T10:00:00Z",
          kind: "payment",
          label: "Payment",
          pay_mode: "Cash",
          ref: "",
          description: "Cash received",
          amount_paisa: -200000,
          balance_after_paisa: 1200000,
        },
        {
          created_at: "2026-10-18T10:00:00Z",
          kind: "opening",
          label: "Opening Balance",
          pay_mode: "—",
          ref: "",
          description: "Opening balance",
          amount_paisa: 1400000,
          balance_after_paisa: 1400000,
        },
      ],
      "All Time",
    ),
  );
}

test("customer ledger export re-imports: Debit raises receivable, balance ties exactly", () => {
  const parsed = parsePartyImportCsv("customer-ledger", customerLedgerCsv(), {
    today: TODAY,
  });
  assert.deepEqual(parsed.errors, []);
  // Totals row is not an entry; CSV carries no party.
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.headingParty, null);
  // Oldest first, as exported.
  assert.deepEqual(
    parsed.rows.map((r) => [r.date, r.debitPaisa, r.creditPaisa, r.signedPaisa]),
    [
      ["2026-10-18", 1400000, 0, 1400000],
      ["2026-11-10", 0, 200000, -200000],
      ["2026-11-18", 54000, 0, 54000],
    ],
  );
  const plan = planLedgerImport(
    parsed.rows.map((row) => ({ row, partyKey: "fresh" })),
    new Map(),
  );
  assert.equal(plan.counts.import, 3);
  // Fresh party balance = export final balance, to the paisa.
  assert.equal(plan.counts.netSignedPaisa, 1254000);
});

test("re-importing a customer's own ledger export into the same party skips everything", () => {
  const parsed = parsePartyImportCsv("customer-ledger", customerLedgerCsv(), {
    today: TODAY,
  });
  // The original entries, keyed by their exported form.
  const originals = [
    { date: "2026-10-18", kind: "opening", signedPaisa: 1400000, note: "Opening balance", ref: "" },
    { date: "2026-11-10", kind: "payment", signedPaisa: -200000, note: "Cash received", ref: "" },
    { date: "2026-11-18", kind: "credit_sale", signedPaisa: 54000, note: null, ref: "AB12CD34" },
  ];
  const counts = new Map<string, number>();
  for (const e of originals) {
    const key = existingLedgerEntryImportKey({
      partyKind: "customer",
      partyKey: "c1",
      ...e,
    });
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const plan = planLedgerImport(
    parsed.rows.map((row) => ({ row, partyKey: "c1" })),
    counts,
  );
  assert.equal(plan.counts.import, 0);
  assert.equal(plan.counts.duplicate, 3);
  assert.equal(plan.counts.netSignedPaisa, 0);
});

test("supplier ledger Excel: heading party read back, Credit raises payable, ties + idempotent", async () => {
  const table = supplierLedgerExportTable(
    { name: "Ali Traders", phone: "03001112223" },
    {
      totalBilledPaisa: 500000,
      salesPendingPaisa: 500000,
      manualPendingPaisa: 0,
      manualPaidPaisa: 150000,
      remainingBalancePaisa: 350000,
    },
    [
      {
        created_at: "2026-11-20T10:00:00Z",
        kind: "payment",
        label: "Payment",
        pay_mode: "Cash",
        ref: "TX-1234abcd",
        description: "Paid cash",
        amount_paisa: -150000,
        balance_after_paisa: 350000,
      },
      {
        created_at: "2026-11-15T10:00:00Z",
        kind: "purchase",
        label: "Purchase (GRN)",
        pay_mode: "Credit",
        ref: "GRN-42",
        description: "",
        amount_paisa: 500000,
        balance_after_paisa: 500000,
      },
    ],
    "All Time",
  );
  table.shopName = "Alkareem Cash and Carry";
  const parsed = parsePartyImportRows(
    "supplier-ledger",
    xlsxRows(await renderXlsx(table)),
    { today: TODAY },
  );
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.headingParty, {
    name: "Ali Traders",
    phone: "03001112223",
  });
  assert.equal(parsed.rows.length, 2);
  // Purchase = Credit (payable up, stored +), payment = Debit
  // (payable down, stored −).
  assert.deepEqual(
    parsed.rows.map((r) => [r.date, r.debitPaisa, r.creditPaisa, r.signedPaisa, r.ref]),
    [
      ["2026-11-15", 0, 500000, 500000, "GRN-42"],
      ["2026-11-20", 150000, 0, -150000, "TX-1234abcd"],
    ],
  );
  const fresh = planLedgerImport(
    parsed.rows.map((row) => ({ row, partyKey: "fresh" })),
    new Map(),
  );
  assert.equal(fresh.counts.netSignedPaisa, 350000);

  // Same file again, after the first import wrote adjustment
  // entries with imported notes: all duplicates.
  const counts = new Map<string, number>();
  for (const row of parsed.rows) {
    const key = existingLedgerEntryImportKey({
      partyKind: "supplier",
      partyKey: "s1",
      date: row.date,
      kind: "adjustment",
      signedPaisa: row.signedPaisa,
      note: importedLedgerNote(row),
      ref: "TX-9999ffff",
    });
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const again = planLedgerImport(
    parsed.rows.map((row) => ({ row, partyKey: "s1" })),
    counts,
  );
  assert.equal(again.counts.import, 0);
  assert.equal(again.counts.duplicate, 2);
});

test("imported entry re-exported (note as Description) still reads as duplicate", () => {
  // After an import, the entry exports with Description =
  // "Imported: Paid cash — Ref: TX-1234abcd" and a fresh TX ref.
  const parsed = parsePartyImportCsv(
    "supplier-ledger",
    "Date,Type,Pay Mode,Ref #,Description,Debit (Rs),Credit (Rs),Balance — To Pay (Rs),Balance Type\r\n" +
      '"20 Nov 2026, 12:00 pm",Adjustment,—,TX-9999ffff,Imported: Paid cash — Ref: TX-1234abcd,1500.00,0.00,3500.00,To pay\r\n',
    { today: TODAY },
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].description, "Paid cash");
  assert.equal(parsed.rows[0].ref, "TX-1234abcd");
});

test("identical ledger rows are a multiset: two in file, one existing = one imports", () => {
  const parsed = parsePartyImportCsv(
    "customer-ledger",
    "Date,Type,Pay Mode,Ref #,Description,Debit (Rs),Credit (Rs)\r\n" +
      "2026-11-10,Payment,Cash,—,Cash received,0.00,500.00\r\n" +
      "2026-11-10,Payment,Cash,—,Cash received,0.00,500.00\r\n",
    { today: TODAY },
  );
  assert.equal(parsed.rows.length, 2);
  const key = existingLedgerEntryImportKey({
    partyKind: "customer",
    partyKey: "c1",
    date: "2026-11-10",
    kind: "payment",
    signedPaisa: -50000,
    note: "Cash received",
    ref: "",
  });
  const plan = planLedgerImport(
    parsed.rows.map((row) => ({ row, partyKey: "c1" })),
    new Map([[key, 1]]),
  );
  assert.equal(plan.counts.duplicate, 1);
  assert.equal(plan.counts.import, 1);
  assert.equal(plan.counts.netSignedPaisa, -50000);
});

test("ledger row errors: both sides, no amount, bad date, future date, minus sign", () => {
  const parsed = parsePartyImportCsv(
    "customer-ledger",
    "Date,Type,Pay Mode,Ref #,Description,Debit (Rs),Credit (Rs)\r\n" +
      "2026-11-10,Payment,Cash,—,Both,100.00,100.00\r\n" +
      "2026-11-10,Payment,Cash,—,None,0.00,0.00\r\n" +
      "not-a-date,Payment,Cash,—,Bad date,0.00,100.00\r\n" +
      "2027-01-05,Payment,Cash,—,Future,0.00,100.00\r\n" +
      "2026-11-10,Payment,Cash,—,Minus,0.00,-100.00\r\n" +
      "2026-11-10,Payment,Cash,—,Good,0.00,100.00\r\n",
    { today: TODAY },
  );
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.errors.length, 5);
  assert.match(parsed.errors[0].message, /both Debit and Credit have amounts/);
  assert.match(parsed.errors[1].message, /both Debit and Credit are empty/);
  assert.match(parsed.errors[2].message, /could not be read/);
  assert.match(parsed.errors[3].message, /in the future/);
  assert.match(parsed.errors[4].message, /positive amounts/);
});

test("wrong file kind fails with the expected headings, not a crash", () => {
  const parsed = parsePartyImportCsv(
    "suppliers",
    "SKU,Name,Price\r\nA1,Tea,100\r\n",
    { today: TODAY },
  );
  // "Name" alone is not a suppliers heading row (needs 2 known).
  assert.equal(parsed.rows.length, 0);
  assert.match(parsed.errors[0].message, /does not look like a Suppliers export/);
});

// ---------------------------------------------------------------------------
// Money + date cells
// ---------------------------------------------------------------------------

test("money cells: commas, Rs, brackets, Excel numbers; 3dp rejected", () => {
  assert.deepEqual(parseImportMoneyPaisa("1,234.50"), { paisa: 123450 });
  assert.deepEqual(parseImportMoneyPaisa("Rs 1,234"), { paisa: 123400 });
  assert.deepEqual(parseImportMoneyPaisa("(500.25)"), { paisa: -50025 });
  assert.deepEqual(parseImportMoneyPaisa(1234.5), { paisa: 123450 });
  assert.deepEqual(parseImportMoneyPaisa("-0.01"), { paisa: -1 });
  assert.equal(parseImportMoneyPaisa(""), null);
  assert.equal(parseImportMoneyPaisa("—"), null);
  assert.deepEqual(parseImportMoneyPaisa("1.234"), {
    error: "has more than 2 decimal places",
  });
  assert.deepEqual(parseImportMoneyPaisa("abc"), {
    error: "is not a valid amount",
  });
});

test("date cells: export text, ISO, day-first, Excel serial + Date", () => {
  assert.equal(parseImportDate("18 Nov 2026, 3:04 pm"), "2026-11-18");
  assert.equal(parseImportDate("2026-11-18"), "2026-11-18");
  assert.equal(parseImportDate("18/11/2026"), "2026-11-18");
  assert.equal(parseImportDate("11/18/2026"), "2026-11-18");
  assert.equal(parseImportDate("Nov 18, 2026"), "2026-11-18");
  assert.equal(parseImportDate(new Date(Date.UTC(2026, 10, 18))), "2026-11-18");
  assert.equal(parseImportDate(46344), "2026-11-18");
  assert.equal(parseImportDate("31 Feb 2026"), null);
  assert.equal(parseImportDate("hello"), null);
});
