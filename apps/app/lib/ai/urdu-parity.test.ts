// Urdu-script parity tests (staging fix, 19 Oct 2026).
//
// The ai-guide-voice staging drive proved EN + Roman Urdu, but
// Urdu script failed end to end: price how-tos (2 phrasings) came
// back as a refusal or model gibberish about Till Sessions, a
// price ACTION intent got a refusal instead of guidance, an
// add-item how-to got gibberish, and the one covered keyword
// (پرنٹر) retrieved the right knowledge section but answered in
// ENGLISH. These tests pin the fix at the pure layer the ask
// route routes through:
//   * the six staging samples, re-created verbatim;
//   * every GUIDE topic recognised from a natural Urdu-script
//     phrasing, answered with the Urdu-script steps (English UI
//     labels intact — the owner's rule);
//   * Urdu-script action intents parsing like their EN/Roman
//     twins (the guide-only layer then answers with guidance);
//   * knowledge sections answering in Urdu script (bodyUr);
//   * no false positives: Urdu figure/status questions and
//     Latin text never land on the Urdu guide detector.
// The DB/model half needs no test here: guidanceText and the
// section bodies are the exact strings the route ships.
// Run: node --test lib/ai/urdu-parity.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBareHint, parseCommand } from "./parse.ts";
import {
  GUIDE_TOPICS,
  detectUrduGuideTopic,
  guidanceText,
} from "./guidance.ts";
import {
  KB_SECTIONS,
  kbBody,
  knowledgeBlock,
  retrieveKnowledge,
} from "./knowledge.ts";
import { containsUrduScript } from "../speech-text.ts";

// ---------------------------------------------------------------------
// The six staging samples, verbatim, with the outcome each must
// now have at the deterministic layer.
// ---------------------------------------------------------------------

test("staging sample 1 — price how-to, phrasing A → set_price guidance in Urdu", () => {
  const q = "آئٹم کی قیمت کیسے بدلوں؟";
  assert.equal(detectUrduGuideTopic(q), "menu.set_price");
  const text = guidanceText("menu.set_price", "ur")!;
  assert.ok(containsUrduScript(text));
  assert.match(text, /Menu/);
  assert.match(text, /Items/);
  assert.match(text, /Confirm & Save changes/);
});

test("staging sample 2 — price how-to, phrasing B (طریقہ) → set_price", () => {
  assert.equal(
    detectUrduGuideTopic("قیمت تبدیل کرنے کا طریقہ کیا ہے؟"),
    "menu.set_price",
  );
});

test("staging sample 3 — price how-to from the drive (b3) → set_price", () => {
  assert.equal(
    detectUrduGuideTopic("مینو آئٹم کی قیمت کیسے تبدیل کروں؟"),
    "menu.set_price",
  );
});

test("staging sample 4 — price ACTION intent parses like its EN/Roman twin", () => {
  const parsed = parseCommand("چکن کڑاہی کی قیمت 999 کر دو");
  assert.equal(parsed?.actionId, "menu.set_price");
  assert.equal(
    (parsed?.params as { newPrice?: number }).newPrice,
    999,
  );
  assert.equal(
    (parsed?.params as { itemRef?: string }).itemRef,
    "چکن کڑاہی",
  );
});

test("staging sample 5 — add-item how-to → add_item guidance in Urdu", () => {
  const q = "نیا آئٹم کیسے شامل کروں؟";
  assert.equal(detectUrduGuideTopic(q), "menu.add_item");
  const text = guidanceText("menu.add_item", "ur")!;
  assert.ok(containsUrduScript(text));
  assert.match(text, /Add item/);
});

test("staging sample 6 — پرنٹر question retrieves printing and answers in Urdu script", () => {
  const kb = retrieveKnowledge("پرنٹر سے سلپ کیسے نکالیں؟", "owner");
  assert.ok(kb.length > 0, "a section must be retrieved");
  assert.equal(kb[0].id, "printing");
  // The deterministic Urdu answer the route now ships:
  assert.ok(containsUrduScript(kb[0].bodyUr), "Urdu body must be Urdu script");
  assert.match(kb[0].bodyUr, /80mm/);
  // …and the block handed to any phrasing layer is the Urdu text.
  const block = knowledgeBlock(kb, "ur");
  assert.ok(containsUrduScript(block));
  assert.notEqual(block, knowledgeBlock(kb, "en"));
});

// ---------------------------------------------------------------------
// Full guide-topic parity: one natural Urdu-script phrasing per
// topic, and the Urdu steps name the same English labels as EN.
// ---------------------------------------------------------------------

