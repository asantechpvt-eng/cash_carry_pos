import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { readSession } from "@/lib/auth";
import { verifyOwnPassword } from "@/lib/approver";

// POST /api/auth/verify-password — check the signed-in user's OWN
// account password without changing anything. The till idle-lock
// unlock uses it (it replaces the old PIN unlock POST /api/auth/pin
// after the PIN system was removed on Dec 31, 2026): the lock is a
// device-local screen lock, and the password is the only credential
// that can open it.
export async function POST(req: Request) {
  const session = await readSession();
  if (!session) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as {
    password?: unknown;
  } | null;
  const password = typeof body?.password === "string" ? body.password : "";
  if (!password) {
    return NextResponse.json(
      { error: "Enter your password" },
      { status: 400 },
    );
  }
  const ok = await withTenant(session.tenantId, (client) =>
    verifyOwnPassword(client, session.userId, password),
  );
  if (!ok) {
    return NextResponse.json(
      { error: "Incorrect password" },
      { status: 401 },
    );
  }
  return NextResponse.json({ ok: true });
}
