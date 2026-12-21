import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { withTenant } from "@asantech/db";
import {
  createSessionToken,
  readSession,
  resolveUserRole,
  setSessionCookie,
} from "@/lib/auth";
import { audit } from "@/lib/api";
import { isValidPinFormat } from "@/lib/pin";
import { demoGuard } from "@/lib/demo-guard";

// POST /api/auth/pin/set — set or change the CALLER'S OWN PIN.
// Body: { pin, currentPin?, password? }
//
// Why this exists (RBAC completion / audit F2): before this endpoint,
// NO api wrote user_credentials.pin_hash — a platform-onboarded owner
// had no PIN and could never create one, so every PIN-gated area
// (Reports, Accounting, Payroll) stayed locked for them forever.
//
// Proof rules — the caller must prove they own the account before the
// PIN moves:
//   - No PIN set yet  → the account password is required.
//   - PIN exists      → the current PIN *or* the account password.
// The PIN itself is never logged; the audit row records only that a
// set/change happened and which proof was used. On success the session
// cookie is re-issued with pin=true (the caller has just proven account
// ownership, exactly the assurance the PIN step itself provides), so a
// first-time owner lands in an unlocked session.
export async function POST(req: Request) {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const session = await readSession();
  if (!session) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as {
    pin?: unknown;
    currentPin?: unknown;
    password?: unknown;
  } | null;
  const pin = typeof body?.pin === "string" ? body.pin : "";
  if (!isValidPinFormat(pin)) {
    return NextResponse.json(
      { error: "PIN must be 4–6 digits" },
      { status: 400 },
    );
  }
  const currentPin =
    typeof body?.currentPin === "string" ? body.currentPin : "";
  const password = typeof body?.password === "string" ? body.password : "";

  const result = await withTenant(session.tenantId, async (client) => {
    const { rows } = await client.query<{
      password_hash: string | null;
      pin_hash: string | null;
    }>(
      "SELECT password_hash, pin_hash FROM user_credentials WHERE user_id = $1",
      [session.userId],
    );
    const cred = rows[0];
    if (!cred) {
      return { status: 400, error: "No credentials found for this user" };
    }
    const hadPin = Boolean(cred.pin_hash);

    // Establish proof of ownership.
    let via: "current_pin" | "password" | null = null;
    if (currentPin && cred.pin_hash) {
      if (
        isValidPinFormat(currentPin) &&
        (await bcrypt.compare(currentPin, cred.pin_hash))
      ) {
        via = "current_pin";
      }
    }
    if (!via && password && cred.password_hash) {
      if (await bcrypt.compare(password, cred.password_hash)) {
        via = "password";
      }
    }
    if (!via) {
      if (!currentPin && !password) {
        return {
          status: 400,
          error: hadPin
            ? "Enter your current PIN or your account password to change your PIN"
            : "Enter your account password to set your PIN",
        };
      }
      return {
        status: 401,
        error: hadPin
          ? "Current PIN or password is incorrect"
          : "Password is incorrect",
      };
    }

    const pinHash = await bcrypt.hash(pin, 10);
    await client.query(
      "UPDATE user_credentials SET pin_hash = $1 WHERE user_id = $2",
      [pinHash, session.userId],
    );
    await audit(
      client,
      session,
      hadPin ? "auth.pin_change" : "auth.pin_set",
      "user",
      session.userId,
      { via },
    );
    return { status: 200, error: null };
  });

  if (result.error) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status },
    );
  }

  const role =
    session.role ??
    (await resolveUserRole(session.tenantId, session.userId));
  const token = await createSessionToken({
    ...session,
    role,
    pinVerified: true,
  });
  await setSessionCookie(token, session.remember);
  return NextResponse.json({ ok: true, pinSet: true });
}
