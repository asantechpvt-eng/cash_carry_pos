// Tests for till Expense/Receiving (223, owner Dec 10, 2026):
// counter money in/out must hit the drawer hisaab everywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCashMovementBody } from "./retail-cash-movements.ts";
import { cashYouShouldHavePaisa } from "./retail-day-close-easy.ts";
import {
  parsePaymentMethod,
  paymentMethodAccountCode,
  isDrawerMethod,
} from "./retail-payment-method.ts";
import {
  effectivePermissions,
  legacyPermissionsForRole,
  presetPermissionsForRole,
} from "./retail-permissions-core.ts";

test("parse accepts receiving, rejects a bank on receiving", () => {
  const ok = parseCashMovementBody({
    kind: "receiving",
    businessDate: "2026-12-10",
    counterNo: 1,
    amountPaisa: 50000,
    note: "Owner cash in",
  });
  assert.ok("input" in ok);
  if ("input" in ok) {
    assert.equal(ok.input.kind, "receiving");
    assert.equal(ok.input.amount_paisa, 50000);
    assert.equal(ok.input.bank_id, null);
  }
  const withBank = parseCashMovementBody({
    kind: "receiving",
    businessDate: "2026-12-10",
    amountPaisa: 50000,
    bankId: "123e4567-e89b-12d3-a456-426614174000",
  });
  assert.ok("error" in withBank);
});

test("drawer: cash expense lowers, receiving raises, exact paisa", () => {
  const base = {
    floatPaisa: 100000,
    cashSalePaisa: 500000,
    moneyReceivedPaisa: 0,
    expensesPaisa: 0,
    safeDropsPaisa: 0,
  };
  assert.equal(cashYouShouldHavePaisa(base), 600000);
  // Rs 250 cash expense at the till: expected drops by exactly Rs 250.
  assert.equal(
    cashYouShouldHavePaisa({ ...base, expensesPaisa: 25000 }),
    575000,
  );
  // Rs 500 receiving: expected rises by exactly Rs 500.
  assert.equal(
    cashYouShouldHavePaisa({ ...base, receivingPaisa: 50000 }),
    650000,
  );
  // Both together net exactly.
  assert.equal(
    cashYouShouldHavePaisa({
      ...base,
      expensesPaisa: 25000,
      receivingPaisa: 50000,
    }),
    625000,
  );
});

test("cashier can record till expense/receiving by default", () => {
  assert.ok(legacyPermissionsForRole("cashier").includes("expenses"));
  assert.ok(presetPermissionsForRole("cashier").includes("expenses"));
  assert.ok(effectivePermissions("cashier", []).includes("expenses"));
  // Owner can still untick it for a cashier.
  assert.ok(
    !effectivePermissions("cashier", [
      { permission: "expenses", allowed: false },
    ]).includes("expenses"),
  );
});

test("owner pocket (legacy): old label still parses for old rows, journals to Owner's Equity, never drawer", () => {
  assert.equal(parsePaymentMethod("Owner Pocket"), "owner_pocket");
  assert.equal(parsePaymentMethod("owner_pocket"), "owner_pocket");
  assert.equal(paymentMethodAccountCode("owner_pocket"), "3000");
  assert.equal(isDrawerMethod("owner_pocket"), false);
});

test("owner cash out lowers expected cash exact; receiving parse for owner_cash_out", () => {
  const base = {
    floatPaisa: 0,
    cashSalePaisa: 500000,
    moneyReceivedPaisa: 0,
    expensesPaisa: 0,
    safeDropsPaisa: 0,
  };
  assert.equal(
    cashYouShouldHavePaisa({ ...base, ownerCashOutPaisa: 100000 }),
    400000,
  );
  const ok = parseCashMovementBody({
    kind: "owner_cash_out",
    businessDate: "2026-12-10",
    amountPaisa: 100000,
    note: "Owner took cash",
    partyName: "Kazim Khan",
  });
  assert.ok("input" in ok);
  if ("input" in ok) assert.equal(ok.input.party_name, "Kazim Khan");
});

