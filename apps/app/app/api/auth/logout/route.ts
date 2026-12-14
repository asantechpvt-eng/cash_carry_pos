import { NextResponse } from "next/server";
import { clearSessionCookie, readSession } from "@/lib/auth";
import { releaseActiveSession } from "@/lib/active-session";

// POST /api/auth/logout — clears ONLY the tenant session cookie (a
// platform session on the same browser is untouched, and vice versa).
// The client mirrors the clean sign-out locally (AppShell): boot
// caches cleared unless this device still holds local work (open till
// session / unsynced sales), which is never stranded by a logout.
export async function POST() {
  // One account, one active login: logout releases the account at
  // once so the user can log in on another device straight away.
  const session = await readSession();
  if (session?.sessionId) {
    await releaseActiveSession({
      tenantId: session.tenantId,
      userId: session.userId,
      sessionId: session.sessionId,
    }).catch(() => undefined);
  }
  await clearSessionCookie();
  return NextResponse.json({ ok: true });
}
