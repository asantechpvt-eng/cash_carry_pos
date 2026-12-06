// Unit tests for the POS Knowledge Base retrieval (Avatar 2.0
// Phase 2A): the right section for the right question, for the
// right role. Run: node --test lib/ai/knowledge.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { retrieveKnowledge, knowledgeBlock } from "./knowledge.ts";

test("defect-2 question retrieves printing first, slips alongside", () => {
  const kb = retrieveKnowledge(
    "Receipt print karne ke liye paper size kya hona chahiye aur lambi slip ka masla aye to kya karna chahiye?",
    "owner",
  );
  assert.ok(kb.length >= 2, "expected at least printing + slips");
  assert.equal(kb[0].id, "printing");
  assert.ok(kb.some((s) => s.id === "slips"), "slips section expected");
  assert.match(knowledgeBlock(kb), /80mm x Receipt/);
});

test("slow-day advice retrieves the growth section for a manager", () => {
  const kb = retrieveKnowledge(
    "Aaj restaurant bohat slow hai, customers barhane ke liye kuch mashwara do",
    "owner",
  );
  assert.ok(kb.length >= 1);
  assert.equal(kb[0].id, "grow_business");
});

test("growth guidance is manager-scoped: a cashier does not get it", () => {
  const kb = retrieveKnowledge(
    "customers barhane ke liye mashwara do",
    "cashier",
  );
  assert.ok(!kb.some((s) => s.id === "grow_business"));
});

test("payroll knowledge is owner-only", () => {
  const q = "payroll kaise banti hai, salary kab milti hai?";
  assert.ok(retrieveKnowledge(q, "owner").some((s) => s.id === "payroll"));
  assert.ok(!retrieveKnowledge(q, "cashier").some((s) => s.id === "payroll"));
  assert.ok(
    !retrieveKnowledge(q, "supervisor").some((s) => s.id === "payroll"),
  );
});

test("Urdu-script keyword retrieves printing", () => {
  const kb = retrieveKnowledge("رسید کیسے پرنٹ کریں؟", "cashier");
  assert.ok(kb.some((s) => s.id === "printing"));
});

test("an unrelated question retrieves nothing", () => {
  assert.deepEqual(retrieveKnowledge("what is the weather today", "owner"), []);
});

// ---------------------------------------------------------------------
// Guide-only conversion (19 Oct 2026): the panel's English guide
// chips and their Roman Urdu equivalents must retrieve the SAME
// knowledge section — guidance parity across languages.
// ---------------------------------------------------------------------

test("guide chips retrieve their sections", () => {
  assert.equal(
    retrieveKnowledge("How do I add a menu item?", "owner")[0]?.id,
    "menu_management",
  );
  assert.equal(
    retrieveKnowledge("How does day close work?", "cashier")[0]?.id,
    "blind_close",
  );
  assert.equal(
    retrieveKnowledge("How do I give a discount?", "cashier")[0]?.id,
    "discounts",
  );
  assert.equal(
    retrieveKnowledge("How do I create an order?", "cashier")[0]?.id,
    "till_flow",
  );
  assert.equal(
    retrieveKnowledge("How do I request a bill?", "waiter")[0]?.id,
    "waiter_flow",
  );
  assert.equal(
    retrieveKnowledge("How do I mark a ticket ready?", "kitchen")[0]?.id,
    "kds",
  );
  assert.equal(
    retrieveKnowledge("How does rider settlement work?", "rider")[0]?.id,
    "delivery",
  );
});

test("knowledge parity: the Roman Urdu phrasing finds the same section", () => {
  const pairs: [string, string, string][] = [
    ["How do I add a menu item?", "naya item kesay add karte hain?", "menu_management"],
    ["How does day close work?", "session band karne ka tareeqa kya hai?", "blind_close"],
    ["How do I give a discount?", "bill par discount kesay lagate hain?", "discounts"],
  ];
  for (const [en, roman, id] of pairs) {
    assert.equal(retrieveKnowledge(en, "owner")[0]?.id, id, `EN: ${en}`);
    assert.ok(
      retrieveKnowledge(roman, "owner").some((s) => s.id === id),
      `RU: ${roman} must retrieve ${id}`,
    );
  }
});

test("the new sections are role-scoped like their screens", () => {
  // Waiters never get the accounting books; cashiers never get
  // floors & tables setup.
  assert.ok(
    !retrieveKnowledge("accounting journal ledger", "waiter").some(
      (s) => s.id === "accounting",
    ),
  );
  assert.ok(
    !retrieveKnowledge("add table floor setup", "cashier").some(
      (s) => s.id === "tables_floors",
    ),
  );
  assert.ok(
    retrieveKnowledge("add table floor setup", "owner").some(
      (s) => s.id === "tables_floors",
    ),
  );
});
