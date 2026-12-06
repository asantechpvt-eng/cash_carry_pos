// On-device session snapshot — what THIS device still holds when
// the server cannot be reached (or says the session is over).
//
// The offline design keeps a signed-in device working through an
// outage from state that lives only in localStorage:
//   * the boot identity (lib/boot-identity.ts) — who was signed in;
//   * the PIN verifiers + local unlock (lib/local-pin.ts) — the
//     device-local way back in after a lock;
//   * the till's stored open session (app/till/TillApp.tsx writes
//     `asantech.till.session.<branchId>`);
//   * the sales outbox (lib/outbox.ts, `asantech.outbox.v1`) —
//     sales already rung and paid for, waiting to sync.
// This module reads that state as ONE snapshot so the shell, the
// PIN pad and the login screen can make the same decision: a device
// holding an open till session or unsynced sales has a STAKE — its
// local session scaffolding is preserved (never wiped on a 401) and
// the user is offered a way back into the till instead of a login
// wall the offline device cannot pass. The snapshot grants nothing:
// the httpOnly cookie stays the only API authority, and nothing
// here is ever sent anywhere.
//
// Pure + storage-injected, like lib/boot-identity.ts, so unit tests
// drive it with an in-memory store. The two key literals below are
// owned by their writers (TillApp's session mirror and the outbox's
// LocalStorageAdapter) — they are stable, versioned keys; if a
// writer ever bumps one, bump it here too.
import {
  loadBootIdentity,
  type BootIdentity,
  type KeyValueStorage,
} from "./boot-identity.ts";
import { LOCAL_UNLOCK_KEY, loadPinVerifiers } from "./local-pin.ts";

/** TillApp's per-branch open-session mirror (app/till/TillApp.tsx,
 *  SESSION_KEY_PREFIX). */
export const TILL_SESSION_KEY_PREFIX = "asantech.till.session.";
/** The outbox's localStorage slot (lib/outbox.ts LocalStorageAdapter). */
export const OUTBOX_KEY = "asantech.outbox.v1";
/** The waiter outbox's localStorage slot (lib/waiter-offline.ts
 *  WaiterLocalStorageAdapter) — a waiter device's queued orders
 *  are the same kind of stake as the till's queued sales: a
 *  session wipe must never strand them. */
export const WAITER_OUTBOX_KEY = "asantech.waiter.outbox.v1";

export interface LocalSessionSnapshot {
  /** The last server-confirmed identity on this device, if any. */
  identity: BootIdentity | null;
  /** A till session this device believes is still open. */
  hasOpenTillSession: boolean;
  /** Sales queued in the outbox (not failed): count + sold total. */
  queuedCount: number;
  queuedTotalPaisa: number;
  /** Ops the server hard-rejected earlier — kept, visible, unsynced. */
  failedCount: number;
  /** Waiter orders queued in the waiter outbox (not failed): count
   *  + their total. Same stake as queued sales, on a waiter device. */
  queuedWaiterCount: number;
  queuedWaiterTotalPaisa: number;
  /** Waiter ops the server hard-rejected earlier — kept, visible. */
  failedWaiterCount: number;
  /** A device-local PIN verifier exists (offline unlock possible). */
  hasPinVerifier: boolean;
  /** A device-local unlock is currently in force. */
  hasLocalUnlock: boolean;
  /** The device has work a sign-out would strand: an open till
   *  session, unsynced sales, or a PIN verifier to unlock with.
   *  When true, a dead server session must NOT wipe the local
   *  scaffolding (the 401 rule in AppShell / the PIN pad). */
  hasStake: boolean;
}

interface StorageWithKeys extends KeyValueStorage {
  keys(): string[];
}

/** The local-session snapshot needs to ENUMERATE the per-branch
 *  till-session keys, which the minimal KeyValueStorage interface
 *  cannot do — this adapter wraps a real localStorage-like store. */
export class BrowserSessionStorage implements StorageWithKeys {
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
      /* read-mostly module — writes are not expected */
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
  keys(): string[] {
    try {
      if (typeof localStorage === "undefined") return [];
      const out: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) out.push(k);
      }
      return out;
    } catch {
      return [];
    }
  }
}

/** In-memory store with enumeration — tests. */
export class MemorySessionStorage implements StorageWithKeys {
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
  keys(): string[] {
    return [...this.map.keys()];
  }
}

