// Server-side device-feed operations (used by the /iclock push routes
// and the staff device-id assignment). All functions take a tenant
// client — callers run them inside withTenant(...) AFTER the device
// has been resolved + key-verified via device_lookup().

import type { PoolClient } from "pg";
import {
  dayTimesFromPunches,
  deviceMayWriteDay,
  type ParsedPunch,
} from "@/lib/attendance-device";

export interface IngestResult {
  accepted: number;   // newly stored punches
  duplicates: number; // re-sent punches (idempotent no-ops)
  matched: number;    // newly stored punches resolved to a staff member
  daysTouched: string[]; // work dates whose day record was (re)written
}

/** Resolve a device user id to a staff user id within the tenant. */
export async function resolveDeviceUser(
  client: PoolClient,
  deviceUserId: string,
): Promise<string | null> {
  const res = await client.query<{ user_id: string }>(
    "SELECT user_id FROM employee_profiles WHERE device_user_id = $1",
    [deviceUserId],
  );
  return res.rows[0]?.user_id ?? null;
}

/**
 * (Re)build one day record from its stored punches — first punch in,
 * last punch out, status 'present', source 'device'. A human day
 * (manual / correction / leave / clock) is NEVER overwritten:
 * deviceMayWriteDay decides, and the punches remain stored + visible
 * next to the day either way.
 */
export async function recomputeDeviceDay(
  client: PoolClient,
  tenantId: string,
  userId: string,
  workDate: string,
): Promise<boolean> {
  const punchRes = await client.query<{ punch_at: string }>(
    `SELECT punch_at FROM attendance_punches
      WHERE user_id = $1 AND work_date = $2::date
      ORDER BY punch_at`,
    [userId, workDate],
  );
  const times = dayTimesFromPunches(
    punchRes.rows.map((r) => ({ punchAt: new Date(r.punch_at).toISOString() })),
  );
  if (!times) return false;

  const existingRes = await client.query(
    `SELECT source, status, corrected_at FROM attendance_records
      WHERE user_id = $1 AND work_date = $2::date`,
    [userId, workDate],
  );
  const existing = existingRes.rows[0];
  if (
    !deviceMayWriteDay(
      existing
        ? {
            source: existing.source,
            status: existing.status,
            correctedAt: existing.corrected_at
              ? new Date(existing.corrected_at).toISOString()
              : null,
          }
        : null,
    )
  ) {
    return false;
  }

  const me = await client.query<{ branch_id: string | null }>(
    "SELECT branch_id FROM users WHERE id = $1",
    [userId],
  );
  await client.query(
    `INSERT INTO attendance_records
       (tenant_id, user_id, branch_id, work_date, clock_in_at,
        clock_out_at, status, marked_by, source)
     VALUES ($1,$2,$3,$4::date,$5,$6,'present',NULL,'device')
     ON CONFLICT (tenant_id, user_id, work_date) DO UPDATE SET
       clock_in_at = EXCLUDED.clock_in_at,
       clock_out_at = EXCLUDED.clock_out_at,
       status = 'present', source = 'device', updated_at = now()`,
    [tenantId, userId, me.rows[0]?.branch_id ?? null, workDate, times.clockInAt, times.clockOutAt],
  );
  return true;
}

/**
 * Store a batch of parsed punches idempotently and refresh every
 * affected day. Runs inside the device's tenant context.
 */
export async function ingestPunches(
  client: PoolClient,
  tenantId: string,
  device: { id: string; serial: string },
  punches: readonly ParsedPunch[],
): Promise<IngestResult> {
  let accepted = 0, duplicates = 0, matched = 0;
  const dayKeys = new Map<string, { userId: string; workDate: string }>();

  for (const p of punches) {
    const userId = await resolveDeviceUser(client, p.deviceUserId);
    const res = await client.query(
      `INSERT INTO attendance_punches
         (tenant_id, device_id, device_serial, device_user_id, user_id,
          punch_at, work_date, punch_state, verify_mode, raw_line)
       VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10)
       ON CONFLICT (tenant_id, device_serial, device_user_id, punch_at, punch_state)
       DO NOTHING
       RETURNING id`,
      [
        tenantId, device.id, device.serial, p.deviceUserId, userId,
        p.punchAt, p.workDate, p.punchState, p.verifyMode, p.rawLine,
      ],
    );
    if (res.rowCount === 0) { duplicates += 1; continue; }
    accepted += 1;
    if (userId) {
      matched += 1;
      dayKeys.set(`${userId}|${p.workDate}`, { userId, workDate: p.workDate });
    }
  }

  const daysTouched: string[] = [];
  for (const { userId, workDate } of dayKeys.values()) {
    if (await recomputeDeviceDay(client, tenantId, userId, workDate)) {
      daysTouched.push(workDate);
    }
  }
  await client.query(
    "UPDATE attendance_devices SET last_seen_at = now(), updated_at = now() WHERE id = $1",
    [device.id],
  );
  return { accepted, duplicates, matched, daysTouched };
}

/**
 * After a device user id is assigned to a staff member: attach every
 * previously-unmatched punch carrying that id and build its days.
 * Returns how many punches were attached.
 */
export async function backfillUnmatchedPunches(
  client: PoolClient,
  tenantId: string,
  deviceUserId: string,
  userId: string,
): Promise<number> {
  const res = await client.query<{ work_date: string }>(
    `UPDATE attendance_punches SET user_id = $2
      WHERE device_user_id = $1 AND user_id IS NULL
      RETURNING work_date::text AS work_date`,
    [deviceUserId, userId],
  );
  const dates = [...new Set(res.rows.map((r) => r.work_date))];
  for (const d of dates) {
    await recomputeDeviceDay(client, tenantId, userId, d);
  }
  return res.rowCount ?? 0;
}
