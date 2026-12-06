// Unit tests for the dine-in only charges rule (lib/dine-in-charges.ts,
// schema 068): when tenant_settings.charges_dine_in_only is ON, any
// order whose type is not dine_in prices with NO service charges and
// NO tax — regardless of the tenant's charge configs and regardless
// of any per-bill percent override submitted. Dine-in prices exactly
// as before, and with the setting OFF every type prices as before.
//
// The end-to-end tests compose the helpers the way the server does
// (lib/till.ts): loadBillingConfig → scopeBillingConfig, per-bill
// overrides → scopeOverridesForOrder, line rates resolved through
// the (scoped) config's profile map / default — then computeBill.
// Run: node --test lib/dine-in-charges.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeBill,
  type BillInput,
  type BillResult,
  type ServiceChargeInput,
} from "@asantech/billing";
import {
  chargesApplyForOrder,
  scopeBillingConfig,
  scopeOverridesForOrder,
} from "./dine-in-charges.ts";

// ---------------------------------------------------------------------------
// Fixtures — a tenant shaped like a real Desi restaurant: an 8%
// percent service charge AND a Rs 100 fixed charge (a percent
// override alone could never waive the fixed one — that is why the
// config itself is scoped, not just the percents), an 18% default
// tax rate and a 5% reduced-rate tax profile.
// ---------------------------------------------------------------------------

interface FixtureConfig {
  serviceCharges: ServiceChargeInput[];
  defaultTaxRate: string;
  taxRateByProfileId: Map<string, string>;
  deliveryFeePaisa: number;
  chargesDineInOnly: boolean;
}

function fixtureConfig(chargesDineInOnly: boolean): FixtureConfig {
  return {
    serviceCharges: [
      { name: "Service Charge", chargeType: "percent", valuePercent: 8, valuePaisa: null },
      { name: "Table Fee", chargeType: "fixed", valuePercent: null, valuePaisa: 10000 },
    ],
    defaultTaxRate: "18",
    taxRateByProfileId: new Map([["reduced", "5"]]),
    deliveryFeePaisa: 0,
    chargesDineInOnly,
  };
}

interface FixtureLine {
  name: string;
  qty: number;
  basePricePaisa: number;
  profileId: string | null;
  taxInclusive?: boolean;
}

// Subtotal Rs 1,100: a Rs 1,000 main on the 5% profile + 2 × Rs 50
// on the default 18% rate.
const LINES: FixtureLine[] = [
  { name: "Chicken Karahi", qty: 1, basePricePaisa: 100000, profileId: "reduced" },
  { name: "Roghni Naan", qty: 2, basePricePaisa: 5000, profileId: null },
];

/** Price an order exactly the way prepareOrder does: scope the
 *  loaded config for the order type, force the overrides through
 *  the scope, resolve each line's rate through the scoped config,
 *  then hand everything to the shared engine. */
