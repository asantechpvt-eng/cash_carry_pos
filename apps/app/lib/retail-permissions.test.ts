import { test } from "node:test";
import assert from "node:assert/strict";
import {
  effectivePermissions,
  legacyPermissionsForRole,
  parsePermissionTicks,
  presetPermissionsForRole,
  RETAIL_PERMISSION_KEYS,
  salePermissionNeeds,
  validatePermissionGrant,
  PERMISSION_TABS,
  applyTabTicks,
  tabMainOn,
  canOpenSyncPopup,
  canChangeBranch,
} from "./retail-permissions-core.ts";

test("existing users keep today's access: no rows = legacy role set", () => {
  for (const role of ["supervisor", "cashier", "salesman", "stock_keeper", "accountant", "purchaser"]) {
    assert.deepEqual(
      effectivePermissions(role, []),
      legacyPermissionsForRole(role).filter((k) =>
        effectivePermissions(role, []).includes(k),
      ),
    );
  }
  // Counter default (owner Dec 19, 2026: counter ko bas wohi
  // access jo owner allow kare): till work only — punching,
  // till Expense/Receiving/Head Office/Payment buttons, own
  // Shift Close/session. No admin screens by default: no
  // dashboard/reports/profit, stock, purchase, products,
  // supplier screens, prices, settings, users. The owner ticks
  // a screen in Users to give it.
  const cashier = effectivePermissions("counter", []);
  // profit_view included: F6 cost + F8 profit at the counter
  // (owner Dec 21, 2026 supersedes profit-hidden).
  for (const k of ["sell", "discount", "price_change", "hold_bills", "returns", "void_bill", "credit_sale", "customers_manage", "day_close", "customer_receipt", "expenses", "supplier_payment", "profit_view"]) {
    assert.ok(cashier.includes(k), `counter default has ${k}`);
  }
  for (const k of ["reports_view", "delete_product", "users_manage", "settings_manage", "stock_view", "purchase", "products_manage", "labels", "banks_manage", "accounts_view", "export_data", "sync_popup", "branch_switch"]) {
    assert.ok(!cashier.includes(k), `counter default lacks ${k}`);
  }
  assert.equal(cashier.filter((k) => k.startsWith("report:")).length, 0);
  // Preset = same limited till set, so a new counter user starts
  // exactly where an unticked counter sits.
  assert.deepEqual(
    [...presetPermissionsForRole("counter")].sort(),
    cashier.sort(),
  );
  // Supervisor today: everything except owner-only settings and
  // the owner-default Sync popup + Branch change (owner Dec 16).
  const sup = effectivePermissions("supervisor", []);
  assert.ok(!sup.includes("settings_manage"));
  assert.ok(!sup.includes("sync_popup"));
  assert.ok(!sup.includes("branch_switch"));
  assert.equal(sup.length, RETAIL_PERMISSION_KEYS.length - 3);
});

test("owner always full, even with stored unticks", () => {
  const rows = RETAIL_PERMISSION_KEYS.map((permission) => ({
    permission,
    allowed: false,
  }));
  assert.deepEqual(effectivePermissions("owner", rows), [...RETAIL_PERMISSION_KEYS]);
});

test("stored rows decide; ceiling-locked ticks never count", () => {
  const rows = [
    { permission: "discount", allowed: false },
    { permission: "reports_view", allowed: true },
    { permission: "delete_product", allowed: true },
    { permission: "profit_view", allowed: true },
  ];
  const eff = effectivePermissions("cashier", rows);
  assert.ok(!eff.includes("discount"));
  assert.ok(eff.includes("reports_view")); // owner may tick reports for a cashier
  assert.ok(!eff.includes("delete_product")); // ceiling: owner/supervisor
  assert.ok(eff.includes("profit_view")); // counter F6/F8 (owner Dec 21)
  assert.ok(eff.includes("sell")); // no row -> legacy
});

