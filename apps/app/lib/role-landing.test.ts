// Unit tests for the staff role landing map (lib/role-landing.ts).
// Run: node --test lib/role-landing.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { roleLandingPath } from "./role-landing.ts";

const ALL_ON = { waiter: true, kds: true, rider: true };

test("each staff role lands on its work screen", () => {
  assert.equal(roleLandingPath("cashier", ALL_ON), "/till");
  assert.equal(roleLandingPath("waiter", ALL_ON), "/waiter");
  assert.equal(roleLandingPath("kitchen", ALL_ON), "/kds");
  assert.equal(roleLandingPath("rider", ALL_ON), "/rider");
});

test("owner and supervisor land on Home", () => {
  assert.equal(roleLandingPath("owner", ALL_ON), "/");
  assert.equal(roleLandingPath("supervisor", ALL_ON), "/");
});

test("the purchaser lands on the Demands book while the section module is on", () => {
  assert.equal(roleLandingPath("purchaser", ALL_ON), "/demands");
  assert.equal(roleLandingPath("purchaser", null), "/demands");
  assert.equal(roleLandingPath("Purchaser", { desi_section_inventory: true }), "/demands");
});

test("the purchaser falls back to Home when the section module is off (his APIs would 403)", () => {
  assert.equal(roleLandingPath("purchaser", { desi_section_inventory: false }), "/");
  // A retail tenant never routes a purchaser to a restaurant screen —
  // Phase 4 (168) sends him to the retail Purchases page instead.
  assert.equal(roleLandingPath("purchaser", ALL_ON, "retail"), "/retail/purchases");
});

test("section_staff lands on My Section while the section module is on", () => {
  assert.equal(roleLandingPath("section_staff", ALL_ON), "/my-section");
  assert.equal(roleLandingPath("section_staff", null), "/my-section");
  assert.equal(
    roleLandingPath("Section_Staff", { desi_section_inventory: true }),
    "/my-section",
  );
});

test("section_staff falls back to Home when the section module is off", () => {
  assert.equal(
    roleLandingPath("section_staff", { desi_section_inventory: false }),
    "/",
  );
  // A retail tenant never routes section staff to a restaurant screen.
  assert.equal(roleLandingPath("section_staff", ALL_ON, "retail"), "/");
});

test("the accountant lands on the Accounting Dashboard, whatever the feature set", () => {
  // The dashboard is role+PIN gated, not feature-gated — like the
  // cashier's till, there is no feature fallback.
  assert.equal(roleLandingPath("accountant", ALL_ON), "/owner-dashboard");
  assert.equal(roleLandingPath("accountant", null), "/owner-dashboard");
  assert.equal(roleLandingPath("Accountant", {}), "/owner-dashboard");
});

test("unknown / missing roles fall back to Home", () => {
  assert.equal(roleLandingPath(null, ALL_ON), "/");
  assert.equal(roleLandingPath(undefined, ALL_ON), "/");
  assert.equal(roleLandingPath("", ALL_ON), "/");
  assert.equal(roleLandingPath("manager", ALL_ON), "/");
});

test("role names are case-insensitive (DB returns lower, be safe)", () => {
  assert.equal(roleLandingPath("Cashier", ALL_ON), "/till");
  assert.equal(roleLandingPath("WAITER", ALL_ON), "/waiter");
});

test("a switched-off module falls back to Home instead of a 403 screen", () => {
  assert.equal(roleLandingPath("waiter", { ...ALL_ON, waiter: false }), "/");
  assert.equal(roleLandingPath("kitchen", { ...ALL_ON, kds: false }), "/");
  assert.equal(roleLandingPath("rider", { ...ALL_ON, rider: false }), "/");
});

test("the till has no feature gate — cashier always lands there", () => {
  assert.equal(roleLandingPath("cashier", { waiter: false, kds: false, rider: false }), "/till");
  assert.equal(roleLandingPath("cashier", null), "/till");
});

test("an absent feature set means enabled (platform absence-means-enabled)", () => {
  assert.equal(roleLandingPath("waiter", null), "/waiter");
  assert.equal(roleLandingPath("kitchen", undefined), "/kds");
  assert.equal(roleLandingPath("rider", {}), "/rider");
});

