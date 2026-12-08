// Unit tests for the retail guidance module (Asan for Cash & Carry,
// owner order Dec 8 2026: the assistant must know the WHOLE
// software). Pure module — no DB, no model.
// Run: node --test --import ./test-loader.mjs lib/ai/retail-guidance.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detectRetailGuideTopic,
  detectRetailGuideTopicBare,
  findRetailMenuHint,
  retailGuidanceText,
  RETAIL_GUIDE_TOPICS,
  type GuideLang,
} from "./retail-guidance.ts";

const LANGS: GuideLang[] = ["en", "roman", "ur"];

const FORBIDDEN = /\b(restaurant|kkr|bakery|baker|karkhana)\b/i;

test("guidance covers the live retail surface (77 topics, unique ids)", () => {
  assert.equal(RETAIL_GUIDE_TOPICS.length, 77);
  const ids = RETAIL_GUIDE_TOPICS.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("every topic has all three languages, steps and keywords", () => {
  for (const topic of RETAIL_GUIDE_TOPICS) {
    for (const lang of LANGS) {
      assert.ok(topic.what[lang], `${topic.id} what.${lang}`);
      assert.ok(topic.steps[lang].length > 0, `${topic.id} steps.${lang}`);
      for (const step of topic.steps[lang]) {
        assert.ok(step.trim(), `${topic.id} step`);
      }
    }
    assert.ok(topic.keywords.length > 0, `${topic.id} keywords`);
    assert.ok(topic.menu.label, `${topic.id} menu label`);
    assert.ok(topic.menu.href.startsWith("/"), `${topic.id} menu href`);
  }
});

test("no topic mentions restaurant / KKR / bakery anywhere", () => {
  for (const topic of RETAIL_GUIDE_TOPICS) {
    const blob = [
      topic.id,
      topic.menu.label,
      ...LANGS.flatMap((l) => [topic.what[l], ...topic.steps[l]]),
      ...topic.keywords,
    ].join(" ");
    assert.doesNotMatch(blob, FORBIDDEN, topic.id);
  }
});

test("how-to asks route to the guide in English and Roman Urdu", () => {
  const pairs: [string, string][] = [
    ["how do i make a sale", "counter.make_sale"],
    ["sale kaise karun", "counter.make_sale"],
    ["bill kaise banate hain", "counter.make_sale"],
    ["how to add a new product", "products.add"],
    ["naya product kaise add karun", "products.add"],
    ["how do i close the day", "day_close"],
    ["din kaise band karun", "day_close"],
    ["branch kaise badlun", "branches.switch"],
    ["how to check stock", "stock.view"],
    ["khata customer ko udhaar kaise dun", "customers.khata"],
    ["sales report kaise dekhein", "reports.sales"],
    ["custom report kaise banayein", "reports.custom_builder"],
    ["audit report kaise dekhein", "reports.audit"],
    ["salary kaise nikle gi", "payroll.salary"],
    ["shop ka naam kaise badlun", "settings.business"],
    ["printer not connected kya karun", "counter.printer"],
    ["udhaar reminder kaise bhejun", "customers.reminders"],
    ["vendor schemes kya hain", "stock.view"],
    ["color scheme kaise badlun", "settings.color_scheme"],
  ];
  for (const [question, id] of pairs) {
    assert.equal(detectRetailGuideTopic(question)?.id, id, question);
  }
});

test("quantity asks never route to a guide (they stay figure questions)", () => {
  for (const q of [
    "how much stock do we have",
    "aaj kitni sale hui",
    "how many products are low on stock",
    "kitna cash hai",
  ]) {
    assert.equal(detectRetailGuideTopic(q), null, q);
  }
});

test("bare subjects route to the guide", () => {
  assert.equal(detectRetailGuideTopicBare("day close")?.id, "day_close");
  assert.equal(detectRetailGuideTopicBare("grn")?.id, "stock.grn");
  assert.equal(detectRetailGuideTopicBare("khata")?.id, "customers.khata");
  assert.equal(detectRetailGuideTopicBare("zzqxwv no such feature"), null);
});

test("unknown asks get an honest menu hint, never invented steps", () => {
  const hint = findRetailMenuHint("how do i do the thing with the stuff");
  // Any hint must point at a real menu location; no hint is also honest.
  if (hint) {
    assert.ok(hint.href.startsWith("/"));
    assert.ok(hint.label);
  }
  assert.equal(findRetailMenuHint("zzqxwv no such feature"), null);
});

test("composer renders all three languages with numbered steps", () => {
  const topic = RETAIL_GUIDE_TOPICS.find((t) => t.id === "counter.make_sale")!;
  for (const lang of LANGS) {
    const out = retailGuidanceText(topic, lang);
    assert.ok(out.includes(topic.what[lang]));
    assert.ok(out.includes("1."));
  }
});
