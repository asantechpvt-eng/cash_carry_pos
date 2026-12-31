import { hostname } from "node:os";
import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { error, requireSession, unauthorized } from "@/lib/api";
import { resolveUserServerAccount } from "@/lib/server-account";
import { fetchConnectedCounters } from "@/lib/server-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/server/status — the Server page's status read (owner
// Dec 31, 2026; migration 268). Server account ONLY: the flag is
// re-read from the DB here (the proxy's token claim is the outer
// gate; this is the authority), so a normal account — owner
// included — gets a 403, and the Server account gets exactly this
// read and nothing else. Read-only: no writes of any kind.
//
// Status facts: the app process on this computer IS the server —
// it is answering, so it is running; `startedAt` is derived from
// the process uptime. Connected counters reuse the presence
// registry (user_active_sessions, migration 239) — no parallel
// tracking.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const isServer = await resolveUserServerAccount(
    session.tenantId,
    session.userId,
  ).catch(() => false);
  if (!isServer) return error(403, "The Server page is for the Server account only.");

  const data = await withTenant(session.tenantId, async (client) => {
    const tenant = await client.query<{ name: string }>(
      "SELECT name FROM tenants WHERE id = $1",
      [session.tenantId],
    );
    const counters = await fetchConnectedCounters(client, session.userId);
    return { tenantName: tenant.rows[0]?.name ?? "", counters };
  });

  const uptimeSeconds = Math.floor(process.uptime());
  return NextResponse.json({
    ok: true,
    server: {
      running: true,
      startedAt: new Date(Date.now() - uptimeSeconds * 1000).toISOString(),
      uptimeSeconds,
      // This API only ever answers for a session that signed in on
      // the main computer itself (the login place gate), so the
      // role of this system is the main/server role by construction.
      role: "main",
      roleLabel: "Main computer (Server)",
      systemName: hostname(),
      offline: process.env.OFFLINE_POS === "1",
      version: process.env.OFFLINE_VERSION ?? null,
    },
    tenantName: data.tenantName,
    counters: data.counters,
  });
}