export const deviceSessionStorage: StorageWithKeys = new BrowserSessionStorage();

function hasOpenTillSession(storage: StorageWithKeys): boolean {
  for (const key of storage.keys()) {
    if (!key.startsWith(TILL_SESSION_KEY_PREFIX)) continue;
    try {
      const raw = storage.get(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { status?: unknown } | null;
      if (parsed && parsed.status === "open") return true;
    } catch {
      /* a corrupt mirror reads as "no open session" — the till
         itself re-derives the truth from it the same way */
    }
  }
  return false;
}

function readOutbox(storage: KeyValueStorage): {
  queuedCount: number;
  queuedTotalPaisa: number;
  failedCount: number;
} {
  const empty = { queuedCount: 0, queuedTotalPaisa: 0, failedCount: 0 };
  try {
    const raw = storage.get(OUTBOX_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as {
      ops?: { failed?: unknown; op?: { soldTotals?: { grandTotalPaisa?: unknown } } }[];
    } | null;
    if (!parsed || !Array.isArray(parsed.ops)) return empty;
    let queuedCount = 0;
    let queuedTotalPaisa = 0;
    let failedCount = 0;
    for (const q of parsed.ops) {
      if (q?.failed === true) {
        failedCount += 1;
        continue;
      }
      queuedCount += 1;
      const total = q?.op?.soldTotals?.grandTotalPaisa;
      if (typeof total === "number" && Number.isFinite(total)) {
        queuedTotalPaisa += total;
      }
    }
    return { queuedCount, queuedTotalPaisa, failedCount };
  } catch {
    return empty;
  }
}

/** Read the queued waiter ops. Each op carries its own total
 *  (waiter-offline.ts), so no per-line arithmetic runs here. */
function readWaiterOutbox(storage: KeyValueStorage): {
  queuedCount: number;
  queuedTotalPaisa: number;
  failedCount: number;
} {
  const empty = { queuedCount: 0, queuedTotalPaisa: 0, failedCount: 0 };
  try {
    const raw = storage.get(WAITER_OUTBOX_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as {
      ops?: { failed?: unknown; op?: { totalPaisa?: unknown } }[];
    } | null;
    if (!parsed || !Array.isArray(parsed.ops)) return empty;
    let queuedCount = 0;
    let queuedTotalPaisa = 0;
    let failedCount = 0;
    for (const q of parsed.ops) {
      if (q?.failed === true) {
        failedCount += 1;
        continue;
      }
      queuedCount += 1;
      const total = q?.op?.totalPaisa;
      if (typeof total === "number" && Number.isFinite(total)) {
        queuedTotalPaisa += total;
      }
    }
    return { queuedCount, queuedTotalPaisa, failedCount };
  } catch {
    return empty;
  }
}

export function readLocalSession(storage: StorageWithKeys): LocalSessionSnapshot {
  const identity = loadBootIdentity(storage);
  const open = hasOpenTillSession(storage);
  const outbox = readOutbox(storage);
  const waiterOutbox = readWaiterOutbox(storage);
  const hasPinVerifier = loadPinVerifiers(storage).length > 0;
  let hasLocalUnlock = false;
  try {
    hasLocalUnlock = Boolean(storage.get(LOCAL_UNLOCK_KEY));
  } catch {
    hasLocalUnlock = false;
  }
  return {
    identity,
    hasOpenTillSession: open,
    queuedCount: outbox.queuedCount,
    queuedTotalPaisa: outbox.queuedTotalPaisa,
    failedCount: outbox.failedCount,
    queuedWaiterCount: waiterOutbox.queuedCount,
    queuedWaiterTotalPaisa: waiterOutbox.queuedTotalPaisa,
    failedWaiterCount: waiterOutbox.failedCount,
    hasPinVerifier,
    hasLocalUnlock,
    hasStake:
      open ||
      outbox.queuedCount > 0 ||
      outbox.failedCount > 0 ||
      waiterOutbox.queuedCount > 0 ||
      waiterOutbox.failedCount > 0 ||
      hasPinVerifier,
  };
}

/** Convenience for the 401 paths: does this device hold local work
 *  that a session wipe would strand? */
export function hasLocalTillStake(storage: StorageWithKeys): boolean {
  return readLocalSession(storage).hasStake;
}
