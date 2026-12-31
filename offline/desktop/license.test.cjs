// License unit tests — TEST keypair only, generated in-test.
// The real private key never enters the repo (owner keygen only).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, sign } = require("node:crypto");
const {
  verifyLicenseKey, evaluateLicense, machineCodeFrom, TRIAL_DAYS, inheritedLicenseStatus,
} = require("./license.cjs");

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const PUB = publicKey.export({ type: "spki", format: "pem" });
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const DAY = 86400;

function makeKey(payload, key = privateKey) {
  const bytes = Buffer.from(JSON.stringify(payload), "utf8");
  const sig = sign(null, bytes, key);
  return `AK1.${bytes.toString("base64url")}.${sig.toString("base64url")}`;
}
const trialPayload = {
  v: 1, shop: "Test Shop", plan: "trial",
  iat: NOW / 1000, exp: NOW / 1000 + 15 * DAY, id: "test-trial",
};
const monthPayload = {
  v: 1, shop: "Test Shop", plan: "month",
  iat: NOW / 1000, exp: NOW / 1000 + 30 * DAY, id: "test-month",
};

test("trial + month keys verify offline", () => {
  assert.equal(verifyLicenseKey(makeKey(trialPayload), { now: NOW, publicKeyPem: PUB }).ok, true);
  const m = verifyLicenseKey(makeKey(monthPayload), { now: NOW, publicKeyPem: PUB });
  assert.equal(m.ok, true);
  assert.equal(m.payload.plan, "month");
});

test("expired key is rejected as expired", () => {
  const r = verifyLicenseKey(makeKey(monthPayload), { now: NOW + 31 * DAY * 1000, publicKeyPem: PUB });
  assert.equal(r.ok, false);
  assert.equal(r.expired, true);
});

test("tampered payload / wrong signer / junk rejected", () => {
  const good = makeKey(monthPayload);
  const [prefix, , sig] = good.split(".");
  const forged = Buffer.from(JSON.stringify({ ...monthPayload, exp: monthPayload.exp + 365 * DAY })).toString("base64url");
  assert.equal(verifyLicenseKey(`${prefix}.${forged}.${sig}`, { now: NOW, publicKeyPem: PUB }).ok, false);
  const other = generateKeyPairSync("ed25519");
  assert.equal(verifyLicenseKey(makeKey(monthPayload, other.privateKey), { now: NOW, publicKeyPem: PUB }).ok, false);
  assert.equal(verifyLicenseKey("not-a-key", { now: NOW, publicKeyPem: PUB }).ok, false);
  assert.equal(verifyLicenseKey("", { now: NOW, publicKeyPem: PUB }).ok, false);
});

test("machine-bound key only works on that machine", () => {
  const code = machineCodeFrom(["PC1", "win32", "x64"]);
  const key = makeKey({ ...monthPayload, machine: code });
  assert.equal(verifyLicenseKey(key, { now: NOW, machineCode: code, publicKeyPem: PUB }).ok, true);
  assert.equal(verifyLicenseKey(key, { now: NOW, machineCode: "AAAA-BBBB-CCCC-DDDD", publicKeyPem: PUB }).ok, false);
  assert.match(code, /^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
});

test("no key: 15-day trial from first run, then locked (data safe)", () => {
  const start = evaluateLicense({}, { now: NOW, publicKeyPem: PUB });
  assert.equal(start.status, "trial");
  assert.equal(start.locked, false);
  assert.equal(start.daysLeft, TRIAL_DAYS);
  const day14 = evaluateLicense({ trialStartedAt: NOW }, { now: NOW + 14 * DAY * 1000, publicKeyPem: PUB });
  assert.equal(day14.locked, false);
  assert.equal(day14.daysLeft, 1);
  const day16 = evaluateLicense({ trialStartedAt: NOW }, { now: NOW + 16 * DAY * 1000, publicKeyPem: PUB });
  assert.equal(day16.status, "expired");
  assert.equal(day16.locked, true);
});

test("active month key, then expiry locks", () => {
  const state = { key: makeKey(monthPayload), trialStartedAt: NOW - 40 * DAY * 1000 };
  const active = evaluateLicense(state, { now: NOW, publicKeyPem: PUB });
  assert.equal(active.status, "active");
  assert.equal(active.plan, "month");
  assert.equal(active.daysLeft, 30);
  const expired = evaluateLicense(state, { now: NOW + 31 * DAY * 1000, publicKeyPem: PUB });
  assert.equal(expired.status, "expired");
  assert.equal(expired.locked, true);
});

test("counter inherits the main computer's license (owner Dec 31)", () => {
  // Licensed main: counter is licensed, nothing shows.
  const active = inheritedLicenseStatus({ status: "active", plan: "month", daysLeft: 24, expiresAt: 1799000000000 });
  assert.equal(active.status, "active");
  assert.equal(active.locked, false);
  assert.equal(active.daysLeft, 24);
  // Main in trial with days left: counter mirrors it exactly.
  const trial = inheritedLicenseStatus({ status: "trial", plan: "trial", daysLeft: 3, expiresAt: 1799000000000 });
  assert.equal(trial.status, "trial");
  assert.equal(trial.daysLeft, 3);
  assert.equal(trial.locked, false);
  // Main expired: counter shows the same locked state (the key
  // is entered on the main computer, not here).
  const expired = inheritedLicenseStatus({ status: "expired", plan: "month", daysLeft: 0, expiresAt: 1799000000000 });
  assert.equal(expired.locked, true);
  // No main answer yet / garbage: neutral, unlocked, and above
  // the 5-day warning line — a counter NEVER starts its own
  // trial and never shows its own trial bar.
  for (const none of [null, undefined, "x", { status: "free" }, { status: "active" }]) {
    const s = inheritedLicenseStatus(none);
    assert.equal(s.locked, false, String(JSON.stringify(none)));
    assert.ok(s.daysLeft > 5, String(JSON.stringify(none)));
  }
});

test("clock set back more than a day locks with clock status", () => {
  const state = { key: makeKey(monthPayload), lastSeenAt: NOW };
  const back = evaluateLicense(state, { now: NOW - 3 * DAY * 1000, publicKeyPem: PUB });
  assert.equal(back.status, "clock");
  assert.equal(back.locked, true);
  // Small clock drift (hours) never locks a paying shop.
  const drift = evaluateLicense(state, { now: NOW - 3 * 3600 * 1000, publicKeyPem: PUB });
  assert.equal(drift.locked, false);
});
