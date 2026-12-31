// Unit tests for the Action Agent's pure layer: the registry, the
// parameter validators, and the deterministic parsers (incl. the
// Roman Urdu word-boundary traps). Run: node --test lib/ai/actions.test.ts
// (from apps/app). No database, no model — this layer must be
// provable in isolation, exactly like packages/billing.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACTION_REGISTRY,
  getActionDef,
  validateParams,
} from "./actions.ts";
import {
  buildOrderCommand,
  isLookupQuery,
  looksLikeCommand,
  normalizeDigits,
  parseBareHint,
  parseCommand,
} from "./parse.ts";

// ---------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------

test("registry: v1 catalogue is complete and well-formed", () => {
  const ids = ACTION_REGISTRY.map((a) => a.id);
  for (const id of [
    "menu.set_price",
    "menu.set_availability",
    "menu.add_item",
    "inventory.stock_in",
    "orders.create_simple",
    "orders.list_today",
    "orders.status",
    "customers.lookup",
    "settings.storefront_toggle",
    "promotions.set_active",
  ]) {
    assert.ok(ids.includes(id), `missing ${id}`);
  }
  for (const def of ACTION_REGISTRY) {
    assert.ok(def.roles.length > 0, `${def.id} needs roles`);
    if (!def.mutating) {
      assert.equal(def.pinRequired, false, `${def.id}: read actions never need a PIN step`);
    }
  }
});

test("registry: storefront toggle is owner-only (mirrors the Settings screen)", () => {
  const def = getActionDef("settings.storefront_toggle");
  assert.deepEqual(def?.roles, ["owner"]);
  assert.equal(def?.pinRequired, false);
  assert.equal(def?.mutating, true);
});

test("registry: promotions is ENABLED, manager-only, gated on the promotions feature", () => {
  const def = getActionDef("promotions.set_active");
  assert.equal(def?.enabled, true);
  assert.equal(def?.feature, "promotions");
  assert.deepEqual(def?.roles, ["owner", "supervisor"]);
  assert.equal(def?.mutating, true);
  assert.equal(def?.pinRequired, false);
  assert.equal(def?.unavailableNote, undefined);
});

test("registry: menu writes are manager-only; orders include cashier", () => {
  assert.deepEqual(getActionDef("menu.set_price")?.roles, ["owner", "supervisor"]);
  assert.ok(getActionDef("orders.create_simple")?.roles.includes("cashier"));
  assert.ok(!getActionDef("orders.create_simple")?.roles.includes("waiter"));
});

// ---------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------

test("validateParams: set_price accepts rupees, rejects 0 / negative / strings", () => {
  assert.equal(validateParams("menu.set_price", { itemRef: "Zinger", newPrice: 400 }).ok, true);
  assert.equal(validateParams("menu.set_price", { itemRef: "Zinger", newPrice: 400.5 }).ok, true);
  assert.equal(validateParams("menu.set_price", { itemRef: "Zinger", newPrice: 0 }).ok, false);
  assert.equal(validateParams("menu.set_price", { itemRef: "Zinger", newPrice: -5 }).ok, false);
  assert.equal(validateParams("menu.set_price", { itemRef: "Zinger", newPrice: "400" }).ok, false);
  assert.equal(validateParams("menu.set_price", { itemRef: "Zinger", newPrice: 400.005 }).ok, false);
});

test("validateParams: stock_in qty allows 3 decimals, rejects 4", () => {
  assert.equal(
    validateParams("inventory.stock_in", { ingredientRef: "Chicken", qty: 1.125 }).ok,
    true,
  );
  assert.equal(
    validateParams("inventory.stock_in", { ingredientRef: "Chicken", qty: 1.1234 }).ok,
    false,
  );
  assert.equal(
    validateParams("inventory.stock_in", { ingredientRef: "Chicken", qty: 0 }).ok,
    false,
  );
});

