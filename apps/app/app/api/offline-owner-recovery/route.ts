import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { platformListTenants, withTenant } from "@asantech/db";
import { audit } from "@/lib/api";
import {
  RECOVERY_UNAVAILABLE,
  parseLoginFileOwnerEntry,
  parseRecoveryCreate,
  parseRecoveryReset,
  rewriteLoginFileOwner,
} from "@/lib/offline-owner-recovery";

// Offline owner recovery (owner Dec 28, 2026) — the login screen's
// "Locked out? Recover owner access" on the OFFLINE DESKTOP build
// only. It exists so the owner can never be locked out of his own
// shop (Dec 28: an import changed his login name silently and the
// PIN heal lagged the password heal). It is NOT a signup:
//   * the route answers only inside the offline desktop server
//     (OFFLINE_POS=1) and only to a loopback request — counter
//     PCs reach the main computer over the LAN and get a 404;
//   * creating an owner is possible only while this computer has
//     NO active owner at all (checked again inside the insert
//     transaction);
//   * with an active owner present, the owner first proves
//     himself — either with the password/PIN written in this
//     PC's own login.txt, or with a live owner sign-in on the
//     shop's own sync server — and then types his OWN new
//     password/PIN. Nothing here invents a credential.
//   * verification attempts are rate limited (5 fails → 15 min).
// On the live web none of this exists: the route 404s.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function unavailable(status = 404) {
  return NextResponse.json(
    { ok: false, error: RECOVERY_UNAVAILABLE },
    { status, headers: NO_STORE },
  );
}

/** Offline desktop server + a request from this very computer. */
function isLocalOfflineRequest(req: Request): boolean {
  if (process.env.OFFLINE_POS !== "1") return false;
  if (req.headers.get("x-forwarded-for")) return false;
  const host = (req.headers.get("host") ?? "").toLowerCase();
  return (
    host.startsWith("127.0.0.1") ||
    host.startsWith("localhost") ||
    host.startsWith("[::1]")
  );
}

function homeDir(): string | null {
  return process.env.OFFLINE_HOME_DIR || null;
}

function readLoginFile(): string | null {
  const dir = homeDir();
  if (!dir) return null;
  const file = join(dir, "login.txt");
  try {
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  } catch {
    return null;
  }
}

function writeLoginFile(text: string): void {
  const dir = homeDir();
  if (!dir) return;
  const file = join(dir, "login.txt");
  writeFileSync(file, text, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* best effort */
  }
}

/** The local DB holds exactly one shop; anything else is not a
 *  state recovery may act on. */
async function localTenantId(): Promise<string | null> {
  const tenants = await platformListTenants().catch(() => []);
  const active = tenants.filter((t) => t.status === "active");
  if (active.length !== 1) return null;
  return active[0].tenant_id;
}

interface OwnerRow {
  id: string;
  full_name: string;
  email: string | null;
}

async function activeOwners(
  tenantId: string,
): Promise<OwnerRow[]> {
  return withTenant(tenantId, async (client) => {
    const { rows } = await client.query<OwnerRow>(
      `SELECT u.id, u.full_name, u.email
         FROM users u JOIN roles r ON r.id = u.role_id
        WHERE lower(r.name) = 'owner' AND u.is_active = true
        ORDER BY u.created_at`,
    );
    return rows;
  });
}

/** The persisted "your login name is now …" notice, shown only
 *  while it is still true: the announced name belongs to an
 *  active user and this PC's seed owner login is not the active
 *  one. Self-cleaning — no stale notice can outlive its fact. */
async function currentLoginNameNotice(
  tenantId: string,
): Promise<string | null> {
  const dir = homeDir();
  if (!dir) return null;
  try {
    const file = join(dir, "login-name-notice.json");
    if (!existsSync(file)) return null;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as {
      loginName?: unknown;
    };
    const loginName =
      typeof parsed.loginName === "string" ? parsed.loginName : "";
    if (!loginName) return null;
    return await withTenant(tenantId, async (client) => {
      const named = await client.query(
        `SELECT 1 FROM users
          WHERE is_active = true
            AND (lower(email) = lower($1)
                 OR lower(split_part(email, '@', 1)) = lower($1))
          LIMIT 1`,
        [loginName],
      );
      if (!named.rowCount) return null;
      const seed = await client.query(
        `SELECT 1 FROM users
          WHERE is_active = true AND lower(email) = 'owner@offline.local'
          LIMIT 1`,
      );
      return seed.rowCount ? null : loginName;
    });
  } catch {
    return null;
  }
}

// Verification rate limit: 5 failures lock recovery for 15
// minutes on this computer (in-memory, like the sync register).
const attempts = new Map<string, { count: number; resetAt: number }>();

function verifyLocked(key: string): boolean {
  const row = attempts.get(key);
  if (!row || row.resetAt <= Date.now()) return false;
  return row.count >= 5;
}

function recordVerifyFailure(key: string): void {
  const now = Date.now();
  const row = attempts.get(key);
  if (!row || row.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + 15 * 60_000 });
    return;
  }
  row.count += 1;
}

