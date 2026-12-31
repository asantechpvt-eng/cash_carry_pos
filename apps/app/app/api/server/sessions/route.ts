import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { error, requireSession, unauthorized } from "@/lib/api";
import { resolveUserServerAccount } from "@/lib/server-account";
import { fetchServerSessionHistory } from "@/lib/server-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/server/sessions — Session History for the Server page
// (owner Dec 31, 2026; migration 268): the same retail_cash_counts
// rows Counter History reads, newest first, READ-ONLY — this route
// has no POST/PUT/DELETE handler at all, and the Server page
// renders no action buttons from it. Server account only (flag
// re-read from the DB, like /api/server/status).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const isServer = await resolveUserServerAccount(
    session.tenantId,
    session.userId,
  ).catch(() => false);
  if (!isServer) return error(403, "The Server page is for the Server account only.");

  const data = await withTenant(session.tenantId, (client) =>
    fetchServerSessionHistory(client),
  );
  return NextResponse.json({
    ok: true,
    sessions: data.sessions,
    truncated: data.truncated,
  });
}