function priceAsServer(
  config: FixtureConfig,
  orderType: string,
  submitted: { service?: number | null; tax?: number | null } = {},
  lines: FixtureLine[] = LINES,
): BillResult {
  const scoped = scopeBillingConfig(config, config.chargesDineInOnly, orderType);
  const overrides = scopeOverridesForOrder(
    config.chargesDineInOnly,
    orderType,
    submitted.service ?? null,
    submitted.tax ?? null,
  );
  const input: BillInput = {
    lines: lines.map((l) => ({
      name: l.name,
      qty: l.qty,
      basePricePaisa: l.basePricePaisa,
      taxRatePercent:
        (l.profileId !== null
          ? scoped.taxRateByProfileId.get(l.profileId)
          : undefined) ?? scoped.defaultTaxRate,
      taxInclusive: l.taxInclusive ?? false,
    })),
    serviceCharges: scoped.serviceCharges as ServiceChargeInput[],
    servicePercentOverride: overrides.servicePercentOverride,
    taxPercentOverride: overrides.taxPercentOverride,
    deliveryFeePaisa: scoped.deliveryFeePaisa,
    rounding: "none",
  };
  return computeBill(input);
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

test("chargesApplyForOrder: setting OFF applies charges on every order type", () => {
  for (const type of ["dine_in", "takeaway", "delivery", "service", "drive_thru"]) {
    assert.equal(chargesApplyForOrder(false, type), true, type);
  }
});

test("chargesApplyForOrder: setting ON applies charges to dine-in only", () => {
  assert.equal(chargesApplyForOrder(true, "dine_in"), true);
  for (const type of ["takeaway", "delivery", "service", "drive_thru"]) {
    assert.equal(chargesApplyForOrder(true, type), false, type);
  }
});

// ---------------------------------------------------------------------------
// Config scoping
// ---------------------------------------------------------------------------

test("scopeBillingConfig: untouched (same object) when charges apply", () => {
  const off = fixtureConfig(false);
  assert.equal(scopeBillingConfig(off, false, "takeaway"), off);
  const on = fixtureConfig(true);
  assert.equal(scopeBillingConfig(on, true, "dine_in"), on);
});

test("scopeBillingConfig: a scoped-out order gets no charges and a 0 rate everywhere", () => {
  const config = fixtureConfig(true);
  const scoped = scopeBillingConfig(config, true, "takeaway");
  assert.notEqual(scoped, config);
  assert.deepEqual(scoped.serviceCharges, []);
  assert.equal(scoped.defaultTaxRate, "0");
  assert.equal(scoped.taxRateByProfileId.size, 0);
  // The tenant flag itself survives the copy (callers still force
  // the per-bill overrides from it), and the input is not mutated.
  assert.equal(scoped.chargesDineInOnly, true);
  assert.equal(config.serviceCharges.length, 2);
  assert.equal(config.defaultTaxRate, "18");
  assert.equal(config.taxRateByProfileId.get("reduced"), "5");
});

// ---------------------------------------------------------------------------
// Override forcing
// ---------------------------------------------------------------------------

test("scopeOverridesForOrder: a scoped-out order forces both overrides to 0", () => {
  assert.deepEqual(scopeOverridesForOrder(true, "takeaway", 25, 18), {
    servicePercentOverride: 0,
    taxPercentOverride: 0,
  });
  // Even "no override" becomes an explicit 0 on a scoped-out order:
  // the % stored on the order then reads the engine truth.
  assert.deepEqual(scopeOverridesForOrder(true, "delivery", null, null), {
    servicePercentOverride: 0,
    taxPercentOverride: 0,
  });
});

test("scopeOverridesForOrder: untouched when charges apply", () => {
  assert.deepEqual(scopeOverridesForOrder(true, "dine_in", 10, 20), {
    servicePercentOverride: 10,
    taxPercentOverride: 20,
  });
  assert.deepEqual(scopeOverridesForOrder(false, "takeaway", 10, 20), {
    servicePercentOverride: 10,
    taxPercentOverride: 20,
  });
  assert.deepEqual(scopeOverridesForOrder(false, "dine_in", null, null), {
    servicePercentOverride: null,
    taxPercentOverride: null,
  });
});

// ---------------------------------------------------------------------------
// End to end, composed the way the server prices an order
// ---------------------------------------------------------------------------

test("dine-in with the setting ON prices byte-identically to the setting OFF — overrides included", () => {
  const withOverrides = { service: 10, tax: 20 };
  const on = priceAsServer(fixtureConfig(true), "dine_in", withOverrides);
  const off = priceAsServer(fixtureConfig(false), "dine_in", withOverrides);
  assert.deepEqual(on, off);
  // And the figures are the real ones, not a shared zero: the 10%
  // override repriced the percent charge AND the Rs 100 fixed charge
  // still applies; the 20% tax override repriced every line.
  assert.equal(on.serviceTotalPaisa, 110000 * 0.1 + 10000);
  assert.ok(on.taxTotalPaisa > 0);
});

test("takeaway with the setting ON: service 0 AND tax 0 even with overrides submitted", () => {
  const bill = priceAsServer(fixtureConfig(true), "takeaway", {
    service: 25,
    tax: 25,
  });
  assert.deepEqual(bill.serviceCharges, []);
  assert.equal(bill.serviceTotalPaisa, 0);
  assert.equal(bill.taxTotalPaisa, 0);
  assert.equal(bill.grandTotalPaisa, bill.subtotalPaisa);
  assert.equal(bill.grandTotalPaisa, 110000);
});

test("delivery with the setting ON: charges and tax 0, the delivery fee still applies", () => {
  const config = fixtureConfig(true);
  config.deliveryFeePaisa = 20000;
  const bill = priceAsServer(config, "delivery", { service: 8, tax: 18 });
  assert.equal(bill.serviceTotalPaisa, 0);
  assert.equal(bill.taxTotalPaisa, 0);
  assert.equal(bill.deliveryFeePaisa, 20000);
  assert.equal(bill.grandTotalPaisa, 110000 + 20000);
});

test("takeaway with the setting OFF keeps today's behaviour (charges and tax apply)", () => {
  const bill = priceAsServer(fixtureConfig(false), "takeaway");
  // 8% of Rs 1,100 = Rs 88, plus the Rs 100 fixed charge.
  assert.equal(bill.serviceTotalPaisa, 8800 + 10000);
  assert.ok(bill.taxTotalPaisa > 0);
  assert.ok(bill.grandTotalPaisa > bill.subtotalPaisa + bill.serviceTotalPaisa);
});

test("an inclusive-tax line extracts nothing on a scoped-out order", () => {
  const inclusive: FixtureLine[] = [
    { name: "Inclusive Deal", qty: 1, basePricePaisa: 118000, profileId: null, taxInclusive: true },
  ];
  // No service charges in this config — the test isolates extraction.
  const noCharges = (on: boolean): FixtureConfig => ({
    ...fixtureConfig(on),
    serviceCharges: [],
  });
  const scopedOut = priceAsServer(noCharges(true), "takeaway", {}, inclusive);
  assert.equal(scopedOut.taxTotalPaisa, 0);
  assert.equal(scopedOut.includedTaxPaisa, 0);
  assert.equal(scopedOut.grandTotalPaisa, 118000);
  // The same line with the setting OFF extracts the 18% as today.
  const today = priceAsServer(noCharges(false), "takeaway", {}, inclusive);
  assert.equal(today.includedTaxPaisa, 18000);
  assert.equal(today.grandTotalPaisa, 118000);
});

test("the KKR proof case: Rs 100 dine-in bills Rs 108, takeaway bills Rs 100", () => {
  const config: FixtureConfig = {
    serviceCharges: [
      { name: "Service Charge", chargeType: "percent", valuePercent: 8, valuePaisa: null },
    ],
    defaultTaxRate: "0",
    taxRateByProfileId: new Map(),
    deliveryFeePaisa: 0,
    chargesDineInOnly: true,
  };
  const lines: FixtureLine[] = [
    { name: "Test Item", qty: 1, basePricePaisa: 10000, profileId: null },
  ];
  assert.equal(priceAsServer(config, "dine_in", {}, lines).grandTotalPaisa, 10800);
  const takeaway = priceAsServer(config, "takeaway", {}, lines);
  assert.equal(takeaway.serviceTotalPaisa, 0);
  assert.equal(takeaway.taxTotalPaisa, 0);
  assert.equal(takeaway.grandTotalPaisa, 10000);
});
