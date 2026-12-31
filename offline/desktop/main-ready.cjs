// Main-computer readiness for counters (owner Dec 31, 2026 fix).
//
// Counters may connect only while the main computer itself holds
// an authorised sign-in (Dec 15 rule: a COUNTER account signed in
// on the main PC must NOT open the gate — Counter 1 once let every
// counter in that way). The authorised sign-ins are:
//
//   - the OWNER account (the original rule), and
//   - the SERVER account (migration 268). The Server ID exists
//     precisely so the server can be ON — counters connected —
//     without the owner's own ID being logged in. It can only
//     sign in on the main computer itself (the app's place gate),
//     so its presence proves the same thing the owner's does.
//
// The 1.1.199/1.1.200 shell only recognised role "owner": with
// the owner signed in through the Server ID (the designed flow),
// /api/me answered role "server", readiness stayed false, the
// discovery reply carried ownerReady:false, and every counter —
// 1.1.199 and 1.1.200 alike, the wire protocol never changed —
// sat on "Waiting for the main system" forever while the server
// was in fact running. These pure helpers are the decision the
// shell now uses; main.cjs owns the fetching.

/**
 * Reduce one /api/me answer to the readiness decision.
 * `me` = { role, isServerAccount, name, username } or null.
 */
function mainReadyFromMe(me) {
  if (!me || typeof me !== "object") return { ready: false, account: null };
  const ready = me.role === "owner" || me.isServerAccount === true;
  if (!ready) return { ready: false, account: null };
  return {
    ready: true,
    account: { name: me.name ?? null, username: me.username ?? null },
  };
}

/**
 * Pick the readiness across every signed-in surface of the main
 * machine (each desktop tab has its own session): an owner
 * sign-in anywhere wins; a Server sign-in anywhere also opens
 * the gate. No authorised sign-in anywhere = not ready.
 */
function pickMainReady(meList) {
  let serverHit = null;
  for (const me of Array.isArray(meList) ? meList : []) {
    const hit = mainReadyFromMe(me);
    if (!hit.ready) continue;
    if (me && me.role === "owner") return hit;
    if (!serverHit) serverHit = hit;
  }
  return serverHit ?? { ready: false, account: null };
}

module.exports = { mainReadyFromMe, pickMainReady };