function clearVerifyFailures(key: string): void {
  attempts.delete(key);
}

export async function GET(req: Request) {
  if (!isLocalOfflineRequest(req)) return unavailable();
  // Dec 31, 2026: past this gate the request is provably the
  // offline app on this very computer, so a failed check answers
  // with a short `reason` code — the login screen shows the owner
  // the actual wajah instead of a silently missing link. The
  // security gate above keeps its bare 404 (nothing to learn
  // from the live web or the LAN).
  const tenantId = await localTenantId();
  if (!tenantId) {
    return NextResponse.json(
      { ok: false, error: RECOVERY_UNAVAILABLE, reason: "tenant" },
      { status: 404, headers: NO_STORE },
    );
  }
  const owners = await activeOwners(tenantId).catch(() => null);
  if (!owners) {
    return NextResponse.json(
      { ok: false, error: RECOVERY_UNAVAILABLE, reason: "accounts" },
      { status: 404, headers: NO_STORE },
    );
  }
  const loginNameNotice = await currentLoginNameNotice(tenantId);
  return NextResponse.json(
    {
      ok: true,
      mode: owners.length === 0 ? "create" : "verify",
      loginNameNotice,
    },
    { headers: NO_STORE },
  );
}

async function createOwner(
  tenantId: string,
  body: unknown,
): Promise<Response> {
  const parsed = parseRecoveryCreate(body);
  if ("error" in parsed) {
    return NextResponse.json(
      { ok: false, error: parsed.error },
      { status: 400, headers: NO_STORE },
    );
  }
  const { fullName, username, password, pin } = parsed.input;
  const passwordHash = await bcrypt.hash(password, 10);
  const pinHash = await bcrypt.hash(pin, 10);
  const result = await withTenant(tenantId, async (client) => {
    // Atomic zero-owner re-check inside the transaction: two
    // windows racing can never both create an owner.
    const owners = await client.query(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
        WHERE lower(r.name) = 'owner' AND u.is_active = true
        FOR UPDATE OF u`,
    );
    if (owners.rowCount) return { refused: true as const };
    const existing = await client.query<{ id: string; role_name: string | null }>(
      `SELECT u.id, lower(r.name) AS role_name
         FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE lower(u.email) = lower($1)
           OR lower(split_part(u.email, '@', 1)) = lower($1)
        LIMIT 1`,
      [username],
    );
    if (existing.rowCount && existing.rows[0].role_name !== "owner") {
      return { refused: true as const };
    }
    let role = await client.query<{ id: string }>(
      "SELECT id FROM roles WHERE name = 'owner' LIMIT 1",
    );
    if (!role.rowCount) {
      role = await client.query<{ id: string }>(
        `INSERT INTO roles (tenant_id, name, permissions)
         VALUES ($1, 'owner', $2) RETURNING id`,
        [tenantId, JSON.stringify({ all: true })],
      );
    }
    const branch = await client.query<{ id: string }>(
      "SELECT id FROM branches ORDER BY created_at LIMIT 1",
    );
    let userId: string;
    if (existing.rowCount) {
      // The retired owner row itself: bring it back with the
      // owner's own new credentials — history stays attached.
      userId = existing.rows[0].id;
      await client.query(
        `UPDATE users
            SET full_name = $2, role_id = $3, is_active = true,
                branch_id = COALESCE(branch_id, $4)
          WHERE id = $1`,
        [userId, fullName, role.rows[0].id, branch.rows[0]?.id ?? null],
      );
    } else {
      const created = await client.query<{ id: string }>(
        `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [tenantId, branch.rows[0]?.id ?? null, role.rows[0].id, fullName, username],
      );
      userId = created.rows[0].id;
    }
    await client.query(
      `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE
         SET password_hash = EXCLUDED.password_hash,
             pin_hash = EXCLUDED.pin_hash,
             failed_login_count = 0, locked_until = NULL`,
      [userId, tenantId, passwordHash, pinHash],
    );
    await audit(
      client,
      { tenantId, userId, pinVerified: true, role: "owner" },
      "owner.recovery.create",
      "user",
      userId,
      { via: "login-screen-recovery", username },
    );
    return { userId };
  }).catch(() => null);
  if (!result || "refused" in result) return unavailable(409);
  // login.txt becomes the authority for this login: heal will
  // protect exactly this account from now on.
  const text = readLoginFile() ?? "";
  writeLoginFile(
    rewriteLoginFileOwner(text, {
      identifier: username,
      password,
      pin,
      label: `${fullName} (Owner)`,
    }),
  );
  return NextResponse.json(
    { ok: true, created: true, username },
    { headers: NO_STORE },
  );
}

