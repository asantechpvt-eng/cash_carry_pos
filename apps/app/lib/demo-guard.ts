// Server-side demo safeguard response (see lib/demo-mode.ts).
// Mutating routes that could lock out the next demo visitor or
// destroy the demo call demoGuard() first and return its response
// when non-null. Kept apart from demo-mode.ts because it imports
// next/server (not client-safe).
import { NextResponse } from "next/server";
import { DEMO_BLOCKED_MESSAGE, isDemoMode } from "./demo-mode.ts";

/** 403 response in demo mode, null otherwise. */
export function demoGuard(): NextResponse | null {
  if (!isDemoMode()) return null;
  return NextResponse.json(
    { error: DEMO_BLOCKED_MESSAGE, code: "DEMO_MODE" },
    { status: 403 },
  );
}