test("validateParams: order lines need whole-number qty and a known type", () => {
  const ok = validateParams("orders.create_simple", {
    type: "takeaway",
    lines: [{ ref: "Zinger", qty: 2, variantRef: null }],
    customerRef: null,
    deliveryAddress: null,
    deliveryFee: null,
  });
  assert.equal(ok.ok, true);
  assert.equal(
    validateParams("orders.create_simple", {
      type: "drive_thru",
      lines: [{ ref: "Zinger", qty: 2 }],
    }).ok,
    false,
  );
  assert.equal(
    validateParams("orders.create_simple", {
      type: null,
      lines: [{ ref: "Zinger", qty: 1.5 }],
    }).ok,
    false,
  );
  assert.equal(
    validateParams("orders.create_simple", { type: null, lines: [] }).ok,
    false,
  );
});

test("validateParams: add_item prep minutes are 1–600 or null", () => {
  const base = { name: "Fries", price: 450, categoryRef: null };
  assert.equal(validateParams("menu.add_item", { ...base, prepMinutes: 15 }).ok, true);
  assert.equal(validateParams("menu.add_item", { ...base, prepMinutes: 0 }).ok, false);
  assert.equal(validateParams("menu.add_item", { ...base, prepMinutes: 601 }).ok, false);
});

test("validateParams: unknown action is rejected", () => {
  assert.equal(validateParams("menu.delete_everything", {}).ok, false);
});

// ---------------------------------------------------------------------
// Parsers — commands
// ---------------------------------------------------------------------

test("parse: Roman Urdu price change", () => {
  const p = parseCommand("Zinger ki price 400 kar do");
  assert.equal(p?.actionId, "menu.set_price");
  assert.deepEqual(p?.params, { itemRef: "Zinger", newPrice: 400 });
});

test("parse: English price change forms", () => {
  const a = parseCommand("set price of Zinger Burger to 400");
  assert.equal(a?.actionId, "menu.set_price");
  assert.deepEqual(a?.params, { itemRef: "Zinger Burger", newPrice: 400 });
  const b = parseCommand("Zinger price 400 kar do");
  assert.equal(b?.actionId, "menu.set_price");
  assert.deepEqual(b?.params, { itemRef: "Zinger", newPrice: 400 });
});

test("parse: stock entry that CONTAINS the low-stock phrase (khatam trap, command side)", () => {
  const p = parseCommand("coke ka stock khatam honay wala hai entry kar do 24 bottles");
  assert.equal(p?.actionId, "inventory.stock_in");
  assert.deepEqual(p?.params, {
    ingredientRef: "coke",
    qty: 24,
    unit: "bottle",
    unitCost: null,
  });
});

test("parse: stock entry with per-unit cost", () => {
  const p = parseCommand("Chicken stock entry kar do 10 kg Rs 500 per kg");
  assert.equal(p?.actionId, "inventory.stock_in");
  assert.deepEqual(p?.params, {
    ingredientRef: "Chicken",
    qty: 10,
    unit: "kg",
    unitCost: 500,
  });
});

test("parse: add-to-stock phrasing resolves the ingredient", () => {
  const p = parseCommand("add 24 coke bottles to stock");
  assert.equal(p?.actionId, "inventory.stock_in");
  assert.equal((p?.params as { ingredientRef: string }).ingredientRef, "coke");
  assert.equal((p?.params as { qty: number }).qty, 24);
});

test("parse: availability off/on, and storefront is NOT an item", () => {
  const off = parseCommand("Zinger band kar do");
  assert.equal(off?.actionId, "menu.set_availability");
  assert.deepEqual(off?.params, { itemRef: "Zinger", available: false });
  const on = parseCommand("Zinger chalu kar do");
  assert.deepEqual(on?.params, { itemRef: "Zinger", available: true });
  const store = parseCommand("online ordering band kar do");
  assert.equal(store?.actionId, "settings.storefront_toggle");
  assert.deepEqual(store?.params, { enabled: false });
  const storeOn = parseCommand("turn on online ordering");
  assert.deepEqual(storeOn?.params, { enabled: true });
});

test("parse: add item with category", () => {
  const p = parseCommand("naya item add kar do Loaded Fries price 450 category Fries");
  assert.equal(p?.actionId, "menu.add_item");
  assert.deepEqual(p?.params, {
    name: "Loaded Fries",
    price: 450,
    categoryRef: "Fries",
    prepMinutes: null,
  });
});

