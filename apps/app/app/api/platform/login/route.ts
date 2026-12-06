import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { platformLookup } from "@asantech/db";
import {
  createPlatformToken,
  setPlatformCookie,
} from "@/lib/platform";

// POST /api/platform/login — AsanTech staff only. A separate surface
// from tenant login: the credential row comes from platform_lookup()
// (SECURITY DEFINER), and success issues the PLATFORM cookie — which
// no tenant route accepts, exactly as no platform route accepts the
// tenant cookie.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as {
    email?: unknown;
    password?: unknown;
  } | null;
  const email = typeof body?.email === "string" ? body.email.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!email || !password) {
    return NextResponse.json(
      { error: "Email and password are required" },
      { status: 400 },
    );
  }
  const admin = await platformLookup(email);
  if (!admin) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 },
    );
  }
  const ok = await bcrypt.compare(password, admin.password_hash);
  if (!ok) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 },
    );
  }
  const token = await createPlatformToken({
    id: admin.admin_id,
    email: admin.email,
    name: admin.name,
  });
  await setPlatformCookie(token);
  return NextResponse.json({
    ok: true,
    admin: { id: admin.admin_id, email: admin.email, name: admin.name },
  });
}
