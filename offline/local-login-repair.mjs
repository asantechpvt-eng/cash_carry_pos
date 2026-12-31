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
//   * a healthy active account's PASSWORD is never touched: a
//     password the owner changed in the app stays changed. The
//     OWNER's PIN is the one exception (Dec 31, 2026): login.txt
//     is this PC's own file, so the owner's PIN reconciles from
//     it on every start — a PIN the owner writes there himself
//     always takes effect.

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
/** Parse ONE login.txt line. The canonical format is tried
 *  first; a tolerant fallback follows (owner Dec 31, 2026: the
 *  owner hand-wrote his own PIN into login.txt in a slightly
 *  different format — no "PIN" word, different spacing — and
 *  the strict regex silently ignored the whole line, so heal
 *  never applied it). The fallback accepts "/" or "|"
 *  separators, an optional PIN keyword, flexible spacing, and
 *  a password containing spaces; the PIN is the trailing 4–6
 *  digit group of the last segment. */
export function parseLoginFileLine(line) {
  const m = String(line ?? "").match(
    /^\s*([^:\n]+):\s*(\S+)\s*\/\s*(\S+)\s*\/\s*PIN\s*(\d{1,6})\s*$/i,
  );
  if (m) {
    return {
      label: m[1].trim(),
      identifier: m[2].toLowerCase(),
      password: m[3],
      pin: m[4],
    };
  }
  const head = String(line ?? "").match(/^\s*([^:\n]{1,60}):\s*(.+)$/);
  if (!head) return null;
  const parts = head[2]
    .split(/\s*[/|]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length < 3) return null;
  const pinMatch = parts[parts.length - 1].match(
    /^(?:pin\s*:?\s*)?(\d{1,6})$/i,
  );
  if (!pinMatch) return null;
  const identifier = parts[0];
  if (!/^\S+$/.test(identifier)) return null;
  const password = parts.slice(1, -1).join(" / ");
  if (!password) return null;
  return {
    label: head[1].trim(),
    identifier: identifier.toLowerCase(),
    password,
    pin: pinMatch[1],
  };
}

