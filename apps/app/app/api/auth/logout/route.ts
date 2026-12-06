import { NextResponse } from "next/server";
import { clearSessionCookie } from "@/lib/auth";

// POST /api/auth/logout — clears ONLY the tenant session cookie (a
// platform session on the same browser is untouched, and vice versa).
// The client mirrors the clean sign-out locally (AppShell): boot
// caches cleared unless this device still holds local work (open till
// session / unsynced sales), which is never stranded by a logout.
export async function POST() {
  await clearSessionCookie();
  return NextResponse.json({ ok: true });
}