test("presets are sensible starting ticks inside the ceiling", () => {
  const cashier = presetPermissionsForRole("cashier");
  assert.ok(cashier.includes("sell"));
  assert.ok(cashier.includes("void_bill")); // till har cheez (owner Dec 21)
  assert.ok(!cashier.includes("reports_view"));
  for (const role of ["supervisor", "cashier", "salesman", "stock_keeper", "accountant", "purchaser", "karigar"]) {
    const preset = presetPermissionsForRole(role);
    // Every preset tick must actually take effect for that role.
    const rows = RETAIL_PERMISSION_KEYS.map((permission) => ({
      permission,
      allowed: preset.includes(permission),
    }));
    assert.deepEqual(
      [...effectivePermissions(role, rows)].sort(),
      [...preset].sort(),
      `${role} preset takes effect`,
    );
  }
});

test("grant rules: supervisor cannot exceed own, settings owner-only, owner target refused", () => {
  const supEffective = effectivePermissions("supervisor", [
    { permission: "discount", allowed: false },
  ]);
  assert.match(
    validatePermissionGrant({
      actorRole: "supervisor",
      actorEffective: supEffective,
      targetRole: "cashier",
      ticks: ["sell", "discount"],
    })?.error ?? "",
    /do not have it yourself/,
  );
  assert.equal(
    validatePermissionGrant({
      actorRole: "supervisor",
      actorEffective: supEffective,
      targetRole: "cashier",
      ticks: ["sell"],
    }),
    null,
  );
  assert.match(
    validatePermissionGrant({
      actorRole: "supervisor",
      actorEffective: [...RETAIL_PERMISSION_KEYS],
      targetRole: "supervisor",
      ticks: ["settings_manage"],
    })?.error ?? "",
    /Only the owner/,
  );
  assert.equal(
    validatePermissionGrant({
      actorRole: "owner",
      actorEffective: [...RETAIL_PERMISSION_KEYS],
      targetRole: "supervisor",
      ticks: ["settings_manage"],
    }),
    null,
  );
  assert.match(
    validatePermissionGrant({
      actorRole: "owner",
      actorEffective: [...RETAIL_PERMISSION_KEYS],
      targetRole: "owner",
      ticks: [],
    })?.error ?? "",
    /owner always has full access/,
  );
  assert.match(
    validatePermissionGrant({
      actorRole: "owner",
      actorEffective: [...RETAIL_PERMISSION_KEYS],
      targetRole: "cashier",
      ticks: ["delete_product"],
    })?.error ?? "",
    /not available for this role/,
  );
});

test("parse ticks rejects unknown keys and dedupes", () => {
  assert.deepEqual(parsePermissionTicks(["sell", "sell"]), { ticks: ["sell"] });
  assert.match(
    (parsePermissionTicks(["fly"]) as { error: string }).error,
    /Unknown permission/,
  );
  assert.match(
    (parsePermissionTicks("sell") as { error: string }).error,
    /must be a list/,
  );
});

test("sale payload needs: discount / price / credit / returns detected", () => {
  const base = {
    discountPaisa: 0,
    items: [{ discountPercent: 0, unitPricePaisa: null }],
    paymentMethod: "cash",
    paymentStatus: "paid",
    hasReturnLines: false,
  };
  assert.deepEqual(salePermissionNeeds(base), ["sell"]);
  assert.deepEqual(
    salePermissionNeeds({ ...base, discountPaisa: 500 }),
    ["sell", "discount"],
  );
  assert.deepEqual(
    salePermissionNeeds({
      ...base,
      items: [{ discountPercent: 10, unitPricePaisa: null }],
    }),
    ["sell", "discount"],
  );
  assert.deepEqual(
    salePermissionNeeds({ ...base, couponCode: "EID10" }),
    ["sell", "discount"],
  );
  assert.deepEqual(
    salePermissionNeeds({
      ...base,
      items: [{ discountPercent: 0, unitPricePaisa: 9000 }],
    }),
    ["sell", "price_change"],
  );
  assert.deepEqual(
    salePermissionNeeds({ ...base, paymentMethod: "credit" }),
    ["sell", "credit_sale"],
  );
  assert.deepEqual(
    salePermissionNeeds({ ...base, paymentStatus: "partial" }),
    ["sell", "credit_sale"],
  );
  assert.deepEqual(
    salePermissionNeeds({
      ...base,
      paymentMethod: "split",
      splitLegs: [{ method: "cash" }, { method: "credit" }],
    }),
    ["sell", "credit_sale"],
  );
  assert.deepEqual(
    salePermissionNeeds({ ...base, hasReturnLines: true }),
    ["sell", "returns"],
  );
});

