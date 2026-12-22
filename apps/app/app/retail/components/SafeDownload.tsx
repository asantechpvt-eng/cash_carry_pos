"use client";

// Safe downloads (owner Dec 22, 2026: a counter screen got stuck
// on a raw JSON permission error with no back option).
//
// ONE rule for every Export / Download button in Retail: never
// navigate the browser to an /api URL. The file is fetched, and
// only a real file is saved (blob). A refusal — no Export /
// download tick, expired sign-in, offline, server error — stays
// on the current screen as a plain English popup with Back and
// Go to Till, so nobody is ever stranded on raw JSON again.
// Buttons also hide themselves when the signed-in user is known
// to lack the tick the download needs (display only; the server
// enforces the same ticks on every request).
import { useEffect, useState, type ReactNode } from "react";
import {
  DOWNLOAD_OFFLINE_MESSAGE,
  canSeeDownload,
  fallbackDownloadFilename,
  filenameFromContentDisposition,
  friendlyDownloadError,
  requiredPermissionsForDownloadUrl,
} from "@/lib/retail-download";

// The caller's ticks, read once per page load and shared by every
// download button on the screen. null = not known (still loading
// or the read failed) — buttons stay visible then, because the
// download itself refuses safely with the popup below.
let cachedPermissions: Promise<string[] | null> | null = null;

function loadMyPermissions(): Promise<string[] | null> {
  if (!cachedPermissions) {
    cachedPermissions = fetch("/api/retail/roles/my-permissions", {
      credentials: "same-origin",
    })
      .then(async (res) => {
        if (!res.ok) return null;
        const data = (await res.json().catch(() => null)) as {
          permissions?: unknown;
        } | null;
        return Array.isArray(data?.permissions)
          ? (data.permissions as string[])
          : null;
      })
      .catch(() => null);
  }
  return cachedPermissions;
}

export function useMyPermissions(): string[] | null {
  const [permissions, setPermissions] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    void loadMyPermissions().then((p) => {
      if (live) setPermissions(p);
    });
    return () => {
      live = false;
    };
  }, []);
  return permissions;
}

/**
 * Plain English popup over the current screen — Back closes it
 * (the user never left the screen), Go to Till always offers the
 * way home. Built with plain DOM so non-React callers (the ledger
 * download helper) get the exact same recovery.
 */
export function showDownloadErrorPopup(message: string) {
  if (typeof document === "undefined") return;
  document.getElementById("retail-download-error")?.remove();
  const overlay = document.createElement("div");
  overlay.id = "retail-download-error";
  overlay.setAttribute("role", "alertdialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "Download not allowed");
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.55);padding:16px;font-family:Segoe UI,Arial,sans-serif;";
  const card = document.createElement("div");
  card.style.cssText =
    "max-width:420px;width:100%;background:#ffffff;color:#111111;border-radius:16px;padding:22px;box-shadow:0 18px 50px rgba(0,0,0,0.35);text-align:left;";
  const title = document.createElement("h2");
  title.textContent = "Download not done";
  title.style.cssText = "margin:0 0 8px;font-size:19px;font-weight:800;";
  const body = document.createElement("p");
  body.textContent = message;
  body.style.cssText = "margin:0;font-size:15px;line-height:1.5;";
  const row = document.createElement("div");
  row.style.cssText =
    "display:flex;flex-wrap:wrap;gap:10px;margin-top:18px;";
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  const back = document.createElement("button");
  back.type = "button";
  back.textContent = "Back";
  back.style.cssText =
    "background:#111111;color:#ffffff;border:0;border-radius:10px;padding:10px 20px;font-weight:800;font-size:15px;cursor:pointer;";
  back.addEventListener("click", close);
  const till = document.createElement("a");
  till.href = "/retail/counter";
  till.textContent = "Go to Till";
  till.style.cssText =
    "background:#e8e8e8;color:#111111;border-radius:10px;padding:10px 20px;font-weight:800;font-size:15px;text-decoration:none;display:inline-block;";
  row.append(back, till);
  card.append(title, body, row);
  overlay.append(card);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener("keydown", onKey);
  document.body.append(overlay);
  back.focus();
}

async function fetchDownload(url: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "same-origin" });
  } catch {
    throw new Error(DOWNLOAD_OFFLINE_MESSAGE);
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (!res.ok || contentType.includes("application/json")) {
    const data = (await res.json().catch(() => null)) as {
      error?: string;
      code?: string;
    } | null;
    throw new Error(
      friendlyDownloadError({
        status: res.status,
        code: data?.code ?? null,
        error: data?.error ?? null,
      }),
    );
  }
  return res;
}

/**
 * Fetch a file and save it — the browser never leaves the screen.
 * Throws an Error carrying the plain English sentence on refusal;
 * callers show it with showDownloadErrorPopup.
 */
export async function downloadFileSafely(url: string): Promise<void> {
  const res = await fetchDownload(url);
  const blob = await res.blob();
  const filename =
    filenameFromContentDisposition(res.headers.get("content-disposition")) ??
    fallbackDownloadFilename(url);
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
}

/** Fetch a print sheet's HTML the same safe way (report Print). */
export async function fetchPrintHtmlSafely(url: string): Promise<string> {
  const res = await fetchDownload(url);
  return res.text();
}

/**
 * An Export / Download button that can never strand the user:
 * hidden when the user is known to lack the needed tick, fetched
 * as a blob when clicked, plain English popup on any refusal.
 * requiredPermissions defaults to the ticks the URL itself needs
 * (export kinds); pass it explicitly for other download routes.
 */
export function SafeDownloadButton({
  url,
  className,
  children,
  requiredPermissions,
  disabled,
  title,
}: {
  url: string;
  className?: string;
  children: ReactNode;
  requiredPermissions?: readonly string[];
  disabled?: boolean;
  title?: string;
}) {
  const permissions = useMyPermissions();
  const [busy, setBusy] = useState(false);
  const required = requiredPermissions ?? requiredPermissionsForDownloadUrl(url);
  if (!canSeeDownload(permissions, required)) return null;
  return (
    <button
      type="button"
      title={title}
      disabled={disabled || busy}
      aria-busy={busy}
      className={className}
      onClick={() => {
        if (busy) return;
        setBusy(true);
        downloadFileSafely(url)
          .catch((e: unknown) =>
            showDownloadErrorPopup(
              e instanceof Error ? e.message : friendlyDownloadError({}),
            ),
          )
          .finally(() => setBusy(false));
      }}
    >
      {children}
    </button>
  );
}