// (Dec 10, 2026 full-sweep fix) Head Office "Taken By" is
// server-enforced: owner_cash_out with no person name (or a blank
// one) is rejected by the parser — the popup requirement alone
// left a direct-API hole.
test("cash withdrawal Taken By: owner_cash_out without a name is rejected", () => {
  for (const body of [
    { kind: "owner_cash_out", businessDate: "2026-12-10", amountPaisa: 100000 },
    {
      kind: "owner_cash_out",
      businessDate: "2026-12-10",
      amountPaisa: 100000,
      partyName: "   ",
    },
    {
      kind: "owner_cash_out",
      businessDate: "2026-12-10",
      amountPaisa: 100000,
      party_name: "",
    },
  ]) {
    const res = parseCashMovementBody(body);
    assert.ok("error" in res, JSON.stringify(body));
    if ("error" in res) assert.match(res.error, /Head Office account/);
  }
  // Receiving without a name stays allowed (optional for non-ACC
  // types; ACC receiving is enforced in the store).
  const receiving = parseCashMovementBody({
    kind: "receiving",
    businessDate: "2026-12-10",
    amountPaisa: 100000,
  });
  assert.ok("input" in receiving);
});

test("receiving payment method: Cash/Bank/Card parse exact, ACC refused (227)", () => {
  const bankId = "123e4567-e89b-12d3-a456-426614174000";
  for (const [raw, want] of [
    ["Cash", "cash"],
    ["Bank Transfer", "bank_transfer"],
    ["Card", "card"],
  ] as const) {
    const ok = parseCashMovementBody({
      kind: "receiving",
      businessDate: "2026-12-10",
      amountPaisa: 12300,
      paymentMethod: raw,
      bankId: raw === "Bank Transfer" ? bankId : undefined,
    });
    assert.ok("input" in ok, raw);
    if ("input" in ok) assert.equal(ok.input.payment_method, want);
  }
  // (Dec 11, owner) ACC Account is no longer a payment method —
  // the parser refuses it and points at Cash / Bank / Card /
  // Head Office instead.
  for (const raw of ["ACC Account", "owner_pocket", "acc_account"]) {
    const refused = parseCashMovementBody({
      kind: "receiving",
      businessDate: "2026-12-10",
      amountPaisa: 12300,
      paymentMethod: raw,
      partyName: "Ali",
    });
    assert.ok("error" in refused, raw);
    if ("error" in refused) assert.match(refused.error, /no longer a payment method/);
  }
  // Bank named on a Cash receiving is refused; unknown method refused.
  assert.ok("error" in parseCashMovementBody({
    kind: "receiving", businessDate: "2026-12-10", amountPaisa: 100,
    paymentMethod: "Cash", bankId,
  }));
  assert.ok("error" in parseCashMovementBody({
    kind: "receiving", businessDate: "2026-12-10", amountPaisa: 100,
    paymentMethod: "Cheque",
  }));
  // Method on a safe drop is refused.
  assert.ok("error" in parseCashMovementBody({
    kind: "safe_drop", businessDate: "2026-12-10", amountPaisa: 100,
    paymentMethod: "Cash",
  }));
});

test("receiving payment method: Cash/Bank/Card parse exact, ACC refused (227)", () => {
  const bankId = "123e4567-e89b-12d3-a456-426614174000";
  for (const [raw, want] of [
    ["Cash", "cash"],
    ["Bank Transfer", "bank_transfer"],
    ["Card", "card"],
  ] as const) {
    const ok = parseCashMovementBody({
      kind: "receiving",
      businessDate: "2026-12-10",
      amountPaisa: 12300,
      paymentMethod: raw,
      bankId: raw === "Bank Transfer" ? bankId : undefined,
    });
    assert.ok("input" in ok, raw);
    if ("input" in ok) assert.equal(ok.input.payment_method, want);
  }
  // (Dec 11, owner) ACC Account is no longer a payment method —
  // the parser refuses it and points at Cash / Bank / Card /
  // Head Office instead.
  for (const raw of ["ACC Account", "owner_pocket", "acc_account"]) {
    const refused = parseCashMovementBody({
      kind: "receiving",
      businessDate: "2026-12-10",
      amountPaisa: 12300,
      paymentMethod: raw,
      partyName: "Ali",
    });
    assert.ok("error" in refused, raw);
    if ("error" in refused) assert.match(refused.error, /no longer a payment method/);
  }
  // Bank named on a Cash receiving is refused; unknown method refused.
  assert.ok("error" in parseCashMovementBody({
    kind: "receiving", businessDate: "2026-12-10", amountPaisa: 100,
    paymentMethod: "Cash", bankId,
  }));
  assert.ok("error" in parseCashMovementBody({
    kind: "receiving", businessDate: "2026-12-10", amountPaisa: 100,
    paymentMethod: "Cheque",
  }));
  // Method on a safe drop is refused.
  assert.ok("error" in parseCashMovementBody({
    kind: "safe_drop", businessDate: "2026-12-10", amountPaisa: 100,
    paymentMethod: "Cash",
  }));
});

