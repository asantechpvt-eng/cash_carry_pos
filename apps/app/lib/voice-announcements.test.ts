// Unit tests for the SPOKEN ANNOUNCEMENTS (19 Oct 2026):
//   (c) an order-paid notification becomes an announcement built
//       from the event's REAL figures (order number + amount read
//       out of the notification's own title/body);
//   (e) the announcement language is a SETTING: English by
//       default, Urdu when the device is set to Urdu — end to end
//       at the pure layer (template in the chosen language, spoken
//       via that language's TTS path; Urdu figures in Urdu digits
//       for the Urdu voice).
// Run: node --test lib/voice-announcements.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ANNOUNCEMENT_LANG,
  announcementForNotification,
  announcementSpeaksForKind,
  spokenGreeting,
  testVoiceLine,
  toUrduDigits,
} from "./voice-announcements.ts";
import { parseAvatarPrefs, defaultAvatarPrefs } from "./avatar-prefs.ts";
import { containsUrduScript, speechPathFor } from "./speech-text.ts";

const PAID = {
  kind: "order_paid",
  title: "Order #123 paid",
  body: "Rs 2,106.00 received via Cash.",
};

test("(c) order paid → announcement with the event's real amount", () => {
  assert.equal(
    announcementForNotification(PAID, "en"),
    "Order 123 paid. Rs 2,106 received.",
  );
  // No amount in the row → no invented figure.
  assert.equal(
    announcementForNotification(
      { kind: "order_paid", title: "Order #9 paid", body: "" },
      "en",
    ),
    "Order 9 paid.",
  );
});

test("the headline kinds announce in English with their figures", () => {
  assert.match(
    announcementForNotification(
      { kind: "online_order", title: "New online order #45", body: "" },
      "en",
    )!,
    /New online order received\. Order 45\./,
  );
  assert.match(
    announcementForNotification(
      {
        kind: "order_refunded",
        title: "Order #7 refunded",
        body: "Rs 950.00 — refunded with a supervisor's PIN approval.",
      },
      "en",
    )!,
    /Order 7 was refunded\. Rs 950 was returned\./,
  );
  assert.match(
    announcementForNotification(
      { kind: "order_voided", title: "Order #7 voided", body: "Rs 300.00 — voided." },
      "en",
    )!,
    /Order 7 was voided\./,
  );
  assert.ok(
    announcementForNotification(
      { kind: "staff_self_order_pending", title: "x", body: "" },
      "en",
    ),
  );
  assert.ok(
    announcementForNotification(
      { kind: "bill_requested", title: "Bill requested — Order #31", body: "" },
      "en",
    )?.includes("31"),
  );
  assert.ok(
    announcementForNotification(
      { kind: "low_stock", title: "Chicken low", body: "" },
      "en",
    ),
  );
  assert.equal(
    announcementForNotification({ kind: "totally_unknown", title: "x", body: "" }, "en"),
    null,
  );
  assert.equal(announcementSpeaksForKind("order_paid"), true);
  assert.equal(announcementSpeaksForKind("totally_unknown"), false);
  // Registry contract (merged notification-kinds): only kinds with
  // `voice: true` are spoken. stock_out / kds_new / order_ready are
  // registered but NOT voice-flagged, so Asan stays silent for them.
  assert.equal(announcementSpeaksForKind("stock_out"), false);
  assert.equal(announcementSpeaksForKind("kds_new"), false);
  assert.equal(
    announcementForNotification({ kind: "stock_out", title: "Out", body: "" }, "en"),
    null,
  );
});

test("(e) default announcement language is English when nothing is set", () => {
  assert.equal(DEFAULT_ANNOUNCEMENT_LANG, "en");
  assert.equal(defaultAvatarPrefs().announceLang, "en");
  assert.equal(parseAvatarPrefs(null).announceLang, "en");
  // …and voice announcements default OFF/mute (owner order,
  // 14 Dec 2026: "iski voice bydefault mute rkho").
  assert.equal(defaultAvatarPrefs().voice, false);
  assert.equal(parseAvatarPrefs(null).voice, false);
  assert.equal(parseAvatarPrefs("{}").voice, false);
  // Stored explicit choices are respected (the default only
  // fills gaps): ON stays ON, OFF stays OFF.
  assert.equal(
    parseAvatarPrefs(JSON.stringify({ voice: true })).voice,
    true,
  );
  assert.equal(
    parseAvatarPrefs(JSON.stringify({ voice: false })).voice,
    false,
  );
  // A stored Urdu choice round-trips; junk degrades to English.
  assert.equal(
    parseAvatarPrefs(JSON.stringify({ announceLang: "ur" })).announceLang,
    "ur",
  );
  assert.equal(
    parseAvatarPrefs(JSON.stringify({ announceLang: "roman" })).announceLang,
    "en",
  );
});

test("(e) the setting switches the announcement end to end", () => {
  const prefs = parseAvatarPrefs(JSON.stringify({ announceLang: "ur" }));
  const ur = announcementForNotification(PAID, prefs.announceLang)!;
  // Urdu template, Urdu script, real figures in Urdu digits.
  assert.ok(containsUrduScript(ur), ur);
  assert.ok(ur.includes(toUrduDigits("123")), ur);
  assert.ok(ur.includes(toUrduDigits("2,106")), ur);
  assert.ok(!/[0-9]/.test(ur), `no Latin digits in the Urdu line: ${ur}`);
  // …and it takes the Urdu TTS path (Piper), while English takes
  // the English path (Piper when seeded, browser when learned down).
  assert.equal(speechPathFor(ur, { knownDown: false }, prefs.announceLang === "ur" ? "ur" : "en"), "piper");
  const en = announcementForNotification(PAID, "en")!;
  assert.ok(!containsUrduScript(en));
  assert.equal(speechPathFor(en, { knownDown: false }, "en"), "piper");
  assert.equal(
    speechPathFor(en, { knownDown: false, downLangs: new Set(["en"]) }, "en"),
    "browser",
  );
});

test("greeting and test lines exist in both languages", () => {
  assert.match(spokenGreeting("en"), /Asan/);
  assert.ok(containsUrduScript(spokenGreeting("ur")));
  assert.match(testVoiceLine("en"), /This is my voice/);
  assert.ok(containsUrduScript(testVoiceLine("ur")));
});

test("Urdu announcements for the other headline kinds", () => {
  for (const kind of [
    "online_order",
    "staff_self_order_pending",
    "bill_requested",
    "order_voided",
    "order_refunded",
    "low_stock",
  ]) {
    const line = announcementForNotification(
      { kind, title: "Order #5", body: "Rs 100.00" },
      "ur",
    )!;
    assert.ok(containsUrduScript(line), `${kind}: ${line}`);
  }
});