test("parse: natural takeaway order (items before the verb phrase)", () => {
  const p = parseCommand("2 zinger aur 1 mint margarita ka takeaway order bana do");
  assert.equal(p?.actionId, "orders.create_simple");
  assert.deepEqual(p?.params, {
    type: "takeaway",
    lines: [
      { ref: "zinger", qty: 2, variantRef: null },
      { ref: "mint margarita", qty: 1, variantRef: null },
    ],
    customerRef: null,
    deliveryAddress: null,
    deliveryFee: null,
  });
});

test("parse: canonical order with a variant (clarify re-send form)", () => {
  const p = parseCommand(
    "Takeaway order: 2 x Zinger Burger (Large), 1 x Mint Margarita",
  );
  assert.equal(p?.actionId, "orders.create_simple");
  assert.deepEqual(p?.params, {
    type: "takeaway",
    lines: [
      { ref: "Zinger Burger", qty: 2, variantRef: "Large" },
      { ref: "Mint Margarita", qty: 1, variantRef: null },
    ],
    customerRef: null,
    deliveryAddress: null,
    deliveryFee: null,
  });
});

test("parse: canonical delivery order with pipe segments", () => {
  const p = parseCommand(
    "Delivery order: 2 x Zinger Burger | customer: Ahmed 03001234567 | address: House 12, Street 3",
  );
  assert.equal(p?.actionId, "orders.create_simple");
  const params = p?.params as {
    type: string;
    customerRef: string;
    deliveryAddress: string;
  };
  assert.equal(params.type, "delivery");
  assert.equal(params.customerRef, "Ahmed 03001234567");
  assert.equal(params.deliveryAddress, "House 12, Street 3");
});

test("parse: buildOrderCommand round-trips through parseCommand", () => {
  const cmd = buildOrderCommand({
    type: "delivery",
    lines: [
      { ref: "Zinger Burger", qty: 2, variantRef: "Large" },
      { ref: "Mint Margarita", qty: 1, variantRef: null },
    ],
    customerRef: "Ahmed 03001234567",
    deliveryAddress: "House 12, Street 3",
    deliveryFee: 150,
  });
  const p = parseCommand(cmd);
  assert.equal(p?.actionId, "orders.create_simple");
  assert.deepEqual(p?.params, {
    type: "delivery",
    lines: [
      { ref: "Zinger Burger", qty: 2, variantRef: "Large" },
      { ref: "Mint Margarita", qty: 1, variantRef: null },
    ],
    customerRef: "Ahmed 03001234567",
    deliveryAddress: "House 12, Street 3",
    deliveryFee: 150,
  });
});

test("parse: customer lookup forms", () => {
  const a = parseCommand("customer Ahmed ka number dikhao");
  assert.equal(a?.actionId, "customers.lookup");
  assert.deepEqual(a?.params, { query: "Ahmed" });
  const b = parseCommand("find customer 03001234567");
  assert.deepEqual(b?.params, { query: "03001234567" });
});

test("parse: order status + today's list are read actions", () => {
  const s = parseCommand("order 12 ka status kya hai");
  assert.equal(s?.actionId, "orders.status");
  assert.deepEqual(s?.params, { orderNumber: 12 });
  const l = parseCommand("aaj ke orders dikhao");
  assert.equal(l?.actionId, "orders.list_today");
});

test("parse: campaign toggle is recognised (and the registry action is live)", () => {
  const p = parseCommand("Weekend Deal campaign on kar do");
  assert.equal(p?.actionId, "promotions.set_active");
  assert.deepEqual(p?.params, { campaignRef: "Weekend Deal", active: true });
  const off = parseCommand("campaign Weekend Deal band kar do");
  assert.equal(off?.actionId, "promotions.set_active");
  assert.deepEqual(off?.params, { campaignRef: "Weekend Deal", active: false });
  // The clarify options the server offers re-send exactly this shape.
  const opt = parseCommand("Weekend Deal campaign off kar do");
  assert.equal(opt?.actionId, "promotions.set_active");
  assert.deepEqual(opt?.params, { campaignRef: "Weekend Deal", active: false });
});

test("parse: Urdu digits normalise", () => {
  assert.equal(normalizeDigits("۴۰۰"), "400");
  const p = parseCommand("Zinger ki price ۴۰۰ kar do");
  assert.equal(p?.actionId, "menu.set_price");
  assert.deepEqual(p?.params, { itemRef: "Zinger", newPrice: 400 });
});

