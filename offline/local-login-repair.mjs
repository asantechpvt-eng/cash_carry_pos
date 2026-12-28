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

/** Parse login.txt lines: "Waqas (Owner): email / password / PIN 1234".
 *  The identifier may be an email OR a plain username (no @) — the
 *  recovery flow writes the owner's own chosen username here, and
 *  this file is the authority for THIS computer's owner login
 *  (owner Dec 28, 2026: heal must honour the login.txt owner entry,
 *  not only the three fixed seed emails). */
export function parseLoginFileEntries(text) {
  const entries = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = line.match(
      /^\s*([^:\n]+):\s*(\S+)\s*\/\s*(\S+)\s*\/\s*PIN\s*(\d{4,6})\s*$/i,
    );
    if (m) {
      entries.push({
        label: m[1].trim(),
        identifier: m[2].toLowerCase(),
        password: m[3],
        pin: m[4],
      });
    }
  }
  return entries;
}

export function parseLoginFile(text) {
  const out = new Map();
  for (const e of parseLoginFileEntries(text)) {
    out.set(e.identifier, { password: e.password, pin: e.pin });
  }
  return out;
}

/** The login.txt OWNER entry (label says "Owner") — the authority
 *  heal protects even when its identifier is not a seed email. */
export function parseLoginFileOwner(text) {
  return (
    parseLoginFileEntries(text).find((e) => /owner/i.test(e.label)) ?? null
  );
}

/** Decide, FIELD BY FIELD, what a credential copy onto the live
 *  same-name account must carry (owner Dec 28, 2026: the old code
 *  made ONE decision from the password alone — when the file
 *  password already matched, the PIN was never copied and the
 *  owner got stuck at the PIN step). Password and PIN are checked
 *  independently: each field is copied only when the target does
 *  not already match login.txt. Without login.txt (import-time
 *  heal) or on a first merge, both fields copy as before. Returns
 *  the final { password_hash, pin_hash } for the target row, or
 *  null when nothing needs copying. */
export async function resolveCopiedCredential({
  sourceCred,
  targetCred,
  fileCred,
  force = false,
}) {
  if (!sourceCred) return null;
  if (force || !fileCred) {
    if (
      targetCred
      && targetCred.password_hash === sourceCred.password_hash
      && targetCred.pin_hash === sourceCred.pin_hash
    ) return null;
    return {
      password_hash: sourceCred.password_hash,
      pin_hash: sourceCred.pin_hash,
    };
  }
  const passwordMatches = targetCred?.password_hash
    ? await bcrypt
      .compare(fileCred.password, targetCred.password_hash)
      .catch(() => false)
    : false;
  const pinMatches = targetCred?.pin_hash
    ? await bcrypt
      .compare(fileCred.pin, targetCred.pin_hash)
      .catch(() => false)
    : false;
  if (passwordMatches && pinMatches) return null;
  return {
    password_hash: passwordMatches
      ? targetCred.password_hash
      : sourceCred.password_hash,
    pin_hash: pinMatches ? targetCred.pin_hash : sourceCred.pin_hash,
  };
}

async function copyCredentialTo(client, tenantId, targetUserId, cred) {
  await client.query(
    `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           pin_hash = EXCLUDED.pin_hash,
           failed_login_count = 0, locked_until = NULL`,
    [targetUserId, tenantId, cred.password_hash, cred.pin_hash],
  ).catch(() => {});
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
    // import overwrote the live credential — password and PIN
    // decided separately (owner Dec 28: PIN must not ride on the
    // password's match).
    const liveCred = await client.query(
      "SELECT password_hash, pin_hash FROM user_credentials WHERE user_id = $1",
      [live.id],
    ).catch(() => ({ rowCount: 0, rows: [] }));
    const resolved = await resolveCopiedCredential({
      sourceCred: localCred.rows[0],
      targetCred: liveCred.rowCount ? liveCred.rows[0] : null,
      fileCred: fromFile.get(login.email) ?? null,
      force: firstMerge,
    });
    if (resolved) {
      await copyCredentialTo(client, tenantId, live.id, resolved);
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
        const liveCred = await client.query(
          "SELECT password_hash, pin_hash FROM user_credentials WHERE user_id = $1",
          [sameNameLive.id],
        ).catch(() => ({ rowCount: 0, rows: [] }));
        const resolved = await resolveCopiedCredential({
          sourceCred: localCred.rows[0],
          targetCred: liveCred.rowCount ? liveCred.rows[0] : null,
          fileCred: fromFile.get(login.email) ?? null,
          force: user.is_active === true,
        });
        if (resolved) {
          await copyCredentialTo(client, tenantId, sameNameLive.id, resolved);
        }
      }
      if (user.is_active === true) {
        await client.query(
          `UPDATE users
              SET is_active = false, till_counter_no = NULL, email = $2
            WHERE id = $1 AND tenant_id = $3`,
          [user.id, login.email.replace("@", "+offline-demo@"), tenantId],
        ).catch(() => {});
        // The owner's login name on THIS computer just changed to
        // the live account's identifier — never silently (owner
        // Dec 28, 2026): the caller persists this marker so the
        // login screen can say "Your login name is now …".
        if (login.role === "owner") {
          healed.push(`notice:login-name:${sameNameLive.email}`);
        }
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
      "SELECT password_hash, pin_hash FROM user_credentials WHERE user_id = $1",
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
      // Password and PIN restored INDEPENDENTLY (owner Dec 28,
      // 2026): the old code restored both only when the password
      // differed, so a healed password left a stale PIN behind
      // and the owner stuck at the PIN step. A field that already
      // matches login.txt keeps its existing hash untouched.
      const passwordMatches = cred.rows[0].password_hash
        ? await bcrypt
          .compare(fileCred.password, cred.rows[0].password_hash)
          .catch(() => false)
        : false;
      const pinMatches = cred.rows[0].pin_hash
        ? await bcrypt
          .compare(fileCred.pin, cred.rows[0].pin_hash)
          .catch(() => false)
        : false;
      if (!passwordMatches || !pinMatches) {
        await client.query(
          `UPDATE user_credentials
              SET password_hash = $2, pin_hash = $3,
                  failed_login_count = 0, locked_until = NULL
            WHERE user_id = $1`,
          [
            user.id,
            passwordMatches
              ? cred.rows[0].password_hash
              : await bcrypt.hash(fileCred.password, 10),
            pinMatches
              ? cred.rows[0].pin_hash
              : await bcrypt.hash(fileCred.pin, 10),
          ],
        ).catch(() => {});
        healed.push(`${login.email}:password-restored-from-login-file`);
      }
    }
    if (wasBroken) healed.push(`${login.email}:reactivated`);
  }
  await healAuthorityOwner(client, tenantId, loginFileText, healed);
  return healed;
}

