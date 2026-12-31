// Retail Classic batch (b) — Credit / khata (Nov 18 2026) — port of
// the KKR Classic "Put on credit" button (owner, Nov 17 2026, KKR
// `04ed3851` R58). (Nov 30, owner order) The separate button is
// GONE: the payment mode is the single source of truth —
// attaching a credit-ready customer selects the Credit mode, the
// rail Pay button reads "Credit — Rs X", and Pay/F6 settles the
// full bill on the customer's khata through the existing
// Udhaar/credit completion path; an over-limit Pay opens the
// supervisor-PIN box instead of bypassing it. F1/chips can move
// the mode back to Cash/Card/etc. at any time — Pay follows the
// mode, so the two can never contradict. No new ledger: the
// retail credit ledger already exists (retail-credit.ts,
// retail-credit-store.ts, Udhaar via Payment Status UNPAID).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

// (Nov 30) No separate "Put on credit" button anywhere in the
// rail: the Pay button itself carries credit. Its label is the
// selected tender's ("Credit — Rs X" on the Credit mode) and its
// title explains the khata settlement on that mode.
test("batch (b): no separate 'Put on credit' button — Pay carries credit", () => {
  assert.ok(
    !/Put on credit\s*<\/button>/.test(classic) &&
      !classic.includes("onPutOnCredit"),
    "the standalone Put on credit button must be gone",
  );
  assert.ok(
    !classic.includes("putOnCreditEnabled"),
    "the credit-button props must be gone",
  );
  assert.match(
    classic,
    /Put this bill on the customer's credit account \(End\) — type Cash Paid to take part in cash/,
    "the Pay button's Credit-mode title explains the khata settlement",
  );
  assert.match(
    classic,
    /COUNTER_TENDER_LABELS\[checkoutMethod\]} — \$\{formatPaisa\(total\)\}/,
    "the Pay label is the selected mode's label (Credit — Rs X on the Credit mode)",
  );
});

