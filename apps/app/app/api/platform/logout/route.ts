import { NextResponse } from "next/server";
import { clearPlatformCookie } from "@/lib/platform";

// POST /api/platform/logout — clears ONLY the platform cookie (a tenant
// session on the same browser is untouched, and vice versa).
export async function POST() {
  await clearPlatformCookie();
  return NextResponse.json({ ok: true });
}
