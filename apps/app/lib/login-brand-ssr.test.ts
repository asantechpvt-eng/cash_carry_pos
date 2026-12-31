// Pin: the login page must be branded in the SERVER-rendered
// first frame, never the generic ASAN page first (owner photo,
// Dec 24, 2026 — cashcarry live par pehli dafa purana generic
// login aa raha tha).
//
// The old shape resolved hostname branding in a client useEffect
// after mount, so SSR + first paint were always the generic page.
// The fix: app/login/page.tsx is a server component that resolves
// branding from the Host header and seeds LoginClient with it;
// LoginClient's branding state starts from that seed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getTenantBrandingByHostname } from "./tenant-branding";

const here = dirname(fileURLToPath(import.meta.url));
const pageSrc = readFileSync(join(here, "../app/login/page.tsx"), "utf8");
const clientSrc = readFileSync(
  join(here, "../app/login/LoginClient.tsx"),
  "utf8",
);

test("login page is a server component resolving branding from the Host header", () => {
  assert.match(pageSrc, /from "next\/headers"/);
  assert.match(pageSrc, /getTenantBrandingByHostname\(host\)/);
  assert.match(pageSrc, /<LoginClient initialBranding=\{initialBranding\} serverTab=\{serverTab\} tabKind=\{tabKind\} \/>/);
  // The Server-tab marker arrives from the desktop-set cookie,
  // read on the server like the branding (owner Dec 31, 2026).
  // The primary/extra tab marker rides the same road (owner
  // Dec 31, 2026 — a counter's hand-opened tab must not auto
  // sign-in, so another ID can sign in there).
  assert.match(pageSrc, /cookies\(\)/);
  assert.match(pageSrc, /cc_server_tab/);
  assert.match(pageSrc, /cc_primary_tab/);
  assert.doesNotMatch(pageSrc, /"use client"/);
});

test("login client seeds branding state from the server prop, not null", () => {
  assert.match(clientSrc, /useState<TenantBranding \| null>\(\s*initialBranding,?\s*\)/);
  assert.doesNotMatch(
    clientSrc,
    /useState<TenantBranding \| null>\(\s*null,?\s*\)/,
  );
});

test("every branded host resolves branding server-side", () => {
  for (const host of [
    "cashcarry.asanaipos.com",
    "pos.akcc.pk",
  ]) {
    const b = getTenantBrandingByHostname(host);
    assert.ok(b, host);
    assert.equal(b?.displayName, "Alkareem Cash and Carry");
  }
  // Unbranded hosts stay exactly as before (generic page).
  assert.equal(getTenantBrandingByHostname("pos.kkrrestaurant.com"), null);
  assert.equal(getTenantBrandingByHostname(null), null);
});
