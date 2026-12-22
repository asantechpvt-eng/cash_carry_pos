// Safe download rules (owner Dec 22, 2026: a counter screen got
// stuck on a raw JSON permission error with no way back).
//
// A download must NEVER navigate the browser to an /api URL: when
// the server refuses (no Export / download tick, session expired,
// any error) the API answers JSON, and a plain link leaves the
// user staring at that JSON with no Back button. Every download
// therefore goes through fetch + blob (components/SafeDownload),
// and every refusal is turned into the plain English sentences
// below, shown in a popup over the current screen with Back and
// Go to Till. Pure helpers only — unit-tested in
// retail-download.test.ts.
import { EXPORT_KIND_PERMISSION } from "./retail-export-permissions.ts";
import type { RetailExportKind } from "./retail-csv.ts";

/** Plain English for a refused download. The server's own error
 *  text is only used when it already reads like a sentence a
 *  shop user can act on — never a code like PERMISSION_DENIED,
 *  never raw JSON. */
export function friendlyDownloadError(input: {
  status?: number | null;
  code?: string | null;
  error?: string | null;
}): string {
  const { status, code } = input;
  if (code === "PERMISSION_DENIED" || status === 403) {
    return "You do not have permission to download this. Ask the owner to tick Export / download for your account in Users, then try again.";
  }
  if (status === 401 || code === "ALREADY_LOGGED_IN") {
    return "Your sign-in has expired. Please sign in again, then try the download once more.";
  }
  if (status === 404) {
    return "This download is not available. Go back and open it from its screen again.";
  }
  if (status !== null && status !== undefined && status >= 500) {
    return "The download could not be made just now. Please try again in a moment. Your shop data is safe.";
  }
  const serverText = (input.error ?? "").trim();
  // A short plain sentence from the server is fine to show; codes,
  // JSON fragments and stack-like text are not.
  if (
    serverText.length >= 8 &&
    serverText.length <= 200 &&
    /[a-z]/.test(serverText) &&
    !/^[A-Z0-9_]+$/.test(serverText) &&
    !/[{}<>]/.test(serverText)
  ) {
    return serverText;
  }
  return "The download could not be made. Please try again. Your shop data is safe.";
}

/** Shown when the fetch itself never reaches the server. */
export const DOWNLOAD_OFFLINE_MESSAGE =
  "You are offline, so this download cannot be made. Please reconnect and try again. The till keeps working offline.";

/** Filename from a Content-Disposition header, or null. Handles
 *  filename="x.csv", filename=x.csv and filename*=UTF-8''x.csv. */
export function filenameFromContentDisposition(
  header: string | null | undefined,
): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header);
  if (star) {
    try {
      const name = decodeURIComponent(star[1].trim().replace(/^"|"$/g, ""));
      if (name) return name;
    } catch {
      // fall through to the plain filename
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  const name = plain?.[1]?.trim();
  return name ? name : null;
}

/** Fallback filename when the server sends no Content-Disposition:
 *  the export kind (or last path part) plus the format extension. */
export function fallbackDownloadFilename(url: string): string {
  try {
    const parsed = new URL(url, "http://local");
    const parts = parsed.pathname.split("/").filter(Boolean);
    const base = parts[parts.length - 1] || "download";
    const format = (parsed.searchParams.get("format") || "csv").toLowerCase();
    const ext = format === "xlsx" ? "xlsx" : format === "pdf" ? "pdf" : "csv";
    return base.includes(".") ? base : `${base}.${ext}`;
  } catch {
    return "download.csv";
  }
}

/**
 * Ticks a download URL needs, so the button can hide itself when
 * the signed-in user does not hold them (the server still enforces
 * the same ticks — this is display only, never the gate).
 * /api/retail/exports/<kind> needs Export / download plus the
 * kind's own screen tick; the hub Exports card (via=exports) also
 * needs its report tick, and builder downloads (source=builder)
 * the Custom Reports tick — mirroring the export route exactly.
 * Other URLs return [] and the caller passes its own ticks.
 */
export function requiredPermissionsForDownloadUrl(url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url, "http://local");
  } catch {
    return [];
  }
  const match = /^\/api\/retail\/exports\/([^/]+)$/.exec(parsed.pathname);
  if (!match) return [];
  const kind = decodeURIComponent(match[1]) as RetailExportKind;
  const ticks = ["export_data"];
  const kindTick = EXPORT_KIND_PERMISSION[kind];
  if (kindTick && !ticks.includes(kindTick)) ticks.push(kindTick);
  if (parsed.searchParams.get("via") === "exports") ticks.push("report:exports");
  if (parsed.searchParams.get("source") === "builder") {
    ticks.push("report:custom-reports");
  }
  return ticks;
}

/**
 * May this user see the download button? Unknown permissions
 * (still loading, or the permissions read failed offline) keep
 * the button — the fetch-blob download still refuses safely with
 * a plain English popup. Known permissions missing any required
 * tick hide it, so a counter user is never offered a download
 * that can only fail.
 */
export function canSeeDownload(
  permissions: readonly string[] | null | undefined,
  required: readonly string[],
): boolean {
  if (!permissions) return true;
  return required.every((tick) => permissions.includes(tick));
}
