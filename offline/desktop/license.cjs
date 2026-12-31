// License keys (owner Dec 16, 2026): 15-day trial key + 1-month
// key, offline verify, expiry lock screen, data kabhi delete nahi.
//
// A key is Ed25519-signed:  AK1.<base64url payload>.<base64url sig>
// Payload: { v:1, shop, plan:"trial"|"month", iat, exp, id,
//            machine? }  (iat/exp = unix seconds; machine = optional
// machine code the key is bound to).
//
// Only the PUBLIC verify key lives in the app. The private signing
// key never enters the repo or the app — it stays with the owner
// keygen tool (offline/keygen/). A tampered payload or a key made
// with any other private key fails verification offline.
//
// Rollout safety: an install with no key yet runs a 15-day trial
// from the first run of the licensed version (trialStartedAt in
// the license state file). Nothing is ever deleted on expiry —
// the POS shows the renewal screen until a valid key is entered,
// and the data / backup folder stays reachable from that screen.
//
// Clock-back guard (reasonable, not hostile): the state file
// remembers the last time the app ran. If the clock jumps back
// more than a day past that, the renewal screen shows with a
// plain "computer date" message; fixing the date unlocks it.

const { createHash, createPublicKey, verify } = require("node:crypto");

const LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAwjTbxbq2R6+XeA1IW5EHRUD281uAlor/2zMWA165pF8=
-----END PUBLIC KEY-----
`;

const TRIAL_DAYS = 15;
const DAY_MS = 24 * 60 * 60 * 1000;
const CLOCK_BACK_TOLERANCE_MS = DAY_MS;

function b64urlDecode(text) {
  return Buffer.from(String(text).replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

/** Parse a key string into { payload, payloadBytes, signature } or null. */
function parseLicenseKey(key) {
  if (typeof key !== "string") return null;
  const parts = key.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "AK1") return null;
  try {
    const payloadBytes = b64urlDecode(parts[1]);
    const payload = JSON.parse(payloadBytes.toString("utf8"));
    const signature = b64urlDecode(parts[2]);
    if (!payload || payload.v !== 1) return null;
    if (payload.plan !== "trial" && payload.plan !== "month") return null;
    if (typeof payload.exp !== "number" || typeof payload.iat !== "number") return null;
    if (typeof payload.shop !== "string" || !payload.shop) return null;
    return { payload, payloadBytes, signature };
  } catch {
    return null;
  }
}

/**
 * Verify a key offline. Returns { ok:true, payload } or
 * { ok:false, error } with a plain-English reason.
 * opts: { now (ms), machineCode, publicKeyPem (tests) }
 */
function verifyLicenseKey(key, opts = {}) {
  const now = opts.now ?? Date.now();
  const parsed = parseLicenseKey(key);
  if (!parsed) return { ok: false, error: "This license key is not valid. Please check the key and try again." };
  let signatureOk = false;
  try {
    const publicKey = createPublicKey(opts.publicKeyPem || LICENSE_PUBLIC_KEY_PEM);
    signatureOk = verify(null, parsed.payloadBytes, publicKey, parsed.signature);
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) {
    return { ok: false, error: "This license key is not valid. Please check the key and try again." };
  }
  const { payload } = parsed;
  if (payload.machine && opts.machineCode && payload.machine !== opts.machineCode) {
    return { ok: false, error: "This license key was made for a different computer." };
  }
  if (payload.exp * 1000 <= now) {
    return { ok: false, error: "This license key has expired. Please enter a new renewal key.", expired: true, payload };
  }
  return { ok: true, payload };
}

/** Stable-enough machine code shown on the renewal screen; the
 *  owner may bind a key to it in the keygen (--machine). */
function machineCodeFrom(parts) {
  const hash = createHash("sha256")
    .update(parts.map((p) => String(p ?? "")).join("|"))
    .digest("hex")
    .slice(0, 16)
    .toUpperCase();
  return hash.replace(/(.{4})(?=.)/g, "$1-");
}

/**
 * Evaluate the saved license state at `now` (ms).
 * state: { key?, trialStartedAt?, lastSeenAt? } (ms epochs)
 * Returns { status: "trial"|"active"|"expired"|"clock",
 *           plan, shop, expiresAt (ms), daysLeft, locked }
 * "expired"/"clock" are locked (renewal screen); data is untouched.
 */
function evaluateLicense(state, opts = {}) {
  const now = opts.now ?? Date.now();
  const s = state && typeof state === "object" ? state : {};
  // Clock-back guard first: a clock set back to dodge expiry (or a
  // wrong computer date) locks with a plain message, never deletes.
  if (typeof s.lastSeenAt === "number" && now < s.lastSeenAt - CLOCK_BACK_TOLERANCE_MS) {
    return { status: "clock", plan: null, shop: null, expiresAt: null, daysLeft: 0, locked: true };
  }
  if (s.key) {
    const result = verifyLicenseKey(s.key, { now, machineCode: opts.machineCode, publicKeyPem: opts.publicKeyPem });
    if (result.ok) {
      const expiresAt = result.payload.exp * 1000;
      return {
        status: "active",
        plan: result.payload.plan,
        shop: result.payload.shop,
        expiresAt,
        daysLeft: Math.max(0, Math.ceil((expiresAt - now) / DAY_MS)),
        locked: false,
      };
    }
    if (result.expired) {
      return {
        status: "expired",
        plan: result.payload.plan,
        shop: result.payload.shop,
        expiresAt: result.payload.exp * 1000,
        daysLeft: 0,
        locked: true,
      };
    }
    // Stored key no longer verifies (tampered file / wrong machine):
    // renewal screen, data safe.
    return { status: "expired", plan: null, shop: null, expiresAt: null, daysLeft: 0, locked: true };
  }
  // No key yet: 15-day trial from the first licensed run.
  const trialStartedAt = typeof s.trialStartedAt === "number" ? s.trialStartedAt : now;
  if (trialStartedAt > now + CLOCK_BACK_TOLERANCE_MS) {
    return { status: "clock", plan: "trial", shop: null, expiresAt: null, daysLeft: 0, locked: true };
  }
  const expiresAt = trialStartedAt + TRIAL_DAYS * DAY_MS;
  if (now >= expiresAt) {
    return { status: "expired", plan: "trial", shop: null, expiresAt, daysLeft: 0, locked: true };
  }
  return {
    status: "trial",
    plan: "trial",
    shop: null,
    expiresAt,
    daysLeft: Math.max(0, Math.ceil((expiresAt - now) / DAY_MS)),
    locked: false,
  };
}

/**
 * Counter computers hold NO license of their own (owner
 * Dec 31, 2026): the license belongs to the SHOP — the main
 * computer — and a counter connected to a licensed main is
 * licensed, full stop. No trial bar and no renewal screen may
 * ever appear on a counter for its own machine.
 *
 * `mainLicense` is the main computer's evaluated summary as it
 * arrives in the LAN discovery reply ({ status, plan, daysLeft,
 * expiresAt } or null when no main has answered yet). The
 * counter mirrors the main's state exactly: main active →
 * counter active; main expired → counter shows the same locked
 * state (the key itself is entered on the main computer). No
 * answer yet → a neutral, unlocked, nothing-shown status: the
 * counter cannot work without the main anyway (it sits on the
 * "waiting for the main system" screen), and its own trial
 * clock must never start or lock anything.
 */
function inheritedLicenseStatus(mainLicense) {
  const m = mainLicense && typeof mainLicense === "object" ? mainLicense : null;
  if (
    m &&
    (m.status === "trial" || m.status === "active" || m.status === "expired" || m.status === "clock") &&
    typeof m.daysLeft === "number"
  ) {
    return {
      status: m.status,
      plan: m.plan === "trial" || m.plan === "month" ? m.plan : null,
      shop: null,
      expiresAt: typeof m.expiresAt === "number" ? m.expiresAt : null,
      daysLeft: m.daysLeft,
      locked: m.status === "expired" || m.status === "clock",
    };
  }
  return { status: "active", plan: null, shop: null, expiresAt: null, daysLeft: 999, locked: false };
}

module.exports = {
  LICENSE_PUBLIC_KEY_PEM,
  TRIAL_DAYS,
  parseLicenseKey,
  verifyLicenseKey,
  machineCodeFrom,
  evaluateLicense,
  inheritedLicenseStatus,
};