test("a retail cashier lands on the retail counter, never the restaurant till", () => {
  assert.equal(roleLandingPath("cashier", ALL_ON, "retail"), "/retail/counter");
  assert.equal(roleLandingPath("Cashier", ALL_ON, "retail"), "/retail/counter");
  // Absent feature set = retail_counter enabled (absence-means-enabled).
  assert.equal(roleLandingPath("cashier", null, "retail"), "/retail/counter");
});

test("a retail counter (Counter 1/2) lands seedha on the till", () => {
  for (const type of ["retail", "bakery", "department_store"]) {
    assert.equal(roleLandingPath("counter", ALL_ON, type), "/retail/counter", type);
    assert.equal(roleLandingPath("Counter", null, type), "/retail/counter", type);
    assert.equal(
      roleLandingPath("counter", { retail_counter: false }, type),
      "/",
      type,
    );
  }
});

test("a retail cashier with the counter switched off falls back to Home", () => {
  assert.equal(
    roleLandingPath("cashier", { retail_counter: false }, "retail"),
    "/",
  );
});

test("retail tenants never land on restaurant work screens", () => {
  assert.equal(roleLandingPath("waiter", ALL_ON, "retail"), "/");
  assert.equal(roleLandingPath("kitchen", ALL_ON, "retail"), "/");
  assert.equal(roleLandingPath("rider", ALL_ON, "retail"), "/");
  assert.equal(roleLandingPath("owner", ALL_ON, "retail"), "/");
  assert.equal(roleLandingPath("supervisor", ALL_ON, "retail"), "/");
  assert.equal(roleLandingPath(null, ALL_ON, "retail"), "/");
});

test("an explicit restaurant business type keeps the restaurant matrix", () => {
  assert.equal(roleLandingPath("cashier", ALL_ON, "restaurant"), "/till");
  assert.equal(roleLandingPath("waiter", ALL_ON, "restaurant"), "/waiter");
  assert.equal(roleLandingPath("kitchen", ALL_ON, "restaurant"), "/kds");
  assert.equal(roleLandingPath("rider", ALL_ON, "restaurant"), "/rider");
  assert.equal(
    roleLandingPath("waiter", { ...ALL_ON, waiter: false }, "restaurant"),
    "/",
  );
});

// ---- Phase B/D1 (154): bakery + department_store landing -----------

test("a bakery cashier lands on the retail counter, never the restaurant till", () => {
  assert.equal(roleLandingPath("cashier", ALL_ON, "bakery"), "/retail/counter");
  assert.equal(roleLandingPath("Cashier", ALL_ON, "bakery"), "/retail/counter");
  // Absent feature set = retail_counter enabled (absence-means-enabled).
  assert.equal(roleLandingPath("cashier", null, "bakery"), "/retail/counter");
});

test("a department-store cashier lands on the retail counter, never the restaurant till", () => {
  assert.equal(roleLandingPath("cashier", ALL_ON, "department_store"), "/retail/counter");
  assert.equal(roleLandingPath("Cashier", ALL_ON, "department_store"), "/retail/counter");
  assert.equal(roleLandingPath("cashier", null, "department_store"), "/retail/counter");
});

test("bakery and department-store owners and supervisors land on the retail dashboard", () => {
  // The D1 task's explicit landing rule for the two new types —
  // plain retail owners still settle on Home (see the retail test
  // above), so retail behaviour is untouched.
  for (const type of ["bakery", "department_store"] as const) {
    assert.equal(roleLandingPath("owner", ALL_ON, type), "/retail/dashboard", type);
    assert.equal(roleLandingPath("supervisor", ALL_ON, type), "/retail/dashboard", type);
    assert.equal(roleLandingPath("Owner", ALL_ON, type), "/retail/dashboard", type);
    assert.equal(roleLandingPath("owner", null, type), "/retail/dashboard", type);
  }
});

test("bakery and department-store cashiers and owners fall back to Home when the counter is switched off", () => {
  for (const type of ["bakery", "department_store"] as const) {
    assert.equal(roleLandingPath("cashier", { retail_counter: false }, type), "/", type);
    assert.equal(roleLandingPath("owner", { retail_counter: false }, type), "/", type);
    assert.equal(roleLandingPath("supervisor", { retail_counter: false }, type), "/", type);
  }
});

