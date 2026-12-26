import { NextResponse } from "next/server";
import { clearSessionCookie } from "@/lib/auth";

// GET /api/auth/session-expired — landing for a session whose
// tenant/user no longer exist (demo reset rebuilds the tenant with
// new UUIDs; owner Dec 27, 2026). Clears the dead cookie and sends
// the browser to a fresh login, so a stale demo session can never
// render another suite's shell or an "(unknown tenant)" page.
export async function GET(request: Request) {
  await clearSessionCookie();
  return NextResponse.redirect(new URL("/login", request.url));
}