// ---------------------------------------------------------------------
// Parsers — the traps: questions must stay questions
// ---------------------------------------------------------------------

test("parse: low-stock QUESTION is not a command (khatam trap, question side)", () => {
  assert.equal(parseCommand("Stock mein kya khatam honay wala hai?"), null);
  assert.equal(parseCommand("stock khatam honay wala hai"), null);
});

test("parse: sales questions are not commands", () => {
  assert.equal(parseCommand("aaj ki sale kitni hai"), null);
  assert.equal(parseCommand("Aaj ki sale kitni hai?"), null);
  assert.equal(parseCommand("sab se zyada kya bika"), null);
});

test("parse: accounting word 'khata' alone is not a command", () => {
  assert.equal(parseCommand("khata dikhao"), null);
  assert.equal(parseCommand("mera khata kya hai"), null);
});

test("parse: 'add item' is not a stock entry (stock word is mandatory)", () => {
  const p = parseCommand("add new item Loaded Fries for 450");
  assert.equal(p?.actionId, "menu.add_item");
});

test("parse: a waiter's open-orders question is not an order command", () => {
  assert.equal(parseCommand("mere open orders konsay hain?"), null);
  assert.equal(parseCommand("Mere open orders konsay hain?"), null);
});

test("parse: greetings and small talk parse to nothing", () => {
  assert.equal(parseCommand("hello"), null);
  assert.equal(parseCommand("shukriya"), null);
  assert.equal(parseCommand(""), null);
});

// ---------------------------------------------------------------------
// Bare hints + command smell
// ---------------------------------------------------------------------

test("bare hints: command words without params give guidance, not silence", () => {
  assert.equal(parseCommand("price badlo"), null);
  assert.equal(parseBareHint("price badlo"), "menu.set_price");
  assert.equal(parseBareHint("stock entry"), "inventory.stock_in");
  assert.equal(parseBareHint("order banao"), "orders.create_simple");
  assert.equal(parseBareHint("aaj ki sale kitni hai"), null);
});

test("looksLikeCommand gates the model fallback", () => {
  assert.equal(looksLikeCommand("Zinger ki price 400 kar do"), true);
  assert.equal(looksLikeCommand("aaj ki sale kitni hai?"), false);
  assert.equal(looksLikeCommand("Stock mein kya khatam honay wala hai?"), false);
  assert.equal(looksLikeCommand("add a new burger in the menu please"), true);
});

// ---------------------------------------------------------------------
// customers.lookup shape gate (Avatar 2.0 Phase 2A, owner defect
// 17 Oct 2026): a sentence that merely contains the word "customer"
// is conversation, never a lookup. Only lookup-SHAPED requests parse.
// ---------------------------------------------------------------------

test("lookup: the slow-day advice sentence is NOT a customer lookup", () => {
  assert.equal(
    parseCommand(
      "Assalam o Alaikum! Aaj restaurant bohat slow hai, customers barhane ke liye kuch mashwara do",
    ),
    null,
  );
  assert.equal(
    parseCommand("customers barhane ke liye kuch ideas do"),
    null,
  );
});

test("lookup: genuine lookup shapes still parse", () => {
  const byName = parseCommand("customer Ahmed ka number batao");
  assert.equal(byName?.actionId, "customers.lookup");
  assert.equal(
    (byName?.params as { query: string }).query,
    "Ahmed",
  );
  const byPhone = parseCommand("find customer 03001234567");
  assert.equal(byPhone?.actionId, "customers.lookup");
  assert.equal(
    (byPhone?.params as { query: string }).query,
    "03001234567",
  );
  const bare = parseCommand("customer Ahmed");
  assert.equal(bare?.actionId, "customers.lookup");
  const naam = parseCommand("Ahmed naam ka customer dhundo");
  assert.equal(naam?.actionId, "customers.lookup");
  assert.equal((naam?.params as { query: string }).query, "Ahmed");
});

test("lookup: isLookupQuery separates names from sentences", () => {
  assert.equal(isLookupQuery("Ahmed Khan"), true);
  assert.equal(isLookupQuery("03001234567"), true);
  assert.equal(isLookupQuery("barhane ke liye kuch mashwara do"), false);
  assert.equal(isLookupQuery("ahmed ka number kya hai?"), false);
  assert.equal(isLookupQuery("one two three four five"), false);
});
