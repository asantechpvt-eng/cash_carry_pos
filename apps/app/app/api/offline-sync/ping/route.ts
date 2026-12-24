import { NextResponse } from "next/server";
import { deviceAuthorized } from "../push/route";

// Offline sync connectivity probe (owner Dec 24, 2026): the
// header Sync dot must be green only when the main computer is
// ACTUALLY connected, never just because it registered once.
// The desktop shell calls this with the device token; a 200
// proves the sync server is reachable AND this device's token
// is still valid. deviceAuthorized also stamps the device row's
// last_seen_at, which is what the live header uses for its own
// dot — so a running offline main keeps the live dot honestly
// green, and a closed / offline one lets it go red on its own.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(req: Request) {
  if (!(await deviceAuthorized(req))) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: NO_STORE },
    );
  }
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
