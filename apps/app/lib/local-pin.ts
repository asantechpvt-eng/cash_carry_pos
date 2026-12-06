// Device-local PIN verifier — the offline half of the PIN unlock
// (owner's requirement, 18 Oct 2026: with WiFi off the POS must keep
// running, including past the PIN step).
//
// ⚠ SECURITY-RELEVANT DESIGN — read before touching.
//
// The REAL PIN check is, and remains, the server's: POST
// /api/auth/pin compares the PIN against the bcrypt hash in
// user_credentials and re-issues the session cookie with pin=true.
// The cookie is the ONLY authority for any API call; nothing in this
// module can mint, extend or alter it.
//
// Problem this solves: PIN verification was server-ONLY, so a
// session whose cookie still carried pin=false (password login done,
// PIN step pending) was a dead end without network — and after an
// offline reboot the cached app documents alone could not get the
// cashier past the PIN pad.
//
// The design: at a SUCCESSFUL ONLINE unlock (or PIN set), the /pin
// page additionally captures a device-local verifier for the PIN just
// proven against the server — a salted PBKDF2-SHA256 digest (150k
// iterations), stored in localStorage ON THIS DEVICE ONLY, bound to
// that user + tenant. Later, with the network down, the PIN pad can
// verify the same PIN locally and mark the device "locally
// unlocked". A local unlock grants QUEUE-ONLY use: the app boots
// from its caches, the till sells into the outbox, and every server
// call still rides on the real cookie (PIN-gated APIs keep refusing
// until the server itself verifies). The PIN entered for a local
// unlock is kept ONLY in the browser SESSION (sessionStorage —
// tab/PWA-session scoped, never durable storage, 30-minute TTL) so
// that when the connection returns the client can silently
// re-verify it with the server (attemptServerPinUpgrade) and the
// session becomes fully unlocked with no second prompt. It must
// survive exactly one hard navigation (the bare /pin page handing
// over to the app shell), which is why a tab-scoped session store
// replaces a plain JS variable; it still never leaves the device,
// is never rendered or logged, and dies with the tab/session. If
// the browser was restarted in between, the copy is gone and the
// shell asks the user to enter the PIN once, online, to confirm.
// A server verdict of "wrong PIN" discards the copy immediately —
// no silent retries.
//
// Honest limits, stated for the record:
//   * A 4–6 digit PIN is brute-forceable in principle; the slow KDF
//     is what makes an offline attack against a STOLEN device's
//     localStorage expensive (the same property the server's bcrypt
//     hash relies on). The verifier is a digest, never the PIN.
//   * If the PIN is changed elsewhere (another device, platform
//     reset), this device's verifier still matches the OLD PIN until
//     the next successful online unlock re-captures it. The local
//     unlock it grants is queue-only, and the server rejects the old
//     PIN at upgrade time — the user then confirms with the new PIN.
//   * A device that has NEVER completed an online unlock has no
//     verifier and cannot unlock offline. First unlock needs the
//     internet once — there is no honest way around that.
//
// Like lib/outbox.ts this module imports NOTHING (no React, no "@/…"
// aliases; DOM access only inside guarded adapters) so the unit
// tests exercise the real production code.

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export interface KeyValueStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export class LocalKeyValueStorage implements KeyValueStorage {
  get(key: string): string | null {
    try {
      if (typeof localStorage === "undefined") return null;
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  set(key: string, value: string): void {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(key, value);
    } catch {
      /* quota/private mode — offline unlock is an enhancement */
    }
  }
  remove(key: string): void {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }
}

export class MemoryKeyValueStorage implements KeyValueStorage {
  private map = new Map<string, string>();
  get(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  set(key: string, value: string): void {
    this.map.set(key, value);
  }
  remove(key: string): void {
    this.map.delete(key);
  }
}

export const deviceStorage: KeyValueStorage = new LocalKeyValueStorage();

/** sessionStorage-backed store — the pending-PIN hand-off lives
 *  here (tab/PWA-session lifetime, NOT durable). */
export class SessionKeyValueStorage implements KeyValueStorage {
  get(key: string): string | null {
    try {
      if (typeof sessionStorage === "undefined") return null;
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  }
  set(key: string, value: string): void {
    try {
      if (typeof sessionStorage === "undefined") return;
      sessionStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  }
  remove(key: string): void {
    try {
      if (typeof sessionStorage === "undefined") return;
      sessionStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }
}

export const sessionDeviceStorage: KeyValueStorage =
  new SessionKeyValueStorage();

// ---------------------------------------------------------------------------
// Verifier records
// ---------------------------------------------------------------------------

export const PIN_VERIFIERS_KEY = "asantech.pin-verifiers.v1";
export const LOCAL_UNLOCK_KEY = "asantech.local-unlock.v1";
export const PIN_KDF_ITERATIONS = 150_000;
const SALT_BYTES = 16;
const HASH_BYTES = 32;
/** A shared staff tablet can hold a few users' verifiers; the cap
 *  keeps the list (and the offline try-every-record loop) small. */
const MAX_VERIFIERS = 4;

export interface PinVerifier {
  userId: string;
  tenantId: string;
  saltB64: string;
  hashB64: string;
  iterations: number;
  capturedAt: string;
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Constant-time comparison of two base64 digests. */
export function timingSafeEqualB64(a: string, b: string): boolean {
  try {
    const x = b64ToBytes(a);
    const y = b64ToBytes(b);
    if (x.length !== y.length) return false;
    let diff = 0;
    for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
    return diff === 0;
  } catch {
    return false;
  }
}

/** PBKDF2-SHA256 derivation of a PIN against a base64 salt. */
export async function derivePinHashB64(
  pin: string,
  saltB64: string,
  iterations: number,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto is unavailable on this device");
  const key = await subtle.importKey(
    "raw",
    new TextEncoder().encode(pin),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: b64ToBytes(saltB64) as BufferSource,
      iterations,
    },
    key,
    HASH_BYTES * 8,
  );
  return bytesToB64(new Uint8Array(bits));
}

export function parsePinVerifiers(raw: string | null): PinVerifier[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is PinVerifier =>
        Boolean(r) &&
        typeof r === "object" &&
        typeof (r as PinVerifier).userId === "string" &&
        typeof (r as PinVerifier).tenantId === "string" &&
        typeof (r as PinVerifier).saltB64 === "string" &&
        typeof (r as PinVerifier).hashB64 === "string" &&
        Number.isInteger((r as PinVerifier).iterations) &&
        (r as PinVerifier).iterations > 0,
    );
  } catch {
    return [];
  }
}

export function loadPinVerifiers(storage: KeyValueStorage): PinVerifier[] {
  return parsePinVerifiers(storage.get(PIN_VERIFIERS_KEY));
}

/** Insert/replace the record for a user, most-recent first, capped. */
export function upsertPinVerifier(
  list: PinVerifier[],
  rec: PinVerifier,
): PinVerifier[] {
  return [rec, ...list.filter((r) => r.userId !== rec.userId)].slice(
    0,
    MAX_VERIFIERS,
  );
}

/**
 * Capture a verifier for a PIN that has JUST been proven against the
 * server (successful POST /api/auth/pin or /api/auth/pin/set). Call
 * ONLY on that success path — capturing an unproven PIN would let a
 * typo become the device's offline truth.
 */
export async function capturePinVerifier(
  storage: KeyValueStorage,
  who: { userId: string; tenantId: string },
  pin: string,
): Promise<void> {
  const salt = new Uint8Array(SALT_BYTES);
  globalThis.crypto.getRandomValues(salt);
  const saltB64 = bytesToB64(salt);
  const hashB64 = await derivePinHashB64(pin, saltB64, PIN_KDF_ITERATIONS);
  const rec: PinVerifier = {
    userId: who.userId,
    tenantId: who.tenantId,
    saltB64,
    hashB64,
    iterations: PIN_KDF_ITERATIONS,
    capturedAt: new Date().toISOString(),
  };
  storage.set(
    PIN_VERIFIERS_KEY,
    JSON.stringify(upsertPinVerifier(loadPinVerifiers(storage), rec)),
  );
}

/**
 * Verify a PIN against this device's captured verifiers. Returns the
 * matched user/tenant, or null. Every record is tried (a shared
 * device may hold several users); the KDF cost is paid per record,
 * which is also the rate limit an attacker faces.
 */
export async function verifyPinLocally(
  storage: KeyValueStorage,
  pin: string,
): Promise<{ userId: string; tenantId: string } | null> {
  for (const rec of loadPinVerifiers(storage)) {
    const derived = await derivePinHashB64(pin, rec.saltB64, rec.iterations);
    if (timingSafeEqualB64(derived, rec.hashB64)) {
      return { userId: rec.userId, tenantId: rec.tenantId };
    }
  }
  return null;
}

export function clearPinVerifiers(storage: KeyValueStorage): void {
  storage.remove(PIN_VERIFIERS_KEY);
}

// ---------------------------------------------------------------------------
// Local-unlock flag — "this device was unlocked (locally) for this
// user". A UI gate token only; it is not a credential and no API
// call ever sees it. Cleared the moment the server confirms the real
// session state (pinVerified either way is resolved at /pin), or
// when /api/me says the session is gone (401).
// ---------------------------------------------------------------------------

export interface LocalUnlock {
  userId: string;
  at: string;
}

export function setLocalUnlock(storage: KeyValueStorage, userId: string): void {
  const rec: LocalUnlock = { userId, at: new Date().toISOString() };
  storage.set(LOCAL_UNLOCK_KEY, JSON.stringify(rec));
}

export function getLocalUnlock(storage: KeyValueStorage): LocalUnlock | null {
  try {
    const raw = storage.get(LOCAL_UNLOCK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalUnlock>;
    if (typeof parsed?.userId !== "string" || typeof parsed?.at !== "string") {
      return null;
    }
    return { userId: parsed.userId, at: parsed.at };
  } catch {
    return null;
  }
}

export function clearLocalUnlock(storage: KeyValueStorage): void {
  storage.remove(LOCAL_UNLOCK_KEY);
}

// ---------------------------------------------------------------------------
// Session-scoped PIN hand-off + server upgrade.
//
// The PIN from a local unlock is stored in the SESSION store only
// (sessionStorage in the browser — tab/PWA-session lifetime, never
// durable), with a 30-minute TTL. It exists so the one hard
// navigation from the bare /pin page into the app shell does not
// lose it. On reconnect the shell/pin page calls
// attemptServerPinUpgrade(): one silent POST /api/auth/pin.
// Success → the cookie becomes pin=true, the copy is dropped and
// the local-unlock flag clears. A definitive server refusal
// (400/401) drops the copy at once (it is wrong against the server
// — e.g. the PIN changed elsewhere — and must not be retried
// silently). A transport failure keeps it for the next reconnect.
// ---------------------------------------------------------------------------

export const PENDING_PIN_KEY = "asantech.pending-pin.v1";
export const PENDING_PIN_TTL_MS = 30 * 60 * 1000;

export function rememberPendingPin(session: KeyValueStorage, pin: string): void {
  session.set(
    PENDING_PIN_KEY,
    JSON.stringify({ pin, at: new Date().toISOString() }),
  );
}

export function readPendingPin(session: KeyValueStorage): string | null {
  try {
    const raw = session.get(PENDING_PIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { pin?: unknown; at?: unknown };
    if (typeof parsed?.pin !== "string" || typeof parsed?.at !== "string") {
      return null;
    }
    if (Date.now() - new Date(parsed.at).getTime() > PENDING_PIN_TTL_MS) {
      session.remove(PENDING_PIN_KEY);
      return null;
    }
    return parsed.pin;
  } catch {
    return null;
  }
}

export function hasPendingPin(session: KeyValueStorage): boolean {
  return readPendingPin(session) !== null;
}

export function dropPendingPin(session: KeyValueStorage): void {
  session.remove(PENDING_PIN_KEY);
}

export type PinUpgradeResult =
  | "upgraded"
  | "no-pending"
  | "rejected"
  | "unreachable";

type FetchFn = (
  path: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number }>;

const defaultFetch: FetchFn = (path, init) => fetch(path, init);

export async function attemptServerPinUpgrade(
  storage: KeyValueStorage,
  session: KeyValueStorage,
  fetchFn: FetchFn = defaultFetch,
): Promise<PinUpgradeResult> {
  const pin = readPendingPin(session);
  if (pin === null) return "no-pending";
  try {
    const res = await fetchFn("/api/auth/pin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pin }),
    });
    if (res.ok) {
      dropPendingPin(session);
      clearLocalUnlock(storage);
      return "upgraded";
    }
    if (res.status === 400 || res.status === 401) {
      dropPendingPin(session);
      return "rejected";
    }
    return "unreachable";
  } catch {
    return "unreachable";
  }
}