test("bakery and department-store tenants never land on restaurant work screens", () => {
  for (const type of ["bakery", "department_store"] as const) {
    assert.equal(roleLandingPath("waiter", ALL_ON, type), "/", type);
    assert.equal(roleLandingPath("kitchen", ALL_ON, type), "/", type);
    assert.equal(roleLandingPath("rider", ALL_ON, type), "/", type);
    assert.equal(roleLandingPath("section_staff", ALL_ON, type), "/", type);
    assert.equal(roleLandingPath(null, ALL_ON, type), "/", type);
    // Phase 4 (168): the purchaser and the accountant have retail-
    // family work screens now (Purchases, Reports) — the
    // accountant's restaurant dashboard is still never a landing.
    assert.equal(roleLandingPath("purchaser", ALL_ON, type), "/retail/purchases", type);
    assert.equal(roleLandingPath("accountant", ALL_ON, type), "/retail/reports", type);
  }
});

// ---- Phase B/D4 (148/149): karigar landing ------------------------
// 169 — departments-as-sections: the karigar lands on his own
// department (My Section: his stock, his demands, his in-progress
// orders), not the shared production board.
test("a bakery karigar lands on his own section, never the counter", () => {
  assert.equal(roleLandingPath("karigar", ALL_ON, "bakery"), "/bakery/my-section");
  assert.equal(roleLandingPath("Karigar", ALL_ON, "bakery"), "/bakery/my-section");
  assert.equal(roleLandingPath("karigar", null, "bakery"), "/bakery/my-section");
  // Karkhana switched off → Home, never a screen whose APIs 403.
  assert.equal(roleLandingPath("karigar", { bakery_karkhana: false }, "bakery"), "/");
  // A department store has no karkhana: its karigar (if one were
  // created there) lands on Home.
  assert.equal(roleLandingPath("karigar", ALL_ON, "department_store"), "/");
  // Plain retail / restaurant tenants never land on the karkhana.
  assert.equal(roleLandingPath("karigar", ALL_ON, "retail"), "/");
  assert.equal(roleLandingPath("karigar", ALL_ON, "restaurant"), "/");
});

// ---- Phase 4 (168): retail-family role landings --------------------

test("Phase 4: salesman, stock keeper, purchaser and accountant land on their retail-family work screens", () => {
  for (const type of ["retail", "bakery", "department_store"] as const) {
    assert.equal(roleLandingPath("salesman", ALL_ON, type), "/retail/counter", type);
    assert.equal(roleLandingPath("Salesman", ALL_ON, type), "/retail/counter", type);
    assert.equal(roleLandingPath("stock_keeper", ALL_ON, type), "/retail/stock", type);
    assert.equal(roleLandingPath("purchaser", ALL_ON, type), "/retail/purchases", type);
    assert.equal(roleLandingPath("accountant", ALL_ON, type), "/retail/reports", type);
    assert.equal(roleLandingPath("salesman", null, type), "/retail/counter", type);
    assert.equal(roleLandingPath("stock_keeper", null, type), "/retail/stock", type);
  }
});

test("Phase 4: the new retail landings fall back to Home when their module is switched off", () => {
  for (const type of ["retail", "bakery", "department_store"] as const) {
    assert.equal(roleLandingPath("salesman", { retail_counter: false }, type), "/", type);
    assert.equal(roleLandingPath("stock_keeper", { retail_catalog: false }, type), "/", type);
    assert.equal(roleLandingPath("purchaser", { retail_catalog: false }, type), "/", type);
    assert.equal(roleLandingPath("accountant", { retail_catalog: false }, type), "/", type);
  }
});

test("Phase 4: restaurant landings are unchanged for the new roles", () => {
  // A restaurant tenant has no retail work screens: the new roles
  // fall through to Home, exactly like any unknown role.
  assert.equal(roleLandingPath("salesman", ALL_ON, "restaurant"), "/");
  assert.equal(roleLandingPath("stock_keeper", ALL_ON, "restaurant"), "/");
  assert.equal(roleLandingPath("salesman", ALL_ON), "/");
  assert.equal(roleLandingPath("stock_keeper", ALL_ON), "/");
});
