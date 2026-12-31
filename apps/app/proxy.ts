// App proxy (Next 16 middleware convention) — ONE job: the Server
// account gate (owner Dec 31, 2026; migration 268).
//
// A Server-account session (JWT claim `srv`, set at login from
// users.is_server_account) may call ONLY its own Server page APIs
// (+ /api/me, the PIN step and logout — lib/server-account-core.ts
// SERVER_ALLOWED_API_PATHS). Every other API route answers 403.
// This is the central enforcement: it runs ahead of every /api/*
// route, so no route can forget the gate, and hiding sidebar
// entries is never the protection.
//
// Fail-open BY DESIGN for everything that is not a verified Server
// token: no cookie, a bad/expired token, a missing AUTH_SECRET, or
// any token without the srv claim passes through untouched — the
// route's own requireSession() stays the auth authority, and
// normal accounts behave exactly as before this file existed. The
// gate can only ever RESTRICT a session that a verified token
// proves is the Server account.

import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";
import { SESSION_COOKIE } from "@/lib/auth";
import {
  SERVER_API_REFUSAL,
  serverGateRefuses,
} from "@/lib/server-account-core";

export const config = {
  matcher: ["/api/:path*"],
};

export async function proxy(req: NextRequest) {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return;
  const secret = process.env.AUTH_SECRET;
  if (!secret) return;
  let serverAccount = false;
  try {
    const { payload } = await jwtVerify(
      token,
      new TextEncoder().encode(secret),
    );
    serverAccount = payload.srv === true;
  } catch {
    return; // unverifiable token — the route itself will 401
  }
  if (!serverGateRefuses({ pathname: req.nextUrl.pathname, serverAccount })) {
    return;
  }
  return NextResponse.json(
    { error: SERVER_API_REFUSAL, code: "SERVER_ACCOUNT_ONLY" },
    { status: 403 },
  );
}

export default proxy;
