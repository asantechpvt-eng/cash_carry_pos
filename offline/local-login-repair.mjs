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
import { normalizeUserName } from "./user-name.mjs";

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


/** Duplicate Counter N retire (owner Dec 19, 2026: Counter 1
 *  login, session opened on Counter 3; phir owner: "Live wala
 *  aur offline wala hisaab alag hi rakho, same name se kabhi
 *  user ban hi na sake"). The offline seed created Counter 1/2
 *  local logins; the live import brought the live Counter 1/2
 *  users holding seats 1/2, so the local Counter 1 was silently
 *  assigned seat 3. One name = one active account: the local
 *  duplicate login retires (deactivated, seat freed, local
 *  password/PIN keep working on the live account, username
 *  counter1) — lekin uska hisaab MOVE/MERGE nahi hota. Offline
 *  session, punched sales, invoice numbers aur drawer history
 *  jahan thay wahin alag rehte hain; live Counter N ka hisaab
 *  us se alag hai. Nayi punching sirf live Counter N par hogi.
 *  Returns true when this login is retired (skip normal heal). */
async function mergeDuplicateCounter(client, tenantId, login, user, fromFile) {
  const seatMatch = /^Counter (\d{1,2})$/.exec(login.name);
  if (!seatMatch || login.role !== "counter") return false;
  const seat = Number(seatMatch[1]);
  const dup = await client.query(
    `SELECT id, email, full_name, till_counter_no FROM users
      WHERE tenant_id = $1 AND id <> $2 AND is_active = true
        AND till_counter_no = $3
        AND lower(email) NOT LIKE '%@offline.local'
      LIMIT 1`,
    [tenantId, user.id, seat],
  ).catch(() => ({ rowCount: 0, rows: [] }));
  if (!dup.rowCount) return false;
  const live = dup.rows[0];
  const localCred = await client.query(
    "SELECT password_hash, pin_hash FROM user_credentials WHERE user_id = $1",
    [user.id],
  ).catch(() => ({ rowCount: 0, rows: [] }));
  const firstMerge = user.is_active === true;
  if (localCred.rowCount) {
    // Local password/PIN are the shop's counter login; they keep
    // working on the merged live account. Re-copy after an
    // import overwrote the live credential; with login.txt in
    // hand, only when the merged account no longer matches it.
    let copy = firstMerge || !fromFile.get(login.email);
    if (!copy) {
      const liveCred = await client.query(
        "SELECT password_hash FROM user_credentials WHERE user_id = $1",
        [live.id],
      ).catch(() => ({ rowCount: 0, rows: [] }));
      const matches = liveCred.rowCount
        ? await bcrypt.compare(fromFile.get(login.email).password, liveCred.rows[0].password_hash).catch(() => false)
        : false;
      copy = !matches;
    }
    if (copy) {
      await client.query(
        `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE
           SET password_hash = EXCLUDED.password_hash,
               pin_hash = EXCLUDED.pin_hash,
               failed_login_count = 0, locked_until = NULL`,
        [live.id, tenantId, localCred.rows[0].password_hash, localCred.rows[0].pin_hash],
      ).catch(() => {});
    }
  }
  if (!firstMerge) return true;
  // Hisaab alag (owner Dec 19): session/sales/invoice/drawer
  // history bilkul nahi chherni — sirf duplicate login band.
  await client.query(
    `UPDATE users
        SET is_active = false, till_counter_no = NULL,
            email = $2
      WHERE id = $1 AND tenant_id = $3`,
    [user.id, login.email.replace("@", "+offline-demo@"), tenantId],
  ).catch(() => {});
  return true;
}

export async function healLocalLogins(client, tenantId, loginFileText = null) {
  const fromFile = parseLoginFile(loginFileText);
  const healed = [];
  for (const login of LOCAL_LOGINS) {
    const archivedEmail = login.email.replace("@", "+offline-demo@");
    const found = await client.query(
      `SELECT id, email, is_active, full_name, role_id, till_counter_no FROM users
        WHERE tenant_id = $1 AND lower(email) IN ($2, $3)
        ORDER BY (lower(email) = $2) DESC LIMIT 1`,
      [tenantId, login.email, archivedEmail],
    );
    if (!found.rowCount) continue;
    const user = found.rows[0];
    if (await mergeDuplicateCounter(client, tenantId, login, user, fromFile)) {
      healed.push(`${login.email}:duplicate-retired-hisaab-separate`);
      continue;
    }
    // Same name, doosra active user (live import) maujood ho to
    // local login dobara active nahi hoga — ek naam ek active
    // account, hisaab dono ka alag (owner Dec 19). Local row,
    // uski sales/session history bilkul nahi chheri jati; sirf
    // duplicate login band rehta hai.
    const others = await client.query(
      `SELECT id, full_name, email FROM users
        WHERE tenant_id = $1 AND id <> $2 AND is_active = true`,
      [tenantId, user.id],
    ).catch(() => ({ rows: [] }));
    const sameNameLive = others.rows.find(
      (o) => normalizeUserName(o.full_name) === normalizeUserName(login.name),
    );
    if (sameNameLive) {
      // Counter2 login nahi (owner Dec 19): local Counter 2
      // retire ho gaya lekin uska password live Counter 2 par
      // copy nahi hua tha (seat match na ho to merge wala rasta
      // nahi chalta) — plain counter2 do active rows ki wajah
      // se ambiguous bhi tha. Local password/PIN live same-name
      // account par copy karo taake counter2 login chale; hisaab
      // dono ka alag, history nahi chherni.
      const localCred = await client.query(
        "SELECT password_hash, pin_hash FROM user_credentials WHERE user_id = $1",
        [user.id],
      ).catch(() => ({ rowCount: 0, rows: [] }));
      if (localCred.rowCount) {
        const fileCred = fromFile.get(login.email);
        let copy = user.is_active === true || !fileCred;
        if (!copy) {
          const liveCred = await client.query(
            "SELECT password_hash FROM user_credentials WHERE user_id = $1",
            [sameNameLive.id],
          ).catch(() => ({ rowCount: 0, rows: [] }));
          copy = !(liveCred.rowCount && await bcrypt
            .compare(fileCred.password, liveCred.rows[0].password_hash)
            .catch(() => false));
        }
        if (copy) {
          await client.query(
            `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (user_id) DO UPDATE
               SET password_hash = EXCLUDED.password_hash,
                   pin_hash = EXCLUDED.pin_hash,
                   failed_login_count = 0, locked_until = NULL`,
            [sameNameLive.id, tenantId, localCred.rows[0].password_hash, localCred.rows[0].pin_hash],
          ).catch(() => {});
        }
      }
      if (user.is_active === true) {
        await client.query(
          `UPDATE users
              SET is_active = false, till_counter_no = NULL, email = $2
            WHERE id = $1 AND tenant_id = $3`,
          [user.id, login.email.replace("@", "+offline-demo@"), tenantId],
        ).catch(() => {});
      }
      healed.push(`${login.email}:duplicate-name-live-kept-hisaab-separate`);
      continue;
    }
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