async function verifyByFile(
  tenantId: string,
  filePassword: string,
  filePin: string,
): Promise<OwnerRow | null> {
  const text = readLoginFile();
  if (!text) return null;
  const entry = parseLoginFileOwnerEntry(text);
  if (!entry) return null;
  if (entry.password !== filePassword || entry.pin !== filePin) return null;
  const owners = await activeOwners(tenantId);
  if (!owners.length) return null;
  const byIdentifier = owners.find(
    (o) =>
      (o.email ?? "").toLowerCase() === entry.identifier ||
      (o.email ?? "").split("@")[0].toLowerCase() === entry.identifier,
  );
  if (byIdentifier) return byIdentifier;
  const labelName = entry.label.replace(/\(owner\)/i, "").trim().toLowerCase();
  const byName = owners.find(
    (o) => o.full_name.trim().toLowerCase() === labelName,
  );
  return byName ?? (owners.length === 1 ? owners[0] : null);
}

async function verifyByLive(
  liveUsername: string,
  livePassword: string,
): Promise<{ fullName: string } | null> {
  const dir = homeDir();
  if (!dir) return null;
  let serverUrl = "";
  try {
    const cfg = JSON.parse(
      readFileSync(join(dir, "sync-config.json"), "utf8"),
    ) as { serverUrl?: unknown };
    if (typeof cfg.serverUrl === "string") serverUrl = cfg.serverUrl;
  } catch {
    return null;
  }
  if (!serverUrl) return null;
  const base = serverUrl.replace(/\/$/, "");
  try {
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: liveUsername, password: livePassword }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!loginRes.ok) return null;
    const cookies = (loginRes.headers as Headers & {
      getSetCookie?: () => string[];
    }).getSetCookie?.() ?? [];
    const cookieHeader = cookies.map((c) => c.split(";")[0]).join("; ");
    if (!cookieHeader) return null;
    const meRes = await fetch(`${base}/api/me`, {
      headers: { Cookie: cookieHeader },
      signal: AbortSignal.timeout(15_000),
    });
    if (!meRes.ok) return null;
    const me = (await meRes.json().catch(() => null)) as {
      role?: unknown;
      user?: { full_name?: unknown } | null;
    } | null;
    if (!me || me.role !== "owner") return null;
    const fullName =
      typeof me.user?.full_name === "string" ? me.user.full_name : "";
    return { fullName };
  } catch {
    return null;
  }
}

async function resetOwner(
  tenantId: string,
  body: unknown,
): Promise<Response> {
  const parsed = parseRecoveryReset(body);
  if ("error" in parsed) {
    return NextResponse.json(
      { ok: false, error: parsed.error },
      { status: 400, headers: NO_STORE },
    );
  }
  const input = parsed.input;
  const lockKey = `reset:${input.method}`;
  if (verifyLocked(lockKey)) {
    return NextResponse.json(
      {
        ok: false,
        error: "Too many tries. Please wait 15 minutes and try again.",
      },
      { status: 429, headers: NO_STORE },
    );
  }
  let target: OwnerRow | null = null;
  if (input.method === "file") {
    target = await verifyByFile(tenantId, input.filePassword, input.filePin)
      .catch(() => null);
  } else {
    const live = await verifyByLive(input.liveUsername, input.livePassword);
    if (live) {
      const owners = await activeOwners(tenantId).catch(() => []);
      target =
        owners.find(
          (o) =>
            o.full_name.trim().toLowerCase() ===
            live.fullName.trim().toLowerCase(),
        ) ?? (owners.length === 1 ? owners[0] : null);
    }
  }
  if (!target) {
    recordVerifyFailure(lockKey);
    return NextResponse.json(
      { ok: false, error: "Those details did not match. Please check and try again." },
      { status: 401, headers: NO_STORE },
    );
  }
  clearVerifyFailures(lockKey);
  const passwordHash = await bcrypt.hash(input.newPassword, 10);
  const pinHash = await bcrypt.hash(input.newPin, 10);
  const done = await withTenant(tenantId, async (client) => {
    await client.query(
      `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE
         SET password_hash = EXCLUDED.password_hash,
             pin_hash = EXCLUDED.pin_hash,
             failed_login_count = 0, locked_until = NULL`,
      [target.id, tenantId, passwordHash, pinHash],
    );
    await audit(
      client,
      { tenantId, userId: target.id, pinVerified: true, role: "owner" },
      "owner.recovery.reset",
      "user",
      target.id,
      { via: input.method },
    );
    return true;
  }).catch(() => false);
  if (!done) return unavailable(500);
  // login.txt follows the owner's own new credentials, keeping
  // the identifier the account actually answers to.
  const identifier = (target.email ?? "").trim();
  if (identifier) {
    const text = readLoginFile() ?? "";
    writeLoginFile(
      rewriteLoginFileOwner(text, {
        identifier,
        password: input.newPassword,
        pin: input.newPin,
        label: `${target.full_name} (Owner)`,
      }),
    );
  }
  return NextResponse.json(
    { ok: true, reset: true, username: identifier },
    { headers: NO_STORE },
  );
}

export async function POST(req: Request) {
  if (!isLocalOfflineRequest(req)) return unavailable();
  const tenantId = await localTenantId();
  if (!tenantId) return unavailable();
  const body = (await req.json().catch(() => null)) as {
    action?: unknown;
  } | null;
  if (body?.action === "create") return createOwner(tenantId, body);
  if (body?.action === "reset") return resetOwner(tenantId, body);
  return unavailable(400);
}
