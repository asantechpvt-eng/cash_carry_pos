// Offline owner recovery — pure input parsing/validation
// (owner Dec 28, 2026). The login-screen recovery on the offline
// desktop build exists so the owner can never be locked out of
// his own shop: either no active owner exists on this computer
// (create one) or the owner proves himself (this PC's login.txt
// credentials, or a live owner sign-in on the shop's own sync
// server) and sets his own new password/PIN. NEVER an open
// signup: the route gates on the offline build, a loopback
// request, the zero-owner state or a verification, and rate
// limits. Password/PIN are always typed by the owner himself —
// nothing here invents one.

export const RECOVERY_UNAVAILABLE = "Recovery is not available right now.";

export interface RecoveryCreateInput {
  fullName: string;
  username: string;
  password: string;
  pin: string;
}

export interface RecoveryResetInput {
  method: "file" | "live";
  /** method=file: the password currently written in login.txt. */
  filePassword: string;
  /** method=file: the PIN currently written in login.txt. */
  filePin: string;
  /** method=live: the live owner username on the sync server. */
  liveUsername: string;
  /** method=live: the live owner password on the sync server. */
  livePassword: string;
  newPassword: string;
  newPin: string;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Plain username rule (Dec 19): no @, no spaces — the login
 *  screen accepts the plain name exactly as typed here. */
export function isPlainUsername(username: string): boolean {
  return (
    username.length >= 3 &&
    username.length <= 60 &&
    !/[@\s]/.test(username)
  );
}

export function parseRecoveryCreate(
  body: unknown,
): { input: RecoveryCreateInput } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const fullName = str(b.fullName).trim();
  const username = str(b.username).trim().toLowerCase();
  const password = str(b.password);
  const pin = str(b.pin).trim();
  if (fullName.length < 2 || fullName.length > 80) {
    return { error: "Enter your full name." };
  }
  if (!isPlainUsername(username)) {
    return {
      error:
        "Choose a username of at least 3 characters — letters and numbers only, no @ and no spaces.",
    };
  }
  if (password.length < 4) {
    return { error: "Password must be at least 4 characters." };
  }
  if (!/^\d{1,6}$/.test(pin)) {
    return { error: "PIN must be 1–6 digits." };
  }
  return { input: { fullName, username, password, pin } };
}

export function parseRecoveryReset(
  body: unknown,
): { input: RecoveryResetInput } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const method = str(b.method);
  if (method !== "file" && method !== "live") {
    return { error: RECOVERY_UNAVAILABLE };
  }
  const input: RecoveryResetInput = {
    method,
    filePassword: str(b.filePassword),
    filePin: str(b.filePin).trim(),
    liveUsername: str(b.liveUsername).trim(),
    livePassword: str(b.livePassword),
    newPassword: str(b.newPassword),
    newPin: str(b.newPin).trim(),
  };
  if (method === "file" && (!input.filePassword || !/^\d{1,6}$/.test(input.filePin))) {
    return { error: "Enter the password and PIN written in your login file." };
  }
  if (method === "live" && (!input.liveUsername || !input.livePassword)) {
    return { error: "Enter your live owner username and password." };
  }
  if (input.newPassword.length < 4) {
    return { error: "New password must be at least 4 characters." };
  }
  if (!/^\d{1,6}$/.test(input.newPin)) {
    return { error: "New PIN must be 1–6 digits." };
  }
  return { input };
}

/** Parse ONE login.txt line — the app-side twin of
 *  offline/local-login-repair's parser. The canonical format is
 *  tried first; a tolerant fallback follows (owner Dec 31,
 *  2026: a hand-written line in a slightly different format —
 *  no "PIN" word, different spacing — was silently ignored, so
 *  the file's PIN never took effect). The fallback accepts "/"
 *  or "|" separators, an optional PIN keyword, flexible spacing
 *  and a password containing spaces; the PIN is the trailing
 *  4–6 digit group of the last segment. */
export function parseLoginFileLine(line: string): {
  label: string;
  identifier: string;
  password: string;
  pin: string;
} | null {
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

/** The login.txt owner entry — the one whose label says Owner. */
export function parseLoginFileOwnerEntry(text: string): {
  label: string;
  identifier: string;
  password: string;
  pin: string;
} | null {
  for (const line of String(text ?? "").split("\n")) {
    const entry = parseLoginFileLine(line);
    if (entry && /owner/i.test(entry.label)) return entry;
  }
  return null;
}

/** Rewrite the owner line of login.txt with new credentials
 *  (same identifier unless one is given), or append a fresh
 *  owner line when none exists. Every other line is preserved
 *  byte for byte — counters keep their logins. */
export function rewriteLoginFileOwner(
  text: string,
  next: { identifier: string; password: string; pin: string; label?: string },
): string {
  const lines = String(text ?? "").split("\n");
  let done = false;
  const out = lines.map((line) => {
    if (done) return line;
    // Same tolerant parse as the reader: a hand-written owner
    // line is rewritten in place (canonical format), never
    // duplicated by an append below.
    const entry = parseLoginFileLine(line);
    if (entry && /owner/i.test(entry.label)) {
      done = true;
      return `${entry.label}: ${next.identifier} / ${next.password} / PIN ${next.pin}`;
    }
    return line;
  });
  if (!done) {
    const label = next.label ?? "Owner";
    out.push(
      `${label}: ${next.identifier} / ${next.password} / PIN ${next.pin}`,
    );
  }
  return out.join("\n");
}

/** The login identifier a user row answers to: its full email,
 *  or — for a plain-username row — the name itself. */
export function loginNameOf(email: string | null | undefined): string {
  return String(email ?? "").trim();
}
