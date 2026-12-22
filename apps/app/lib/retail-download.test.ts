// Safe download guards (owner Dec 22, 2026: a counter screen got
// stuck on a raw JSON permission error with no back option).
// Exact mapping tests for the plain English sentences, plus a
// source sweep: no Retail screen may navigate the browser to an
// /api URL again — every download is fetch + blob.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canSeeDownload,
  fallbackDownloadFilename,
  filenameFromContentDisposition,
  friendlyDownloadError,
  requiredPermissionsForDownloadUrl,
} from "./retail-download.ts";

test("permission refusal reads as plain English, never a code", () => {
  const msg = friendlyDownloadError({
    status: 403,
    code: "PERMISSION_DENIED",
    error: "You do not have permission: Export / download.",
  });
  assert.match(msg, /do not have permission to download/);
  assert.match(msg, /tick Export \/ download/);
  assert.doesNotMatch(msg, /PERMISSION_DENIED|403|\{/);
  // Status alone (no code in the body) maps the same way.
  assert.equal(friendlyDownloadError({ status: 403 }), msg);
});

test("expired sign-in, missing file and server error map plainly", () => {
  assert.match(
    friendlyDownloadError({ status: 401 }),
    /sign-in has expired.*sign in again/i,
  );
  assert.match(friendlyDownloadError({ status: 404 }), /not available/);
  assert.match(
    friendlyDownloadError({ status: 500, error: "boom {stack}" }),
    /could not be made just now.*data is safe/,
  );
  // A short plain server sentence is shown as-is; a code is not.
  assert.equal(
    friendlyDownloadError({ status: 400, error: "Pick a date range first." }),
    "Pick a date range first.",
  );
  assert.doesNotMatch(
    friendlyDownloadError({ status: 400, error: "BAD_RANGE" }),
    /BAD_RANGE/,
  );
});

test("filename comes from Content-Disposition, else the URL", () => {
  assert.equal(
    filenameFromContentDisposition('attachment; filename="sales.csv"'),
    "sales.csv",
  );
  assert.equal(
    filenameFromContentDisposition("attachment; filename=stock.xlsx"),
    "stock.xlsx",
  );
  assert.equal(
    filenameFromContentDisposition(
      "attachment; filename*=UTF-8''customer%20ledger.pdf",
    ),
    "customer ledger.pdf",
  );
  assert.equal(filenameFromContentDisposition(null), null);
  assert.equal(
    fallbackDownloadFilename("/api/retail/exports/credit?format=pdf"),
    "credit.pdf",
  );
  assert.equal(
    fallbackDownloadFilename("/api/retail/exports/tax?month=2026-12"),
    "tax.csv",
  );
});

test("download buttons know the ticks their URL needs", () => {
  assert.deepEqual(
    requiredPermissionsForDownloadUrl("/api/retail/exports/credit"),
    ["export_data", "report:customer-ledgers"],
  );
  assert.deepEqual(
    requiredPermissionsForDownloadUrl(
      "/api/retail/exports/sales?format=csv&via=exports",
    ),
    ["export_data", "report:sales-by-day", "report:exports"],
  );
  assert.deepEqual(
    requiredPermissionsForDownloadUrl(
      "/api/retail/exports/customers?source=builder&format=xlsx",
    ),
    ["export_data", "customers_manage", "report:custom-reports"],
  );
  // Non-export routes: the caller passes its own ticks.
  assert.deepEqual(
    requiredPermissionsForDownloadUrl(
      "/api/retail/reports/h-office?format=csv",
    ),
    [],
  );
});

test("buttons hide only when the missing tick is known", () => {
  const required = ["export_data", "report:customer-ledgers"];
  assert.equal(canSeeDownload(null, required), true); // still loading
  assert.equal(canSeeDownload(undefined, required), true);
  assert.equal(canSeeDownload([], required), false);
  assert.equal(canSeeDownload(["export_data"], required), false);
  assert.equal(
    canSeeDownload(["export_data", "report:customer-ledgers"], required),
    true,
  );
  assert.equal(canSeeDownload([], []), true);
});

function retailSources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...retailSources(path));
    else if (/\.(tsx|ts)$/.test(name)) out.push(path);
  }
  return out;
}

test("no Retail screen navigates the browser to an /api URL", () => {
  const retailDir = fileURLToPath(new URL("../app/retail", import.meta.url));
  const banned: [RegExp, string][] = [
    [/href\s*=\s*["'{`][^"'}]*\/api\//, "anchor href to /api"],
    [/href\s*=\s*\{[^}]*\/api\//, "anchor href expression to /api"],
    [/\b(downloadHref|exportHref|exportHrefs|salesHref|kindHref)\b/, "api href helper"],
    [/window\.open\([^)]*(\/api\/|href\()/, "window.open to /api"],
    [/\.href\s*=\s*[`"'][^`"']*\/api\//, "programmatic anchor to /api"],
    [/location\.(href|assign|replace)\s*=?\s*\(?\s*[`"']\/api\//, "location to /api"],
  ];
  for (const file of retailSources(retailDir)) {
    const src = readFileSync(file, "utf8");
    for (const [pattern, label] of banned) {
      assert.doesNotMatch(src, pattern, `${label} in ${file}`);
    }
  }
});

test("downloads fetch a blob and refusals offer Back / Go to Till", () => {
  const safe = readFileSync(
    new URL("../app/retail/components/SafeDownload.tsx", import.meta.url),
    "utf8",
  );
  assert.match(safe, /downloadFileSafely/);
  assert.match(safe, /URL\.createObjectURL\(blob\)/);
  assert.match(safe, /friendlyDownloadError/);
  assert.match(safe, /"Back"/);
  assert.match(safe, /Go to Till/);
  assert.match(safe, /\/retail\/counter/);
  assert.match(safe, /canSeeDownload\(permissions, required\)/);
  // The ledger helper rides the same safe path.
  const ledger = readFileSync(
    new URL("../app/retail/ledgers/shared.tsx", import.meta.url),
    "utf8",
  );
  assert.match(ledger, /downloadFileSafely\(`\/api\/retail\/exports\//);
  assert.match(ledger, /showDownloadErrorPopup/);
});

test("error and missing pages recover, never a stuck red screen", () => {
  for (const rel of ["../app/error.tsx", "../app/global-error.tsx", "../app/not-found.tsx"]) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.match(src, /ErrorRecovery/, rel);
    assert.doesNotMatch(src, /#2b0a0a/, rel);
  }
  const recovery = readFileSync(
    new URL("../app/ErrorRecovery.tsx", import.meta.url),
    "utf8",
  );
  assert.match(recovery, />\s*Back\s*</);
  assert.match(recovery, /Go to Till/);
  assert.match(recovery, /href="\/retail\/counter"/);
  assert.match(recovery, /Try again/);
  // Auto-retry is capped, so a failing screen cannot loop forever.
  const errorPage = readFileSync(
    new URL("../app/error.tsx", import.meta.url),
    "utf8",
  );
  assert.match(errorPage, /count >= 2/);
});