// (229, owner Dec 10) Head Office: till paid out names an account
// (existing or new), Receiving carries the Head Office type, and
// Bank Transfer / Card paid out parse with their bank.
test("h-office: account select, new account refused, bank paid out parse exact (229)", () => {
  const accId = "123e4567-e89b-12d3-a456-426614174000";
  const bankId = "223e4567-e89b-12d3-a456-426614174000";
  const out = parseCashMovementBody({
    kind: "owner_cash_out", businessDate: "2026-12-10",
    amountPaisa: 50000, hOfficeAccountId: accId,
  });
  assert.ok("input" in out);
  if ("input" in out) assert.equal(out.input.h_office_account_id, accId);
  const fresh = parseCashMovementBody({
    kind: "owner_cash_out", businessDate: "2026-12-10",
    amountPaisa: 50000, newHOfficeName: "Head Office",
  });
  assert.ok("error" in fresh);
  if ("error" in fresh) assert.match(fresh.error, /Head Office page only/);
  const bankOut = parseCashMovementBody({
    kind: "owner_cash_out", businessDate: "2026-12-10",
    amountPaisa: 50000, hOfficeAccountId: accId,
    paymentMethod: "Bank Transfer", bankId,
  });
  assert.ok("input" in bankOut);
  if ("input" in bankOut) {
    assert.equal(bankOut.input.payment_method, "bank_transfer");
    assert.equal(bankOut.input.bank_id, bankId);
  }
  const receiving = parseCashMovementBody({
    kind: "receiving", businessDate: "2026-12-10",
    amountPaisa: 70000, hOfficeAccountId: accId, paymentMethod: "Cash",
  });
  assert.ok("input" in receiving);
  // Both account and type together is confusion — refused.
  const both = parseCashMovementBody({
    kind: "receiving", businessDate: "2026-12-10",
    amountPaisa: 70000, hOfficeAccountId: accId, accountHeadId: bankId,
  });
  assert.ok("error" in both);
  // (Dec 11, owner) ACC Account method is refused outright —
  // with Head Office or without it.
  const acc = parseCashMovementBody({
    kind: "receiving", businessDate: "2026-12-10",
    amountPaisa: 70000, hOfficeAccountId: accId, paymentMethod: "ACC Account",
  });
  assert.ok("error" in acc);
  if ("error" in acc) assert.match(acc.error, /no longer a payment method/);
});

test("Pay Supplier select: click + Enter + arrows, cursor Amount par (Dec 17)", () => {
  const src = readFileSync(
    new URL("../app/retail/counter/TillMoneyPopup.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(src.includes("selectSupplier"), "one select path");
  assert.ok(src.includes('e.key === "ArrowDown"'), "arrow down");
  assert.ok(src.includes('e.key === "ArrowUp"'), "arrow up");
  assert.ok(src.includes("shown[highlight]"), "Enter selects highlighted");
  assert.ok(src.includes("amountRef.current?.focus()"), "focus Amount after select");
  assert.ok(src.includes("onClick={() => selectSupplier(x)}"), "click selects");
});

test("Receiving customer select: click + Enter + arrows, duplicate phone/address/balance (Dec 23)", () => {
  const src = readFileSync(
    new URL("../app/retail/counter/TillMoneyPopup.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(src.includes("selectCustomer"), "one select path");
  assert.ok(src.includes("shownCustomers[custHighlight]"), "Enter selects highlighted customer");
  assert.ok(src.includes("data-customer-idx"), "arrow scroll target");
  assert.ok(src.includes("onClick={() => selectCustomer(c)}"), "click selects customer");
  assert.ok(src.includes('"No phone"'), "duplicate without phone still reads clear");
  assert.ok(src.includes("c.address"), "duplicate address shown");
  const store = readFileSync(new URL("./retail-credit-store.ts", import.meta.url), "utf8");
  assert.ok(store.includes("COALESCE(c.address, '') AS address"), "credit list carries address");
});