test("permission breakdown: every tick is in a tab, main tick = sidebar tick", () => {
  const covered = new Set(PERMISSION_TABS.flatMap((t) => t.inner));
  for (const key of RETAIL_PERMISSION_KEYS) assert.ok(covered.has(key), key);
  for (const tab of PERMISSION_TABS) {
    assert.ok(tab.inner.length > 0, tab.label);
    for (const k of tab.inner) assert.ok(RETAIL_PERMISSION_KEYS.includes(k), k);
  }
  const stock = PERMISSION_TABS.find((t) => t.label === "Stock")!;
  assert.equal(tabMainOn(stock, ["sell"]), false);
  assert.equal(tabMainOn(stock, ["sell", "stock_view"]), true);
  // Inner work alone never shows the tab (matrix audit Dec 21):
  // labels on Stock, discount on Sale, expenses on Head Office.
  assert.equal(tabMainOn(stock, ["labels", "export_data"]), false);
  const counterTab = PERMISSION_TABS.find((t) => t.key === "counter")!;
  assert.equal(tabMainOn(counterTab, ["discount", "void_bill"]), false);
  assert.equal(tabMainOn(counterTab, ["sell"]), true);
  const headOffice = PERMISSION_TABS.find((t) => t.key === "head-office")!;
  assert.equal(tabMainOn(headOffice, ["expenses"]), false);
  // Five counter money screens are their own matrix tabs.
  for (const label of ["Expenses", "Customer", "Customer Ledger", "Supplier", "Supplier Ledger"]) {
    assert.ok(PERMISSION_TABS.some((t) => t.label === label), label);
  }
  // Popup save replaces only that tab's inner ticks.
  assert.deepEqual(
    applyTabTicks(["sell", "stock_view", "labels", "expenses"], stock, ["stock_adjust"]).sort(),
    ["expenses", "sell", "stock_adjust"],
  );
  // Main OFF clears the tab inner ticks, other work stays.
  assert.deepEqual(
    applyTabTicks(["sell", "stock_view", "expenses"], stock, []).sort(),
    ["expenses", "sell"],
  );
});

import { REPORT_PERMISSION_KEYS } from "./retail-permissions-core.ts";
import { allReports } from "./retail-reports-hub.ts";
test("full breakdown: one tick per hub report, counter none by default", () => {
  assert.equal(REPORT_PERMISSION_KEYS.length, allReports().length);
  const reportsTab = PERMISSION_TABS.find((t) => t.key === "reports")!;
  for (const k of REPORT_PERMISSION_KEYS) assert.ok(reportsTab.inner.includes(k), k);
  const counter = effectivePermissions("cashier", [
    { permission: "sell", allowed: true },
    { permission: "reports_view", allowed: false },
  ]);
  assert.equal(counter.filter((k) => k.startsWith("report:")).length, 0);
  const sup = effectivePermissions("supervisor", []);
  assert.equal(sup.filter((k) => k.startsWith("report:")).length, allReports().length);
});

test("reports_view explicit rows grant no reports; specific ticks exact (Dec 21 audit)", () => {
  const rows = (ticked: string[]) =>
    RETAIL_PERMISSION_KEYS.map((permission) => ({
      permission,
      allowed: ticked.includes(permission),
    }));
  const alone = effectivePermissions("counter", rows(["sell", "reports_view"]));
  assert.ok(!alone.some((k) => k.startsWith("report:")));
  const narrowed = effectivePermissions(
    "counter",
    rows(["sell", "reports_view", "report:expenses"]),
  );
  assert.ok(narrowed.includes("report:expenses"));
  assert.ok(!narrowed.includes("report:sales-by-day"));
  const none = effectivePermissions("counter", rows(["sell"]));
  assert.ok(!none.some((k) => k.startsWith("report:")));
});

