// Local login preservation (owner Dec 16, 2026, URGENT: "logout
// baad Invalid login — data import owner login tootta hai").
//
// Root cause: the first live import deactivated every
// @offline.local account (Waqas owner + Counter 1/2) and archived
// their roles, so after logout the login.txt accounts were
// "Invalid login". The imported live owner login worked, but the
// local Waqas login must ALWAYS keep working.
//
// This repair runs on every app start (seed upgrade path) and at
// the end of every live import:
//   * Waqas (owner@offline.local) + Counter 1/2 stay ACTIVE with
//     the correct owner/counter role, whatever import archived;
//   * an archived email variant (owner+offline-demo@offline.local)
//     is renamed back when the canonical email is free;
//   * a missing credential row is restored from login.txt, and a
//     broken (was-inactive) account whose password no longer
//     matches login.txt is reset to the login.txt password/PIN —
//     existing broken installs self-heal on update/start.
//   * a healthy active account is never touched: a password the
//     owner changed in the app stays changed.

import bcrypt from "bcryptjs";

export const LOCAL_LOGINS = [
  { email: "owner@offline.local", name: "Waqas", role: "owner", label: "Waqas (Owner)" },
  { email: "counter@offline.local", name: "Counter 1", role: "counter", label: "Counter 1" },
  { email: "counter2@offline.local", name: "Counter 2", role: "counter", label: "Counter 2" },
];

/** Parse login.txt lines: "Waqas (Owner): email / password / PIN 1234". */
export function parseLoginFile(text) {
  const out = new Map();
  for (const line of String(text ?? "").split("\n")) {
    const m = line.match(/([\w.+-]+@offline\.local)\s*\/\s*(\S+)\s*\/\s*PIN\s*(\d{4})/i);
    if (m) out.set(m[1].toLowerCase(), { password: m[2], pin: m[3] });
  }
  return out;
}

async function ensureRole(client, tenantId, roleName) {
  const existing = await client.query(
    "SELECT id FROM roles WHERE tenant_id = $1 AND name = $2 LIMIT 1",
    [tenantId, roleName],
  );
  if (existing.rowCount) return existing.rows[0].id;
  // Archived seed role (offline-demo-owner) renames back.
  const archived = await client.query(
    "UPDATE roles SET name = $2 WHERE tenant_id = $1 AND name = $3 RETURNING id",
    [tenantId, roleName, `offline-demo-${roleName}`],
  ).catch(() => ({ rowCount: 0, rows: [] }));
  if (archived.rowCount) return archived.rows[0].id;
  const created = await client.query(
    "INSERT INTO roles (tenant_id, name, permissions) VALUES ($1, $2, $3) RETURNING id",
    [tenantId, roleName, JSON.stringify(roleName === "owner" ? { all: true } : {})],
  );
  return created.rows[0].id;
}

export async function healLocalLogins(client, tenantId, loginFileText = null) {
  const fromFile = parseLoginFile(loginFileText);
  const healed = [];
  for (const login of LOCAL_LOGINS) {
    const archivedEmail = login.email.replace("@", "+offline-demo@");
    const found = await client.query(
      `SELECT id, email, is_active, full_name, role_id FROM users
        WHERE tenant_id = $1 AND lower(email) IN ($2, $3)
        ORDER BY (lower(email) = $2) DESC LIMIT 1`,
      [tenantId, login.email, archivedEmail],
    );
    if (!found.rowCount) continue;
    const user = found.rows[0];
    const wasBroken = user.is_active === false || user.email !== login.email;
    const roleId = await ensureRole(client, tenantId, login.role);
    // Healthy account har start par UPDATE nahi — sirf farq ho tab.
    if (user.email !== login.email || user.full_name !== login.name
      || user.role_id !== roleId || user.is_active !== true) {
      await client.query(
        `UPDATE users
            SET email = $2, full_name = $3, role_id = $4, is_active = true
          WHERE id = $1 AND tenant_id = $5`,
        [user.id, login.email, login.name, roleId, tenantId],
      );
    }
    const cred = await client.query(
      "SELECT password_hash FROM user_credentials WHERE user_id = $1",
      [user.id],
    ).catch(() => ({ rowCount: 0, rows: [] }));
    const fileCred = fromFile.get(login.email);
    if (!cred.rowCount && fileCred) {
      await client.query(
        "INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES ($1, $2, $3, $4)",
        [
          user.id,
          tenantId,
          await bcrypt.hash(fileCred.password, 10),
          await bcrypt.hash(fileCred.pin, 10),
        ],
      ).catch(() => {});
      healed.push(`${login.email}:credential-restored`);
    } else if (wasBroken && cred.rowCount && fileCred) {
      const matches = await bcrypt
        .compare(fileCred.password, cred.rows[0].password_hash)
        .catch(() => false);
      if (!matches) {
        await client.query(
          `UPDATE user_credentials
              SET password_hash = $2, pin_hash = $3,
                  failed_login_count = 0, locked_until = NULL
            WHERE user_id = $1`,
          [
            user.id,
            await bcrypt.hash(fileCred.password, 10),
            await bcrypt.hash(fileCred.pin, 10),
          ],
        ).catch(() => {});
        healed.push(`${login.email}:password-restored-from-login-file`);
      }
    }
    if (wasBroken) healed.push(`${login.email}:reactivated`);
  }
  return healed;
}
