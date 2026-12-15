import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { withTenant } from "@asantech/db";
import {
  createSessionToken,
  readSession,
  resolveUserRole,
  setSessionCookie,
} from "@/lib/auth";

// POST /api/auth/pin — verify the till PIN for the logged-in user.
// Runs inside withTenant(...): the credential row is read under RLS, so it
// can only ever be the session tenant's own row. On success the session
// cookie is re-issued with pin=true.
export async function POST(req: Request) {
  const session = await readSession();
  if (!session) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as {
    pin?: unknown;
  } | null;
  const pin = typeof body?.pin === "string" ? body.pin : "";
  if (!/^\d{4,6}$/.test(pin)) {
    return NextResponse.json(
      { error: "PIN must be 4–6 digits" },
      { status: 400 },
    );
  }

  const cred = await withTenant(session.tenantId, async (client) => {
    const { rows } = await client.query<{ pin_hash: string | null }>(
      "SELECT pin_hash FROM user_credentials WHERE user_id = $1",
      [session.userId],
    );
    return rows[0] ?? null;
  });
  if (!cred?.pin_hash) {
    return NextResponse.json(
      { error: "No PIN is set for this user" },
      { status: 400 },
    );
  }
  const ok = await bcrypt.compare(pin, cred.pin_hash);
  if (!ok) {
    return NextResponse.json({ error: "Incorrect PIN" }, { status: 401 });
  }

  // Refresh the role claim on re-issue: a pre-role token gains its role
  // here, so the DB fallback is only ever needed until the next PIN step.
  const role =
    session.role ??
    (await resolveUserRole(session.tenantId, session.userId));
  const token = await createSessionToken({
    ...session,
    role,
    pinVerified: true,
  });
  await setSessionCookie(token, session.remember);
  return NextResponse.json({ ok: true });
}
