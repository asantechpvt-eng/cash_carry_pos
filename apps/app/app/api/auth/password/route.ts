import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { withTenant } from "@asantech/db";
import { readSession } from "@/lib/auth";
import { verifyOwnPassword } from "@/lib/approver";

// POST /api/auth/password — change the signed-in user's OWN password.
// Body: { currentPassword, newPassword }. The current password proves
// ownership; the new one (at least 4 characters) is bcrypt-hashed and
// replaces password_hash on the user's own credential row. This is
// the password-based replacement for the old PIN set/change flow
// (the PIN system was removed on Dec 31, 2026).
export async function POST(req: Request) {
  const session = await readSession();
  if (!session) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as {
    currentPassword?: unknown;
    newPassword?: unknown;
  } | null;
  const currentPassword =
    typeof body?.currentPassword === "string" ? body.currentPassword : "";
  const newPassword =
    typeof body?.newPassword === "string" ? body.newPassword : "";
  if (!currentPassword) {
    return NextResponse.json(
      { error: "Enter your current password" },
      { status: 400 },
    );
  }
  if (newPassword.length < 4) {
    return NextResponse.json(
      { error: "New password must be at least 4 characters", code: "PASSWORD_WEAK" },
      { status: 400 },
    );
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const ok = await verifyOwnPassword(client, session.userId, currentPassword);
    if (!ok) return { ok: false as const };
    const hash = await bcrypt.hash(newPassword, 10);
    await client.query(
      `INSERT INTO user_credentials (user_id, tenant_id, password_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE
         SET password_hash = EXCLUDED.password_hash,
             password_changed_at = now(), updated_at = now()`,
      [session.userId, session.tenantId, hash],
    );
    return { ok: true as const };
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: "Incorrect current password" },
      { status: 401 },
    );
  }
  return NextResponse.json({ ok: true });
}