test("sync popup: owner only by default, tick grants any role (Dec 16)", () => {
  // Default (no rows): only the owner holds it.
  for (const role of ["supervisor", "counter", "cashier", "salesman", "stock_keeper", "karigar", "accountant", "purchaser"]) {
    assert.ok(!effectivePermissions(role, []).includes("sync_popup"), `${role} default no sync_popup`);
    assert.ok(!presetPermissionsForRole(role).includes("sync_popup"), `${role} preset no sync_popup`);
  }
  assert.ok(effectivePermissions("owner", []).includes("sync_popup"));
  // Owner ticks it for a counter user: it takes effect.
  const ticked = effectivePermissions("counter", [
    { permission: "sync_popup", allowed: true },
  ]);
  assert.ok(ticked.includes("sync_popup"));
  // Explicit untick keeps it off.
  assert.ok(!effectivePermissions("supervisor", [
    { permission: "sync_popup", allowed: false },
  ]).includes("sync_popup"));
  // UI gate: owner always, ticked yes, unticked / not-loaded no.
  assert.equal(canOpenSyncPopup("owner", null), true);
  assert.equal(canOpenSyncPopup("counter", new Set(["sell"])), false);
  assert.equal(canOpenSyncPopup("counter", new Set(["sell", "sync_popup"])), true);
  assert.equal(canOpenSyncPopup("counter", null), false);
  assert.equal(canOpenSyncPopup(null, ["sync_popup"]), true);
  // Matrix: Sync tab carries exactly the tick.
  const syncTab = PERMISSION_TABS.find((t) => t.key === "sync")!;
  assert.deepEqual([...syncTab.inner], ["sync_popup"]);
});

// Branch change permission (owner Dec 16): default owner only,
// counter bilkul nahi; tick grants.
test("branch_switch default owner only; counter never, tick grants supervisor/admin", () => {
  for (const role of ["supervisor", "cashier", "salesman", "stock_keeper", "karigar", "accountant", "purchaser"]) {
    assert.ok(!effectivePermissions(role, []).includes("branch_switch"), `${role} default no branch_switch`);
    assert.ok(!presetPermissionsForRole(role).includes("branch_switch"), `${role} preset no branch_switch`);
  }
  assert.ok(effectivePermissions("owner", []).includes("branch_switch"));
  assert.equal(canChangeBranch("owner", null), true);
  assert.equal(canChangeBranch("counter", ["sell"]), false);
  assert.equal(canChangeBranch("counter", null), false);
  // Audit Dec 18: counter never changes branch, tick or no tick
  // (cashier is the same counter seat). Supervisor/accountant
  // ticked still may; unticked may not.
  assert.equal(canChangeBranch("counter", ["sell", "branch_switch"]), false);
  assert.equal(canChangeBranch("cashier", ["branch_switch"]), false);
  assert.equal(canChangeBranch("supervisor", ["branch_switch"]), true);
  assert.equal(canChangeBranch("supervisor", []), false);
  assert.equal(canChangeBranch("accountant", ["branch_switch"]), true);
  assert.equal(canChangeBranch("waiter", ["branch_switch"]), false);
  const tab = PERMISSION_TABS.find((t) => t.key === "branch-change")!;
  assert.deepEqual([...tab.inner], ["branch_switch"]);
});

// Owner Dec 17: Counter 1 supplier tick ON tha phir "Not allowed"
// — suppliers API role list mein cashier seat hi nahi thi, tick
// check hota hi nahi tha. Guard: tick jis seat ko mil sakta hai,
// us page ki API us seat ko role se nahi rokegi.
test("supplier tick: counter seat suppliers API se role-block nahi", async () => {
  const { readFileSync } = await import("node:fs");
  for (const rel of [
    "../app/api/retail/suppliers/route.ts",
    "../app/api/retail/suppliers/payments-due/route.ts",
  ]) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    const roles = src.match(/const ROLES = \[([^\]]*)\]/)?.[1] ?? "";
    assert.ok(roles.includes('"cashier"'), `${rel} ROLES mein cashier seat`);
  }
  assert.ok(
    effectivePermissions("counter", [
      { permission: "supplier_payment", allowed: true },
    ]).includes("supplier_payment"),
  );
});
