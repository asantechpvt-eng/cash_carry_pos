import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  optString,
  readJson,
  requireRole,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { ATTENDANCE_MANAGER_ROLES } from "@/lib/staff-attendance";
import { generateDeviceKey, hashDeviceKey } from "@/lib/attendance-device";

// Fingerprint device registration (owner order, Oct 19 2026).
// GET  — owner + manager may VIEW the tenant's machines (serial,
//        name, active, last seen). Key material is NEVER returned —
//        only whether a key exists (it always does).
// POST — OWNER ONLY: register a machine by serial + display name. The
//        server generates the device key and returns it EXACTLY ONCE
//        in this response — the owner enters it in the machine's
//        ADMS/cloud-server settings; only its SHA-256 hash is stored.
//        Re-registering the same serial rotates the key (the old key
//        dies immediately) and reactivates the device.

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ATTENDANCE_MANAGER_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const devices = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT id, serial, name, is_active, last_seen_at, created_at
         FROM attendance_devices
        ORDER BY name`,
    );
    return res.rows;
  });
  return NextResponse.json({ devices });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const serial = optString(body.serial, 128);
  if (!serial) return badRequest("serial is required (the machine's serial number)");
  const name = optString(body.name, 120);
  if (name === undefined) return badRequest("name is invalid");

  const key = generateDeviceKey();
  const device = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `INSERT INTO attendance_devices (tenant_id, serial, name, key_hash, is_active)
       VALUES ($1,$2,$3,$4,true)
       ON CONFLICT (tenant_id, serial) DO UPDATE SET
         name = EXCLUDED.name, key_hash = EXCLUDED.key_hash,
         is_active = true, updated_at = now()
       RETURNING id, serial, name, is_active`,
      [session.tenantId, serial, name ?? serial, hashDeviceKey(key)],
    );
    await audit(client, session, "staff.device_register", "attendance_device", res.rows[0].id, {
      serial,
      name: name ?? serial,
    });
    return res.rows[0];
  });
  // The one and only time the key is visible.
  return NextResponse.json({ device, deviceKey: key });
}
