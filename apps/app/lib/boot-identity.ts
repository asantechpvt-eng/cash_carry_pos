// Boot identity cache — the app shell's last-known identity,
// persisted on this device at every successful /api/me load so the
// shell can BOOT OFFLINE (the owner's requirement, 18 Oct 2026: with
// WiFi off the POS must keep running, not die at load).
//
// What this is: a COSMETIC boot aid. It lets AppShell render the
// signed-in shell (tenant name, user, role-gated nav, feature set)
// from the last server-confirmed identity when the network does not
// answer, and show the offline state honestly. It is NOT an
// credential and grants nothing: the httpOnly session cookie remains
// the only authority for every API call, and the moment the network
// returns the shell revalidates against /api/me and obeys the server
// (PIN unverified → /pin). A dead session clears this cache ONLY
// when the device holds no local work; with an open till session,
// unsynced sales or a PIN verifier on the device, the cache is
// PRESERVED so the offline till and the way back in survive — see
// lib/local-session.ts and AppShell's 401 handling.
//
// Storage is a single localStorage slot: the LAST identity confirmed
// on this device. tills are single-user-per-browser-profile in
// practice; on a shared profile the slot simply follows whoever
// signed in most recently — the cookie decides who that really is,
// and a 401 from /api/me clears this cache immediately.
//
// Like lib/outbox.ts this module touches the DOM only inside guarded
// adapters, so unit tests can drive it with an in-memory store.

export interface BootIdentity {
  v: 1;
  savedAt: string;
  tenant: { id?: string; name: string; slug: string } | null;
  user: { id?: string; full_name: string; email: string } | null;
  role: string | null;
  /** The RAW features payload from /api/me — AppShell re-coerces it
   *  with coerceFeatureSet exactly as it does for a live response. */
  features: unknown;
  pinVerified: boolean;
  /** The /api/me subscription badge (owner-only; null otherwise). */
  subscription: unknown;
  /** The RAW businessType from /api/me ("retail" | "restaurant" |
   *  "desi_restaurant") — AppShell re-coerces it with
   *  coerceBusinessType exactly as it does for a live response, so
   *  an offline boot keeps the right suite's navigation (retail
   *  tenants never see restaurant nav; desi tenants keep the
   *  restaurant nav). */
  businessType: unknown;
}

export interface KeyValueStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/** Browser localStorage, guarded (private mode / Node import). */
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
      /* quota/private mode — the boot cache is an enhancement */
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

/** In-memory store — tests and the harness. */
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

export const BOOT_IDENTITY_KEY = "asantech.boot-identity.v1";

export function saveBootIdentity(
  storage: KeyValueStorage,
  identity: Omit<BootIdentity, "v" | "savedAt"> & { savedAt?: string },
): void {
  const rec: BootIdentity = {
    v: 1,
    savedAt: identity.savedAt ?? new Date().toISOString(),
    tenant: identity.tenant ?? null,
    user: identity.user ?? null,
    role: identity.role ?? null,
    features: identity.features ?? null,
    pinVerified: identity.pinVerified === true,
    subscription: identity.subscription ?? null,
    businessType: identity.businessType ?? null,
  };
  storage.set(BOOT_IDENTITY_KEY, JSON.stringify(rec));
}

/** Save a fresh /api/me payload as the boot identity — the same
 *  record AppShell's applyLiveMe writes on every server-confirmed
 *  identity. The login page calls this the moment a sign-in
 *  succeeds, BEFORE navigating: the shell boots from the cache
 *  before /api/me answers, so without this save the next page
 *  renders the PREVIOUS user's nav for a beat (the waiter-nav
 *  flash, Oct 25 2026 — an owner boot cached on the device flashed
 *  the full 50-entry nav on a waiter refresh). The mapping is the
 *  shell's own, kept in one place so the two can never drift. */
export function saveMeAsBootIdentity(
  storage: KeyValueStorage,
  d: {
    tenant?: { id?: string; name: string; slug: string } | null;
    user?: { id?: string; full_name: string; email: string } | null;
    pinVerified?: boolean;
    role?: unknown;
    features?: unknown;
    subscription?: unknown;
    businessType?: unknown;
  },
): void {
  saveBootIdentity(storage, {
    tenant: d.tenant
      ? { id: d.tenant.id, name: d.tenant.name, slug: d.tenant.slug }
      : null,
    user: d.user
      ? { id: d.user.id, full_name: d.user.full_name, email: d.user.email }
      : null,
    role: typeof d.role === "string" ? d.role : null,
    features: d.features ?? null,
    pinVerified: Boolean(d.pinVerified),
    subscription: d.subscription ?? null,
    businessType: d.businessType ?? null,
  });
}

/** Parse + validate a stored record. Anything malformed reads as
 *  "no cache" — a corrupt slot must never break a boot. */
export function parseBootIdentity(raw: string | null): BootIdentity | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BootIdentity>;
    if (!parsed || parsed.v !== 1) return null;
    if (typeof parsed.savedAt !== "string") return null;
    const tenant = parsed.tenant ?? null;
    const user = parsed.user ?? null;
    if (tenant !== null && (typeof tenant !== "object" || typeof tenant.name !== "string")) {
      return null;
    }
    if (user !== null && (typeof user !== "object" || typeof user.full_name !== "string")) {
      return null;
    }
    return {
      v: 1,
      savedAt: parsed.savedAt,
      tenant,
      user,
      role: typeof parsed.role === "string" ? parsed.role : null,
      features: parsed.features ?? null,
      pinVerified: parsed.pinVerified === true,
      subscription: parsed.subscription ?? null,
      businessType: parsed.businessType ?? null,
    };
  } catch {
    return null;
  }
}

export function loadBootIdentity(storage: KeyValueStorage): BootIdentity | null {
  return parseBootIdentity(storage.get(BOOT_IDENTITY_KEY));
}

export function clearBootIdentity(storage: KeyValueStorage): void {
  storage.remove(BOOT_IDENTITY_KEY);
}

/** The default device store (browser). */
export const deviceStorage: KeyValueStorage = new LocalKeyValueStorage();
