import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isPlainUsername,
  parseLoginFileOwnerEntry,
  parseRecoveryCreate,
  parseRecoveryReset,
  rewriteLoginFileOwner,
} from "./offline-owner-recovery";

test("create: plain username rule — no @, no spaces, min 3", () => {
  assert.equal(isPlainUsername("waqas"), true);
  assert.equal(isPlainUsername("shop.owner"), true);
  assert.equal(isPlainUsername("waqas@x"), false);
  assert.equal(isPlainUsername("wa qas"), false);
  assert.equal(isPlainUsername("ab"), false);
});

test("create parse: valid input passes, bad PIN/password refused", () => {
  const ok = parseRecoveryCreate({
    fullName: "Waqas Ahmed",
    username: "ShopOwner",
    password: "pass9",
    pin: "4321",
  });
  assert.ok("input" in ok);
  if ("input" in ok) assert.equal(ok.input.username, "shopowner");
  assert.ok("error" in parseRecoveryCreate({
    fullName: "Waqas", username: "waqas", password: "pass9", pin: "1234567",
  }));
  assert.ok("error" in parseRecoveryCreate({
    fullName: "Waqas", username: "waqas", password: "pass9", pin: "43a1",
  }));
  // 1-digit PIN bhi qabool hai (owner Dec 31, 2026: PIN simple,
  // ek digit se bhi khule).
  const oneDigit = parseRecoveryCreate({
    fullName: "Waqas", username: "waqas", password: "pass9", pin: "0",
  });
  assert.ok("input" in oneDigit);
  assert.ok("error" in parseRecoveryCreate({
    fullName: "Waqas", username: "waqas", password: "pw", pin: "4321",
  }));
  assert.ok("error" in parseRecoveryCreate({
    fullName: "Waqas", username: "waqas@live", password: "pass9", pin: "4321",
  }));
});

test("reset parse: dono methods ki apni shartein", () => {
  const file = parseRecoveryReset({
    method: "file", filePassword: "OldPass1", filePin: "1234",
    newPassword: "NewPass1", newPin: "9876",
  });
  assert.ok("input" in file);
  assert.ok("error" in parseRecoveryReset({
    method: "file", filePassword: "", filePin: "1234",
    newPassword: "NewPass1", newPin: "9876",
  }));
  const live = parseRecoveryReset({
    method: "live", liveUsername: "waqas", livePassword: "LivePass1",
    newPassword: "NewPass1", newPin: "9876",
  });
  assert.ok("input" in live);
  assert.ok("error" in parseRecoveryReset({
    method: "live", liveUsername: "waqas", livePassword: "",
    newPassword: "NewPass1", newPin: "9876",
  }));
  assert.ok("error" in parseRecoveryReset({ method: "open" }));
});

test("login.txt owner entry: label se pehchan, plain username bhi", () => {
  const text = [
    "Alkareem Cash and Carry offline login (this PC only — do not share)",
    "Waqas (Owner): shopowner / OwnerPass9! / PIN 7777",
    "Counter 1: counter@offline.local / CounterPass7! / PIN 1234",
  ].join("\n");
  const entry = parseLoginFileOwnerEntry(text);
  assert.equal(entry?.identifier, "shopowner");
  assert.equal(entry?.password, "OwnerPass9!");
  assert.equal(entry?.pin, "7777");
  assert.equal(parseLoginFileOwnerEntry("Counter 1: c / p / PIN 1234"), null);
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
    pin: "2222",
  });
  assert.ok(out.includes("Waqas (Owner): waqas / NewPass1 / PIN 2222"));
  assert.ok(out.includes("Counter 1: counter@offline.local / CounterPass7! / PIN 1234"));
  assert.ok(!out.includes("OldPass1"));
  // Owner line na ho to nayi line jud jati hai.
  const appended = rewriteLoginFileOwner("Counter 1: c / p / PIN 1234", {
    identifier: "waqas",
    password: "NewPass1",
    pin: "2222",
    label: "Waqas (Owner)",
  });
  assert.ok(appended.includes("Waqas (Owner): waqas / NewPass1 / PIN 2222"));
});

test("login.txt owner entry: haath se likhi mukhtalif format bhi parhi jati hai (owner Dec 31)", () => {
  // PIN word ke baghair, sirf digits aakhir mein.
  const a = parseLoginFileOwnerEntry("Waqas (Owner): owner@offline.local / WaqasPass7! / 0");
  assert.equal(a?.identifier, "owner@offline.local");
  assert.equal(a?.pin, "0");
  // Pipe separators + "pin:" shakal.
  const b = parseLoginFileOwnerEntry("Owner: waqas | LivePass1 | pin: 5");
  assert.equal(b?.identifier, "waqas");
  assert.equal(b?.pin, "5");
  // Rewrite bhi tolerant line ko pehchan kar wahi line badalta hai.
  const out = rewriteLoginFileOwner("Waqas (Owner): owner@offline.local / WaqasPass7! / 0", {
    identifier: "owner@offline.local",
    password: "NewPass1",
    pin: "7",
  });
  assert.ok(out.includes("Waqas (Owner): owner@offline.local / NewPass1 / PIN 7"));
});

test("reset parse: 1-digit file PIN aur naya PIN bhi qabool", () => {
  const r = parseRecoveryReset({
    method: "file", filePassword: "OldPass1", filePin: "0",
    newPassword: "NewPass1", newPin: "3",
  });
  assert.ok("input" in r);
});
