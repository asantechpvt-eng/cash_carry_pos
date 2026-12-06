import { deviceLookup, withTenant } from "@asantech/db";
import {
  admsHandshakeOptions,
  deviceKeyMatches,
  parseAttlogBody,
} from "@/lib/attendance-device";
import { ingestPunches } from "@/lib/attendance-device-server";

// /iclock/cdata — the ZKTeco-style ADMS push endpoint (051).
//
// SESSION-LESS BY DESIGN: a fingerprint machine has no user session.
// Authentication is the device itself — its serial must be REGISTERED
// to a tenant (POST /api/staff/devices, owner-only) and every request
// must carry the per-device key (as ?key=… in the push URL the owner
// configures on the machine, or the X-Device-Key header). Resolution
// goes through device_lookup() — the one sanctioned pre-auth read —
// and only the key hash is ever compared; after that, all writes run
// inside withTenant(device.tenant_id) under RLS like any other code.
//
//   GET  — the ADMS handshake: reply with the option block (stamps at
//          0 = "send everything"; the server dedupes re-sends).
//   POST — data upload. table=ATTLOG bodies are parsed and ingested
//          idempotently; other tables (OPERLOG, ERRORLOG, USERINFO…)
//          are acknowledged "OK" and ignored — attendance is the only
//          feed this system consumes today.
//
// INFRA NOTE: these paths must be reachable at the app's public
// origin — if the reverse proxy ever grows path-level rules, /iclock/*
// must route to the app like /api/* does.

export const dynamic = "force-dynamic";

function text(body: string, status = 200) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

async function authenticate(req: Request) {
  const url = new URL(req.url);
  const serial = url.searchParams.get("SN") ?? url.searchParams.get("sn");
  if (!serial) return null;
  const key = url.searchParams.get("key") ?? req.headers.get("x-device-key");
  if (!key) return null;
  const device = await deviceLookup(serial);
  if (!device || !device.is_active) return null;
  if (!deviceKeyMatches(key, device.key_hash)) return null;
  return device;
}

export async function GET(req: Request) {
  const device = await authenticate(req);
  if (!device) return text("ERROR: unauthorized device", 403);
  const url = new URL(req.url);
  const serial = url.searchParams.get("SN") ?? url.searchParams.get("sn") ?? "";
  return text(admsHandshakeOptions(serial));
}

export async function POST(req: Request) {
  const device = await authenticate(req);
  if (!device) return text("ERROR: unauthorized device", 403);
  const url = new URL(req.url);
  const table = (url.searchParams.get("table") ?? "").toUpperCase();
  const body = await req.text();

  if (table === "ATTLOG" || table === "") {
    const { punches } = parseAttlogBody(body);
    if (punches.length > 0) {
      await withTenant(device.tenant_id, (client) =>
        ingestPunches(client, device.tenant_id, { id: device.device_id, serial: url.searchParams.get("SN") ?? "" }, punches),
      );
    } else {
      await withTenant(device.tenant_id, async (client) => {
        await client.query(
          "UPDATE attendance_devices SET last_seen_at = now(), updated_at = now() WHERE id = $1",
          [device.device_id],
        );
      });
    }
  }
  // ADMS acknowledgement — the device clears its buffer on "OK".
  return text("OK");
}
