// Unit tests for the Classic customer quick-create decisions
// (lib/retail-customer-create.ts). The POST itself runs against the
// staging API in the browser drive; these tests pin the payload
// shape and the 201 / 409 / error outcomes.
// Run: node --test lib/retail-customer-create.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canCreateCustomer,
  customerCreatePayload,
  planCustomerCreditSteps,
  resolveCustomerCreate,
  type CustomerCreateForm,
} from "./retail-customer-create.ts";

const FULL: CustomerCreateForm = {
  name: "  Ahmed Khan ",
  phone: " 0300 1234567 ",
  phone2: " 0311 7654321 ",
  whatsapp: " 0300 9998887 ",
  email: " ahmed@example.com ",
  address: "  Hasilpur ",
  city: " Hasilpur ",
  dateOfBirth: "1990-05-01",
  notes: "  Regular ",
  customerTypeId: " type-10 ",
  groupName: "  Kiryana ",
  cardNo: " CARD-77 ",
  allowCredit: true,
  creditLimitRupees: "50000",
  openingBalanceRupees: "12540",
};

const rupees = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};

test("payload: required fields trimmed, blanks omitted, filled optionals kept", () => {
  assert.deepEqual(customerCreatePayload(FULL), {
    name: "Ahmed Khan",
    phone: "0300 1234567",
    phone2: "0311 7654321",
    whatsapp: "0300 9998887",
    email: "ahmed@example.com",
    address: "Hasilpur",
    city: "Hasilpur",
    notes: "Regular",
    dateOfBirth: "1990-05-01",
    customerTypeId: "type-10",
    groupName: "Kiryana",
    cardNo: "CARD-77",
  });
  assert.deepEqual(
    customerCreatePayload({
      name: "Ahmed",
      phone: "03001234567",
      phone2: "   ",
      whatsapp: "",
      email: "",
      address: "",
      city: "",
      dateOfBirth: "",
      notes: "",
      customerTypeId: "",
      groupName: "",
      cardNo: "",
      allowCredit: false,
      creditLimitRupees: "",
      openingBalanceRupees: "",
    }),
    { name: "Ahmed", phone: "03001234567" },
  );
});

test("credit steps: owner/supervisor + Allow Credit ticked plans limit + opening", () => {
  assert.deepEqual(planCustomerCreditSteps(FULL, true, rupees), {
    creditLimitPaisa: 5_000_000,
    openingPaisa: 1_254_000,
  });
  // Tick on, both fields blank: no follow-up calls.
  assert.deepEqual(
    planCustomerCreditSteps(
      { ...FULL, creditLimitRupees: "", openingBalanceRupees: "" },
      true,
      rupees,
    ),
    { creditLimitPaisa: null, openingPaisa: null },
  );
  // Opening 0 is not a step (the opening API refuses a 0 entry).
  assert.deepEqual(
    planCustomerCreditSteps({ ...FULL, openingBalanceRupees: "0" }, true, rupees),
    { creditLimitPaisa: 5_000_000, openingPaisa: null },
  );
});

test("credit steps: cashier or unticked Allow Credit plans nothing", () => {
  assert.deepEqual(planCustomerCreditSteps(FULL, false, rupees), {
    creditLimitPaisa: null,
    openingPaisa: null,
  });
  assert.deepEqual(planCustomerCreditSteps({ ...FULL, allowCredit: false }, true, rupees), {
    creditLimitPaisa: null,
    openingPaisa: null,
  });
});

test("credit steps: garbage amounts are refused before anything is created", () => {
  const badLimit = planCustomerCreditSteps(
    { ...FULL, creditLimitRupees: "fifty" },
    true,
    rupees,
  );
  assert.equal(badLimit.error !== undefined, true);
  const badOpening = planCustomerCreditSteps(
    { ...FULL, openingBalanceRupees: "-5" },
    true,
    rupees,
  );
  assert.equal(badOpening.error !== undefined, true);
});

test("submit gate: name + phone required, blanks do not count", () => {
  assert.equal(canCreateCustomer(FULL), true);
  assert.equal(canCreateCustomer({ ...FULL, name: "   " }), false);
  assert.equal(canCreateCustomer({ ...FULL, phone: "" }), true); // sirf Name lazmi
});

test("201 attaches the new customer", () => {
  const customer = { id: "c1", name: "Ahmed" };
  assert.deepEqual(
    resolveCustomerCreate({ status: 201, body: { customer } }),
    { action: "attach", customer },
  );
});

test("409 with the existing record attaches THAT customer, never a duplicate", () => {
  const customer = { id: "c0", name: "Ahmed (existing)" };
  assert.deepEqual(
    resolveCustomerCreate({
      status: 409,
      body: { error: "A customer with this phone number already exists", customer },
    }),
    { action: "attach-existing", customer },
  );
});

test("other failures surface the server message, or a plain fallback", () => {
  assert.deepEqual(
    resolveCustomerCreate({ status: 400, body: { error: "Phone number looks invalid" } }),
    { action: "error", message: "Phone number looks invalid" },
  );
  assert.deepEqual(resolveCustomerCreate({ status: 500, body: null }), {
    action: "error",
    message: "That customer could not be added. Please try again.",
  });
  assert.deepEqual(
    resolveCustomerCreate({ status: 409, body: { error: "conflict, no record" } }),
    { action: "error", message: "conflict, no record" },
  );
});