const URDU_TOPIC_SAMPLES: { topic: string; q: string; label: RegExp }[] = [
  { topic: "menu.set_price", q: "زنگر برگر کی قیمت کیسے بدلیں؟", label: /Menu/ },
  { topic: "menu.set_availability", q: "آئٹم کیسے بند کریں؟", label: /Menu/ },
  { topic: "menu.add_item", q: "مینیو میں نیا آئٹم کیسے شامل کریں؟", label: /Add item/ },
  { topic: "menu.delete_item", q: "مینیو سے آئٹم کیسے حذف کریں؟", label: /Menu/ },
  { topic: "inventory.stock_in", q: "اسٹاک انٹری کیسے کریں؟", label: /Inventory/ },
  { topic: "orders.create_simple", q: "آرڈر کیسے بنائیں؟", label: /POS Till/ },
  { topic: "orders.void", q: "آرڈر کیسے منسوخ کریں؟", label: /Orders/ },
  { topic: "settings.storefront_toggle", q: "آن لائن آرڈرنگ کیسے بند کریں؟", label: /Storefront/ },
  { topic: "promotions.set_active", q: "پروموشن مہم کیسے چالو کریں؟", label: /Promotions/ },
];

test("every guide topic is recognised from a natural Urdu-script phrasing", () => {
  for (const { topic, q } of URDU_TOPIC_SAMPLES) {
    assert.equal(detectUrduGuideTopic(q), topic, `Urdu: ${q}`);
  }
  // The matrix really covers the whole topic set — no topic is
  // silently left without an Urdu path.
  assert.deepEqual(
    URDU_TOPIC_SAMPLES.map((s) => s.topic).sort(),
    Object.keys(GUIDE_TOPICS).sort(),
  );
});

test("Urdu guidance for every topic is Urdu script and names the EN labels", () => {
  for (const { topic, label } of URDU_TOPIC_SAMPLES) {
    const ur = guidanceText(topic, "ur")!;
    assert.ok(containsUrduScript(ur), `${topic}/ur must be Urdu script`);
    assert.match(ur, label, `${topic}/ur must name its screen`);
    assert.match(ur, /1\./, `${topic}/ur must be numbered steps`);
    // And the EN twin names the same screen (same content, mirrored).
    assert.match(guidanceText(topic, "en")!, label, `${topic}/en label`);
  }
});

test("imperative Urdu shapes also land on their topics (not just how-tos)", () => {
  assert.equal(detectUrduGuideTopic("آن لائن آرڈرنگ بند کر دو"), "settings.storefront_toggle");
  assert.equal(detectUrduGuideTopic("یہ آئٹم مینیو سے ہٹا دو"), "menu.delete_item");
  assert.equal(detectUrduGuideTopic("اسٹاک انٹری کر دو"), "inventory.stock_in");
});

// ---------------------------------------------------------------------
// Urdu-script action intents parse (guide-only answers them with
// guidance upstream); bare hints cover the verb-only shapes.
// ---------------------------------------------------------------------

test("Urdu add-item command parses with name and price", () => {
  const parsed = parseCommand("نیا آئٹم شامل کرو: لوڈڈ فرائز، قیمت 450");
  assert.equal(parsed?.actionId, "menu.add_item");
  assert.equal((parsed?.params as { name?: string }).name, "لوڈڈ فرائز");
  assert.equal((parsed?.params as { price?: number }).price, 450);
});

test("Urdu order command parses lines, quantities and type", () => {
  const parsed = parseCommand(
    "2 زنگر برگر اور 1 منٹ مارگریٹا کا ٹیک اوے آرڈر بنا دو",
  );
  assert.equal(parsed?.actionId, "orders.create_simple");
  const params = parsed?.params as {
    type?: string;
    lines?: { ref: string; qty: number }[];
  };
  assert.equal(params.type, "takeaway");
  assert.deepEqual(params.lines, [
    { ref: "زنگر برگر", qty: 2, variantRef: null },
    { ref: "منٹ مارگریٹا", qty: 1, variantRef: null },
  ]);
});

test("Urdu availability command still parses (pre-existing pattern)", () => {
  const parsed = parseCommand("زنگر برگر بند کر دو");
  assert.equal(parsed?.actionId, "menu.set_availability");
  assert.equal(
    (parsed?.params as { available?: boolean }).available,
    false,
  );
});

test("Urdu bare hints mirror the Latin ones", () => {
  assert.equal(parseBareHint("قیمت بدلو"), "menu.set_price");
  assert.equal(parseBareHint("اسٹاک انٹری کرو"), "inventory.stock_in");
  assert.equal(parseBareHint("نیا آرڈر بناؤ"), "orders.create_simple");
});

// ---------------------------------------------------------------------
// No false positives — figure / status / lookup questions in Urdu
// script, past-tense mentions, and Latin text stay off the
// detector (they keep their existing routes).
// ---------------------------------------------------------------------

