import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { deviceAuthorized } from "../push/route";
import {
  MASTER_PRESENCE_MAX_KEYS,
  masterPresence,
  type MasterPresenceKey,
} from "@/lib/offline-master-presence";
import { MASTER_SYNC_TABLES } from "@/lib/offline-master-sync";

// Offline POS master presence check (owner Dec 27, 2026):
// before an Upload All / Send Again run queues anything, the
// worker asks which of its master rows this server ALREADY
// holds and at what updated_at. Rows the server holds at the
// same or a newer version are proven no-ops under the push
// receiver's newer-wins rule, so they are never re-sent and
// never counted as waiting — a resumed sync continues from
// the real remaining work instead of restarting the whole
// catalog, and nothing can duplicate. Read-only, same device
// token as push/pull/counts, tenant pinned server-side.

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(req: Request) {
  if (!(await deviceAuthorized(req))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  const tenantId = process.env.OFFLINE_SYNC_TENANT_ID || "";
  if (!tenantId) {
    return NextResponse.json(
      { ok: false, error: "sync-not-configured-on-server" },
      { status: 503, headers: NO_STORE },
    );
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ ok: false, error: "bad-json" }, { status: 400, headers: NO_STORE });
  const table = typeof body.table === "string" ? body.table : "";
  if (!MASTER_SYNC_TABLES[table]) {
    return NextResponse.json(
      { ok: false, error: `presence-table-not-allowed:${table || "unknown"}` },
      { status: 422, headers: NO_STORE },
    );
  }
  const rawKeys = Array.isArray(body.keys) ? body.keys : null;
  if (!rawKeys || !rawKeys.length || rawKeys.length > MASTER_PRESENCE_MAX_KEYS) {
    return NextResponse.json(
      { ok: false, error: "presence-keys" },
      { status: 400, headers: NO_STORE },
    );
  }
  const keys: MasterPresenceKey[] = rawKeys.map((k) => ({
    pk: (k && typeof k === "object" && "pk" in k
      ? (k as { pk: Record<string, unknown> }).pk
      : {}) ?? {},
  }));
  const results = await withTenant(tenantId, (client) =>
    masterPresence(client as never, { tenantId, table, keys }),
  );
  return NextResponse.json({ ok: true, table, results }, { headers: NO_STORE });
}
