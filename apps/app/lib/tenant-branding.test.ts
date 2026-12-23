// Unit tests for the per-tenant branding registry
// (lib/tenant-branding.ts). Run: node --test lib/tenant-branding.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  akBrandColor,
  akColorScheme,
  brandingSlugFromHostname,
  getTenantBranding,
  getTenantBrandingByHostname,
} from "./tenant-branding.ts";

test("cashcarry resolves to the Alkareem branding", () => {
  const b = getTenantBranding("cashcarry");
  assert.ok(b);
  assert.equal(b.displayName, "Alkareem Cash and Carry");
  assert.equal(b.tagline, "Quality Products • Best Prices");
  assert.equal(b.logoSrc, "/branding/alkareem-logo.png");
  assert.equal(b.iconSrc, "/branding/alkareem-icon-192.png");
  assert.equal(b.color, "#9c4a44"); // soft AK brick (owner Dec 21)
  assert.equal(b.gold, "#b08d57"); // soft gold
});

test("akcc (pos.akcc.pk) resolves to the SAME Alkareem branding", () => {
  // Owner Dec 24 2026: the shop's own domain must show the AK
  // login, never the generic ASAN POS fallback.
  const b = getTenantBranding("akcc");
  assert.ok(b);
  assert.equal(b.slug, "akcc");
  assert.equal(b.displayName, "Alkareem Cash and Carry");
  assert.equal(b.logoSrc, "/branding/alkareem-logo.png");
  assert.equal(b.iconSrc, "/branding/alkareem-icon-192.png");
  assert.equal(b.color, "#9c4a44");
  assert.equal(b.gold, "#b08d57");
  assert.equal(brandingSlugFromHostname("pos.akcc.pk"), "akcc");
  assert.equal(
    getTenantBrandingByHostname("pos.akcc.pk")?.displayName,
    "Alkareem Cash and Carry",
  );
  assert.equal(
    getTenantBrandingByHostname("POS.AKCC.PK:443")?.slug,
    "akcc",
  );
});

test("slug matching trims and lowercases", () => {
  assert.equal(getTenantBranding("  CashCarry ")?.slug, "cashcarry");
});

test("unknown / junk slugs resolve to null (no branding)", () => {
  for (const v of ["bakery-demo", "kkr", "", null, undefined, 42, {}]) {
    assert.equal(getTenantBranding(v), null);
  }
});

test("hostname first label resolves the tenant slug", () => {
  assert.equal(brandingSlugFromHostname("cashcarry.asanaipos.com"), "cashcarry");
  assert.equal(
    getTenantBrandingByHostname("cashcarry.asanaipos.com")?.displayName,
    "Alkareem Cash and Carry",
  );
});

test("offline local/LAN hostnames resolve to Alkareem branding", () => {
  // Installed offline POS: main PC = localhost, counters = the
  // main computer's private LAN address. Login must match live.
  for (const h of [
    "localhost",
    "localhost:3100",
    "127.0.0.1",
    "192.168.1.20",
    "10.0.0.5",
    "172.16.0.9",
    "main-pc.local",
  ]) {
    assert.equal(brandingSlugFromHostname(h), "cashcarry", h);
    assert.equal(
      getTenantBrandingByHostname(h)?.displayName,
      "Alkareem Cash and Carry",
      h,
    );
  }
});

test("non-tenant public hostnames resolve to null", () => {
  for (const h of [
    "asanaipos.com",
    "bakery-demo.asanaipos.com",
    "8.8.8.8",
    "",
    null,
    undefined,
  ]) {
    assert.equal(brandingSlugFromHostname(h), null);
    assert.equal(getTenantBrandingByHostname(h), null);
  }
});

test("AK remap: old green + saturated red paint soft, other colours respected", () => {
  assert.equal(akBrandColor("cashcarry", "#1fa84a"), "#9c4a44");
  assert.equal(akBrandColor("cashcarry", "#1FA84A"), "#9c4a44");
  // Owner Dec 21: the saturated 16-Dec red softens wherever saved.
  assert.equal(akBrandColor("cashcarry", "#c1272d"), "#9c4a44");
  assert.equal(akBrandColor("cashcarry", "#1d4ed8"), "#1d4ed8");
  assert.equal(akBrandColor("cashcarry", null), null);
  assert.equal(akBrandColor("bakery-demo", "#1fa84a"), "#1fa84a");
  assert.deepEqual(
    akColorScheme("cashcarry", {
      light: { primary: "#1fa84a", success: "#10b981", background: "#edf7f0" },
      dark: { accent: "#3ecf6f" },
    }),
    {
      light: { primary: "#9c4a44", success: "#2e7d5b", background: "#f4f1ec" },
      dark: { accent: "#c9a86a" },
    },
  );
  const other = { light: { primary: "#1fa84a" } };
  assert.equal(akColorScheme("bakery-demo", other), other);
  assert.equal(akColorScheme("cashcarry", null), null);
});
