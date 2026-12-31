import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isPlainUsername,
  parseLoginFileOwnerEntry,
  parseRecoveryCreate,
  parseRecoveryReset,
  rewriteLoginFileOwner,
} from "./offline-owner-recovery";

// PIN system removed (owner Dec 31, 2026): recovery is password
// only. login.txt lines are "Label: identifier / password"; a
// legacy trailing PIN segment in an old file is ignored.

test("create: plain username rule — no @, no spaces, min 3", () => {
  assert.equal(isPlainUsername("waqas"), true);
  assert.equal(isPlainUsername("shop.owner"), true);
  assert.equal(isPlainUsername("waqas@x"), false);
  assert.equal(isPlainUsername("wa qas"), false);
  assert.equal(isPlainUsername("ab"), false);
});

test("create parse: valid input passes, bad password/username refused", () => {
  const ok = parseRecoveryCreate({
    fullName: "Waqas Ahmed",
    username: "ShopOwner",
    password: "pass9",
  });
  assert.ok("input" in ok);
  if ("input" in ok) assert.equal(ok.input.username, "shopowner");
  assert.ok("error" in parseRecoveryCreate({
    fullName: "Waqas", username: "waqas", password: "pw",
  }));
  assert.ok("error" in parseRecoveryCreate({
    fullName: "Waqas", username: "waqas@live", password: "pass9",
  }));
  assert.ok("error" in parseRecoveryCreate({
    fullName: "W", username: "waqas", password: "pass9",
  }));
});

test("reset parse: dono methods ki apni shartein", () => {
  const file = parseRecoveryReset({
    method: "file", filePassword: "OldPass1",
    newPassword: "NewPass1",
  });
  assert.ok("input" in file);
  assert.ok("error" in parseRecoveryReset({
    method: "file", filePassword: "",
    newPassword: "NewPass1",
  }));
  const live = parseRecoveryReset({
    method: "live", liveUsername: "waqas", livePassword: "LivePass1",
    newPassword: "NewPass1",
  });
  assert.ok("input" in live);
  assert.ok("error" in parseRecoveryReset({
    method: "live", liveUsername: "waqas", livePassword: "",
    newPassword: "NewPass1",
  }));
  assert.ok("error" in parseRecoveryReset({
    method: "file", filePassword: "OldPass1", newPassword: "pw",
  }));
  assert.ok("error" in parseRecoveryReset({ method: "open" }));
});

test("login.txt owner entry: label se pehchan, plain username bhi", () => {
  const text = [
    "Alkareem Cash and Carry offline login (this PC only — do not share)",
    "Waqas (Owner): shopowner / OwnerPass9!",
    "Counter 1: counter@offline.local / CounterPass7!",
  ].join("\n");
  const entry = parseLoginFileOwnerEntry(text);
  assert.equal(entry?.identifier, "shopowner");
  assert.equal(entry?.password, "OwnerPass9!");
  assert.equal(parseLoginFileOwnerEntry("Counter 1: c / p"), null);
});

test("login.txt owner entry: legacy PIN segment ignore hota hai", () => {
  const text = [
    "Waqas (Owner): shopowner / OwnerPass9! / PIN 7777",
    "Counter 1: counter@offline.local / CounterPass7! / PIN 1234",
  ].join("\n");
  const entry = parseLoginFileOwnerEntry(text);
  assert.equal(entry?.identifier, "shopowner");
  assert.equal(entry?.password, "OwnerPass9!");
});

test("login.txt rewrite: sirf owner line badalti hai, counters waisay ke waisay", () => {
  const text = [
    "Header line",
    "Waqas (Owner): owner@offline.local / OldPass1 / PIN 1111",
    "Counter 1: counter@offline.local / CounterPass7! / PIN 1234",
    "",
  ].join("\n");
  const out = rewriteLoginFileOwner(text, {
    identifier: "waqas",
    password: "NewPass1",
  });
  assert.ok(out.includes("Waqas (Owner): waqas / NewPass1"));
  assert.ok(!out.includes("PIN 2222"));
  // Counter line byte-for-byte mehfooz (uska legacy segment bhi).
  assert.ok(out.includes("Counter 1: counter@offline.local / CounterPass7! / PIN 1234"));
  assert.ok(!out.includes("OldPass1"));
  // Owner line na ho to nayi line jud jati hai.
  const appended = rewriteLoginFileOwner("Counter 1: c / p / PIN 1234", {
    identifier: "waqas",
    password: "NewPass1",
    label: "Waqas (Owner)",
  });
  assert.ok(appended.includes("Waqas (Owner): waqas / NewPass1"));
});

test("login.txt owner entry: haath se likhi mukhtalif format bhi parhi jati hai (owner Dec 31)", () => {
  // Legacy: aakhir mein sirf digits (purana PIN) — ignore.
  const a = parseLoginFileOwnerEntry("Waqas (Owner): owner@offline.local / WaqasPass7! / 0");
  assert.equal(a?.identifier, "owner@offline.local");
  assert.equal(a?.password, "WaqasPass7!");
  // Pipe separators + "pin:" shakal — segment ignore.
  const b = parseLoginFileOwnerEntry("Owner: waqas | LivePass1 | pin: 5");
  assert.equal(b?.identifier, "waqas");
  assert.equal(b?.password, "LivePass1");
  // Rewrite bhi tolerant line ko pehchan kar wahi line badalta hai.
  const out = rewriteLoginFileOwner("Waqas (Owner): owner@offline.local / WaqasPass7! / 0", {
    identifier: "owner@offline.local",
    password: "NewPass1",
  });
  assert.ok(out.includes("Waqas (Owner): owner@offline.local / NewPass1"));
});