test("Urdu figure and status questions are NOT guide topics", () => {
  for (const q of [
    "آج کی سیل کتنی ہے؟",
    "آئٹم کی قیمت کتنی ہے؟",
    "اسٹاک میں کیا ختم ہونے والا ہے؟",
    "آرڈر نمبر 5 کہاں ہے؟",
    "کسٹمر احمد کا نمبر بتائیں",
    "جو آرڈر بنایا تھا اس کا بل کتنا ہے؟",
    "پرنٹر میں کاغذ ختم ہو گیا ہے",
  ]) {
    assert.equal(detectUrduGuideTopic(q), null, `must not guide: ${q}`);
  }
});

test("Latin text never triggers the Urdu detector (no language flip)", () => {
  assert.equal(detectUrduGuideTopic("Menu item ki price kaisay change karun?"), null);
  assert.equal(detectUrduGuideTopic("How do I change the price of a menu item?"), null);
  assert.equal(detectUrduGuideTopic("Zinger Burger band kar do"), null);
  // Roman Urdu guidance stays Latin script, Urdu stays Urdu script.
  assert.ok(!containsUrduScript(guidanceText("menu.set_price", "roman")!));
  assert.ok(containsUrduScript(guidanceText("menu.set_price", "ur")!));
});

// ---------------------------------------------------------------------
// Knowledge base: every section carries an Urdu body; retrieval
// and role scoping work from Urdu-script questions.
// ---------------------------------------------------------------------

test("every knowledge section carries an Urdu-script body", () => {
  assert.ok(KB_SECTIONS.length >= 30);
  for (const s of KB_SECTIONS) {
    assert.ok(s.bodyUr && s.bodyUr.length > 40, `${s.id} missing bodyUr`);
    assert.ok(
      containsUrduScript(s.bodyUr),
      `${s.id} bodyUr must be Urdu script`,
    );
  }
});

test("Urdu knowledge questions retrieve and stay role-scoped", () => {
  const printing = retrieveKnowledge("رسید کیسے پرنٹ کریں؟", "cashier");
  assert.ok(printing.some((s) => s.id === "printing"));
  assert.ok(
    retrieveKnowledge("تنخواہ کیسے ملتی ہے؟", "owner").some(
      (s) => s.id === "payroll",
    ),
  );
  assert.ok(
    !retrieveKnowledge("تنخواہ کیسے ملتی ہے؟", "cashier").some(
      (s) => s.id === "payroll",
    ),
  );
  const menu = retrieveKnowledge("آئٹم کی قیمت کہاں سے بدلتی ہے؟", "owner");
  assert.ok(menu.some((s) => s.id === "menu_management"));
});

// ---------------------------------------------------------------------
// Roman Urdu KB parity (Audit v2 #11): a Roman Urdu question the
// knowledge base covers is answered from bodyRoman —
// deterministically, in the asker's own script — never from the
// English body. Pins the two audit failures verbatim.
// ---------------------------------------------------------------------

test("every knowledge section carries a Roman Urdu body", () => {
  assert.ok(KB_SECTIONS.length >= 30);
  for (const s of KB_SECTIONS) {
    assert.ok(s.bodyRoman && s.bodyRoman.length > 40, `${s.id} missing bodyRoman`);
    assert.ok(
      !containsUrduScript(s.bodyRoman),
      `${s.id} bodyRoman must be Latin script, not Urdu script`,
    );
  }
});

test("audit question 1 — receipt print kaise karun? → printing bodyRoman", () => {
  const kb = retrieveKnowledge("receipt print kaise karun?", "owner");
  assert.ok(kb.length > 0, "a section must be retrieved");
  assert.equal(kb[0].id, "printing");
  assert.match(kb[0].bodyRoman, /80mm/);
  assert.ok(!containsUrduScript(kb[0].bodyRoman));
  // The block handed to any phrasing layer is the Roman text, and
  // it differs from the English block.
  const block = knowledgeBlock(kb, "roman");
  assert.ok(block.includes(kb[0].bodyRoman));
  assert.notEqual(block, knowledgeBlock(kb, "en"));
});

test("audit question 2 — offline sale kesay hoti hai? → offline bodyRoman", () => {
  const kb = retrieveKnowledge("offline sale kesay hoti hai?", "owner");
  assert.ok(kb.length > 0, "a section must be retrieved");
  assert.equal(kb[0].id, "offline");
  assert.match(kb[0].bodyRoman, /AUTOMATICALLY/);
  assert.ok(!containsUrduScript(kb[0].bodyRoman));
});

test("kbBody mirrors the asker's language for all three scripts", () => {
  const s = KB_SECTIONS.find((x) => x.id === "printing")!;
  assert.equal(kbBody(s, "ur"), s.bodyUr);
  assert.equal(kbBody(s, "roman"), s.bodyRoman);
  assert.equal(kbBody(s, "en"), s.body);
  assert.equal(kbBody(s), s.body);
});
