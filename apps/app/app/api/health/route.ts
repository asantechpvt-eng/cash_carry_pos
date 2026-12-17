import { NextResponse } from "next/server";

// GET /api/health — lightweight reachability probe for the shell's
// offline banner. No auth, no DB: it answers only "is the server
// reachable", so a slow/failed identity fetch (/api/me does DB
// work) can never by itself declare "Can't reach the server"
// while the server is in fact answering (owner Dec 15, 2026).
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    { ok: true, version: process.env.OFFLINE_VERSION || null },
    { headers: { "Cache-Control": "no-store" } },
  );
}