// Attaching a credit-ready customer selects the Credit mode (the
// single source of truth); a non-credit customer cannot stay on
// Credit. Pay/F6 on the Credit mode runs the credit settlement.
test("batch (b): attach selects Credit for a credit-ready customer; Pay follows the mode", () => {
  assert.match(
    counterApp,
    /if \(\(c\.credit_limit_paisa \?\? 0\) > 0\) \{\s*changeCheckoutMethodRef\.current\("udhaar"\);/,
    "attaching a credit-ready customer must select the Credit mode",
  );
  assert.match(
    counterApp,
    /checkoutMethodRef\.current === "udhaar"\) \{\s*changeCheckoutMethodRef\.current\("cash"\);/,
    "attaching a non-credit customer must drop a stale Credit mode to Cash",
  );
  assert.match(
    counterApp,
    /if \(classicModeRef\.current && checkoutMethod === "udhaar"\) \{\s*void putOnCredit\(\);/,
    "Pay/F6 on the Credit mode must run the credit settlement",
  );
  assert.match(counterApp, /busy=\{busy\}/);
});

// The handler settles through the SAME completeCheckoutSale the
// modal's Complete button uses, with an Udhaar/UNPAID override —
// same guards, same POST, same ledger booking. It never moves the
// rail tender (no setCheckoutMethod / setCheckoutStatus on the
// success path): a one-off credit settlement must not re-pin the
// cashier's standing tender to Udhaar for the next bill. The KKR
// R58 lesson applies here too: no setState-timing trick — the
// override carries the credit intent in the call itself.
test("batch (b): putOnCredit settles via completeCheckoutSale with an Udhaar/UNPAID override, tender untouched", () => {
  assert.match(counterApp, /const putOnCredit = async \(\) => \{/);
  assert.match(
    counterApp,
    // (Owner Dec 10) Credit + Cash Paid typed splits: partial
    // override for the typed cash, Udhaar/UNPAID when nothing
    // is typed — resolveCreditCashSplit decides.
    /resolveCreditCashSplit\(\{/,
  );
  assert.match(
    counterApp,
    /split\.kind === "split"[\s\S]*?paymentStatus: "partial"[\s\S]*?: \{ method: "udhaar", paymentStatus: "unpaid" \}/,
  );
  const fnAt = counterApp.indexOf("const putOnCredit = async () => {");
  // (Dec 3) The guard now builds a creditArgs object first, so
  // slice to the settlement call rather than the first "};".
  const fnEnd = counterApp.indexOf("await completeCheckoutSale", fnAt);
  const fnBody = counterApp.slice(fnAt, fnEnd);
  assert.ok(
    !fnBody.includes("setCheckoutMethod"),
    "putOnCredit must not move the rail tender",
  );
  assert.ok(
    fnBody.includes("canPutOnCredit(creditArgs)"),
    "putOnCredit must re-check the enabled rule before settling",
  );
  // (Dec 3, Candela per-bill ticks) The re-check carries the
  // bill's Allowed tick, and a blocked Pay says why (never a
  // dead tap).
  assert.ok(
    fnBody.includes("creditAllowed,"),
    "putOnCredit must pass the bill's Allowed tick into the rule",
  );
  assert.ok(
    fnBody.includes("putOnCreditDisabledReason(creditArgs)"),
    "a blocked Pay-credit must surface the plain reason",
  );
});

// Over the limit the server answers 409 and completeCheckoutSale
// reports needs-credit-approval; putOnCredit then opens the checkout
// modal armed UNPAID with the supervisor-PIN box — the existing
// PIN-gated over-limit flow, never bypassed. The rail tender stays
// where the cashier left it (the resumed-Udhaar pattern from batch
// (a)): the UNPAID status alone drives the credit posting, and an
// explicit tender pick in the modal supersedes it.
test("batch (b): a 409 opens the checkout modal armed UNPAID with the supervisor-PIN box", () => {
  assert.match(counterApp, /"needs-credit-approval"/);
  assert.match(
    counterApp,
    /if \(result === "needs-credit-approval"\) \{/,
  );
  const branchAt = counterApp.indexOf(
    'if (result === "needs-credit-approval") {',
  );
  const branchEnd = counterApp.indexOf("};", branchAt);
  const branch = counterApp.slice(branchAt, branchEnd);
  assert.match(branch, /setCheckoutStatus\("unpaid"\);/);
  assert.match(branch, /resumedCreditRef\.current = true;/);
  assert.match(branch, /setCreditApprovalNeeded\(true\);/);
  assert.match(branch, /setCheckoutOpen\(true\);/);
  // (Owner Dec 10) A split credit order reopens PARTIAL PAID
  // (method cash, typed amount kept); a plain credit order
  // still arms UNPAID without moving the rail tender.
  assert.match(branch, /split\.kind === "split"/);
  assert.match(branch, /setCheckoutStatus\("partial"\);/);
});

// The completion path itself must honour the override end to end:
// validation runs against the overridden method/status, the posted
// body carries paymentStatus unpaid (never a cash given amount),
// the stored method is credit, and the notice is the credit notice
// — not the cash "Bill completed" one.
test("batch (b): completeCheckoutSale honours the override in validation, body and notice", () => {
  assert.match(
    counterApp,
    /const completeCheckoutSale = async \(\s*approvalPassword\?: string,\s*overrides\?: \{/,
  );
  assert.match(counterApp, /const effStatus: CheckoutPaymentStatus =/);
  assert.match(counterApp, /const effMethod: CounterTender =/);
  assert.match(counterApp, /const inSplitMode = splitOpen && !overrides;/);
  assert.match(
    counterApp,
    /effStatus === "unpaid"\s*\?\s*"credit"/,
  );
  assert.match(
    counterApp,
    /effStatus === "unpaid"\s*\?\s*`Credit sale completed for/,
  );
  // The override validation uses the overridden values, not the
  // rail state — a cash tender with an unpaid override must pass.
  assert.match(
    counterApp,
    /const overrideValidation = validateCheckoutCompletion\(\{/,
  );
});
