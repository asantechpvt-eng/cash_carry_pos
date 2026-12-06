// Idle auto-lock — pure logic (165, Phase 2). Client-safe
// (no server imports).
//
// When the till sits untouched for the owner's configured idle
// minutes, the counter locks and asks for the sign-in PIN again.
// The bill is KEPT — locking never clears work in progress.
// idleMinutes 0 = off (the default), so shops that never set it
// see no change at all.

/** True when the till has been idle long enough to lock. */
export function idleLockDue(
  lastActivityMs: number,
  idleMinutes: number,
  nowMs: number,
): boolean {
  if (!Number.isFinite(idleMinutes) || idleMinutes <= 0) return false;
  if (!Number.isFinite(lastActivityMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - lastActivityMs >= idleMinutes * 60_000;
}
