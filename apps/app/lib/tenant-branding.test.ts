// Unit tests for the per-tenant branding registry
// (lib/tenant-branding.ts). Run: node --test lib/tenant-branding.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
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
  assert.equal(b.color, "#1fa84a");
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

test("non-tenant hostnames resolve to null", () => {
  for (const h of [
    "asanaipos.com",
    "staging.asantech.local",
    "localhost",
    "127.0.0.1",
    "bakery-demo.asanaipos.com",
    "",
    null,
    undefined,
  ]) {
    assert.equal(brandingSlugFromHostname(h), null);
    assert.equal(getTenantBrandingByHostname(h), null);
  }
});