export function parseLoginFileEntries(text) {
  const entries = [];
  for (const line of String(text ?? "").split("\n")) {
    const entry = parseLoginFileLine(line);
    if (entry) entries.push(entry);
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

/** Simplified local PINs (owner's direct order, Dec 31, 2026,
 *  given with his han for this PIN change): Owner "0",
 *  Counter 1 "1", Counter 2 "2" — one digit opens the pad.
 *  Applied ONCE per install by the seed/upgrade path (it passes
 *  applySimplifiedPins only while its marker file is absent and
 *  rewrites login.txt + writes the marker afterwards), so a PIN
 *  the owner later resets from the pad is never reverted by a
 *  later start. The file-owner authority account gets "0" too —
 *  that is the login the owner actually uses on this PC. */
export const SIMPLIFIED_LOCAL_PINS = new Map([
  ["owner@offline.local", "0"],
  ["counter@offline.local", "1"],
  ["counter2@offline.local", "2"],
]);

/** The account a local login ACTUALLY lands on: the seed row
 *  while it is active; when import retired it in favour of a
 *  live same-name account, that active replacement instead
 *  (owner Dec 31, 2026 diagnosis: PINs set on retired seed rows
 *  never reach the pad, which asks the ACTIVE account). */
async function resolveLocalLoginTarget(client, tenantId, login) {
  const seed = await client
    .query(
      `SELECT id, email, is_active, full_name, role_id FROM users
        WHERE tenant_id = $1 AND lower(email) = $2 LIMIT 1`,
      [tenantId, login.email],
    )
    .catch(() => ({ rows: [] }));
  const row = seed.rows[0];
  if (!row) return null;
  if (row.is_active) return row;
  const roleId = await ensureRole(client, tenantId, login.role);
  const actives = await client
    .query(
      `SELECT id, email, is_active, full_name, role_id FROM users
        WHERE tenant_id = $1 AND is_active = true`,
      [tenantId],
    )
    .catch(() => ({ rows: [] }));
  const matches = actives.rows.filter(
    (u) =>
      u.role_id === roleId &&
      normalizeUserName(u.full_name) === normalizeUserName(row.full_name),
  );
  return matches.length === 1 ? matches[0] : null;
}

async function applySimplifiedLocalPins(client, tenantId, loginFileText, healed) {
  const targets = new Map(); // userId -> { email, pin }
  for (const login of LOCAL_LOGINS) {
    const pin = SIMPLIFIED_LOCAL_PINS.get(login.email);
    const target = await resolveLocalLoginTarget(client, tenantId, login);
    if (target) targets.set(target.id, { email: target.email, pin });
  }
  const entry = parseLoginFileOwner(loginFileText);
  if (entry && !SIMPLIFIED_LOCAL_PINS.has(entry.identifier)) {
    const localPart = entry.identifier.split("@")[0];
    const found = await client
      .query(
        `SELECT id, email FROM users
          WHERE tenant_id = $1
            AND (lower(email) = $2 OR lower(split_part(email, '@', 1)) = $3)
          ORDER BY is_active DESC LIMIT 1`,
        [tenantId, entry.identifier, localPart],
      )
      .catch(() => ({ rows: [] }));
    if (found.rows[0]) {
      targets.set(found.rows[0].id, { email: found.rows[0].email, pin: "0" });
    }
  }
  for (const [userId, target] of targets) {
    const cred = await client
      .query(
        "SELECT password_hash, pin_hash FROM user_credentials WHERE user_id = $1",
        [userId],
      )
      .catch(() => ({ rows: [] }));
    if (!cred.rows[0]) continue;
    const matches = cred.rows[0].pin_hash
      ? await bcrypt.compare(target.pin, cred.rows[0].pin_hash).catch(() => false)
      : false;
    if (matches) continue;
    await client
      .query(
        `UPDATE user_credentials
            SET pin_hash = $2, failed_login_count = 0, locked_until = NULL
          WHERE user_id = $1`,
        [userId, await bcrypt.hash(target.pin, 10)],
      )
      .catch(() => {});
    healed.push(`simplified-pin:${target.email}`);
  }
}

/** Rewrite login.txt with the simplified PINs (same mapping as
 *  applySimplifiedLocalPins) so the file — this PC's PIN
 *  authority — agrees with the database after the one-time
 *  apply. Every parseable line keeps its label, identifier and
 *  password; only the PIN segment changes. */
export function rewriteLoginFilePins(text) {
  return String(text ?? "")
    .split("\n")
    .map((line) => {
      const entry = parseLoginFileLine(line);
      if (!entry) return line;
      let pin = SIMPLIFIED_LOCAL_PINS.get(entry.identifier) ?? null;
      if (!pin && /owner/i.test(entry.label)) pin = "0";
      if (!pin || pin === entry.pin) return line;
      return `${entry.label}: ${entry.identifier} / ${entry.password} / PIN ${pin}`;
    })
    .join("\n");
}

export async function healLocalLogins(client, tenantId, loginFileText = null, opts = {}) {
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
    } else if (cred.rowCount && fileCred && (wasBroken || login.role === "owner")) {
      // Password and PIN restored INDEPENDENTLY (owner Dec 28,
      // 2026): the old code restored both only when the password
      // differed, so a healed password left a stale PIN behind
      // and the owner stuck at the PIN step. A field that already
      // matches login.txt keeps its existing hash untouched.
      //
      // Dec 31, 2026: this branch used to run only for a BROKEN
      // account — a healthy active OWNER whose PIN had drifted
      // from login.txt was never healed, even when the owner
      // hand-wrote his PIN into the file himself. login.txt is
      // this computer's own file and the PIN is this device's
      // unlock, so for the OWNER the PIN now reconciles from
      // the file on every start, healthy or not. The PASSWORD
      // keeps its healthy-account protection (a password the
      // owner changed in the app stays changed); counters keep
      // the broken-only rule for both fields.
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
      const restorePassword = wasBroken && !passwordMatches;
      const restorePin = !pinMatches;
      if (restorePassword || restorePin) {
        await client.query(
          `UPDATE user_credentials
              SET password_hash = $2, pin_hash = $3,
                  failed_login_count = 0, locked_until = NULL
            WHERE user_id = $1`,
          [
            user.id,
            restorePassword
              ? await bcrypt.hash(fileCred.password, 10)
              : cred.rows[0].password_hash,
            restorePin
              ? await bcrypt.hash(fileCred.pin, 10)
              : cred.rows[0].pin_hash,
          ],
        ).catch(() => {});
        healed.push(
          restorePin && !restorePassword
            ? `${login.email}:pin-restored-from-login-file`
            : `${login.email}:password-restored-from-login-file`,
        );
      }
    }
    if (wasBroken) healed.push(`${login.email}:reactivated`);
  }
  await healAuthorityOwner(client, tenantId, loginFileText, healed);
  // One-time simplified PINs run LAST, after every file-based
  // reconcile, so the owner's ordered digits win on the update
  // start; the caller's marker then keeps later starts (and any
  // PIN the owner resets himself) untouched.
  if (opts.applySimplifiedPins) {
    await applySimplifiedLocalPins(client, tenantId, loginFileText, healed);
  }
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
  const isSeedIdentifier = LOCAL_LOGINS.some((l) => l.email === entry.identifier);
  const localPart = entry.identifier.split("@")[0];
  const found = await client.query(
    `SELECT id, email, is_active, full_name, role_id FROM users
      WHERE tenant_id = $1
        AND (lower(email) = $2 OR lower(split_part(email, '@', 1)) = $3)
      ORDER BY is_active DESC LIMIT 1`,
    [tenantId, entry.identifier, localPart],
  ).catch(() => ({ rows: [] }));
  if (!found.rowCount) return;
  let user = found.rows[0];
  if (isSeedIdentifier) {
    // File ki owner line seed account ki hai. Woh account active
    // ho to seed loop hi usay heal karta hai — yahan kaam nahi.
    if (user.is_active) return;
    // Seed owner retire ho chuka ho to is PC par owner login
    // asal mein LIVE same-name account (waqas) par land karta
    // hai — pad USI account ka PIN mangta hai. Purana code yahan
    // seed identifier dekh kar skip kar deta tha, is liye file
    // ka PIN active owner tak kabhi pohanchta hi nahi tha aur
    // owner PIN pad par atak gaya (owner Dec 31, 2026,
    // diagnosed). Ab file ke password/PIN usi ACTIVE owner par
    // reconcile hote hain jis par login asal mein khulta hai.
    const ownerRoleId = await ensureRole(client, tenantId, "owner");
    const actives = await client.query(
      `SELECT id, email, is_active, full_name, role_id FROM users
        WHERE tenant_id = $1 AND is_active = true`,
      [tenantId],
    ).catch(() => ({ rows: [] }));
    const replacements = actives.rows.filter(
      (u) =>
        u.role_id === ownerRoleId &&
        normalizeUserName(u.full_name) === normalizeUserName(user.full_name),
    );
    if (replacements.length !== 1) return;
    user = replacements[0];
    healed.push(`owner-authority:active-owner:${user.email}`);
  }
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