/** login.txt OWNER authority (owner Dec 28, 2026): the owner
 *  entry in this computer's login.txt is the login that must
 *  ALWAYS work on this computer — even when its identifier is
 *  not one of the three seed emails (the login-screen recovery
 *  flow writes the owner's own chosen username there). Heal
 *  keeps that account active with the owner role and the file's
 *  password/PIN (each field checked separately), and retires a
 *  same-name imported duplicate on THIS computer instead of
 *  letting the import retire the owner's own login. The
 *  duplicate's hisaab is never touched — only its local login
 *  is deactivated, exactly like the Dec 19 rule in reverse:
 *  on this PC, the file's owner wins. */
async function healAuthorityOwner(client, tenantId, loginFileText, healed) {
  const entry = parseLoginFileOwner(loginFileText);
  if (!entry) return;
  if (LOCAL_LOGINS.some((l) => l.email === entry.identifier)) return;
  const localPart = entry.identifier.split("@")[0];
  const found = await client.query(
    `SELECT id, email, is_active, full_name, role_id FROM users
      WHERE tenant_id = $1
        AND (lower(email) = $2 OR lower(split_part(email, '@', 1)) = $3)
      ORDER BY is_active DESC LIMIT 1`,
    [tenantId, entry.identifier, localPart],
  ).catch(() => ({ rows: [] }));
  if (!found.rowCount) return;
  const user = found.rows[0];
  const roleId = await ensureRole(client, tenantId, "owner");
  if (user.role_id !== roleId || user.is_active !== true) {
    await client.query(
      `UPDATE users SET role_id = $2, is_active = true WHERE id = $1 AND tenant_id = $3`,
      [user.id, roleId, tenantId],
    ).catch(() => {});
  }
  const cred = await client.query(
    "SELECT password_hash, pin_hash FROM user_credentials WHERE user_id = $1",
    [user.id],
  ).catch(() => ({ rowCount: 0, rows: [] }));
  if (!cred.rowCount) {
    await client.query(
      "INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES ($1, $2, $3, $4)",
      [
        user.id,
        tenantId,
        await bcrypt.hash(entry.password, 10),
        await bcrypt.hash(entry.pin, 10),
      ],
    ).catch(() => {});
    healed.push(`owner-authority:credential-restored`);
  } else {
    const passwordMatches = cred.rows[0].password_hash
      ? await bcrypt.compare(entry.password, cred.rows[0].password_hash).catch(() => false)
      : false;
    const pinMatches = cred.rows[0].pin_hash
      ? await bcrypt.compare(entry.pin, cred.rows[0].pin_hash).catch(() => false)
      : false;
    if (!passwordMatches || !pinMatches) {
      await client.query(
        `UPDATE user_credentials
            SET password_hash = $2, pin_hash = $3,
                failed_login_count = 0, locked_until = NULL
          WHERE user_id = $1`,
        [
          user.id,
          passwordMatches ? cred.rows[0].password_hash : await bcrypt.hash(entry.password, 10),
          pinMatches ? cred.rows[0].pin_hash : await bcrypt.hash(entry.pin, 10),
        ],
      ).catch(() => {});
      healed.push(`owner-authority:credential-restored`);
    }
  }
  // Same-name imported duplicate retires on this computer; the
  // authority owner stays. Hisaab alag — sirf login band.
  const others = await client.query(
    `SELECT id, full_name, email FROM users
      WHERE tenant_id = $1 AND id <> $2 AND is_active = true`,
    [tenantId, user.id],
  ).catch(() => ({ rows: [] }));
  for (const other of others.rows) {
    if (normalizeUserName(other.full_name) !== normalizeUserName(user.full_name)) continue;
    const email = String(other.email ?? "");
    const archivedEmail = email.endsWith("@offline.local") && !email.includes("+offline-demo@")
      ? email.replace("@", "+offline-demo@")
      : email || null;
    await client.query(
      `UPDATE users
          SET is_active = false, till_counter_no = NULL, email = $2
        WHERE id = $1 AND tenant_id = $3`,
      [other.id, archivedEmail, tenantId],
    ).catch(() => {});
    healed.push(`owner-authority:duplicate-retired`);
  }
  healed.push(`owner:authority-active`);
}
