import { deviceLookup } from "@asantech/db";
import { deviceKeyMatches } from "@/lib/attendance-device";

// /iclock/getrequest — the ADMS command poll. This system never pushes
// commands back to machines (enrolment happens ON the device), so an
// authenticated poll is answered "OK" with no command body — the
// reply the protocol expects when there is nothing to do. Same
// serial + device-key authentication as /iclock/cdata.

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const serial = url.searchParams.get("SN") ?? url.searchParams.get("sn");
  const key = url.searchParams.get("key") ?? req.headers.get("x-device-key");
  if (!serial || !key) {
    return new Response("ERROR: unauthorized device", { status: 403 });
  }
  const device = await deviceLookup(serial);
  if (!device || !device.is_active || !deviceKeyMatches(key, device.key_hash)) {
    return new Response("ERROR: unauthorized device", { status: 403 });
  }
  return new Response("OK", {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}
