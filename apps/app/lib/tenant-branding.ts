// Per-tenant branding (owner order, 6 Dec 2026: "alkareem cash
// and carry ki branding pta h na .... pury software m branding b
// kro") — a tenant-scoped registry keyed by tenant SLUG for the
// identity pieces the platform has no DB mechanism for: the logo
// artwork, the display name/tagline lockup, the browser title and
// the favicon.
//
// What already exists and is NOT duplicated here:
//   * the accent COLOUR — tenant_settings.brand_color (045) via
//     lib/brand-theme.ts, now also read for retail-family tenants;
//     the `color` below is only the pre-auth login page's copy of
//     the same hex (the login page cannot fetch settings), and the
//     two MUST agree — the DB value is the source of truth once
//     signed in.
//   * the shop name on the slip — retail_receipt_shop_name.
//   * the slip logo — receipt_logo_url (027); the thermal slip
//     builder does not render images, so the printed slip keeps
//     the shop-name text exactly as before (owner call recorded
//     in the ship report).
//
// A tenant with no registry entry renders EXACTLY as before —
// every consumer treats null as "no branding". Pure functions
// only — client-safe, unit-tested (lib/tenant-branding.test.ts).

export interface TenantBranding {
  /** Tenant slug this entry belongs to. */
  slug: string;
  /** Shop display name (lockup title, browser title). */
  displayName: string;
  /** Lockup subtitle line. */
  tagline: string;
  /** Logo artwork (public asset path, square). */
  logoSrc: string;
  /** Favicon artwork (public asset path). */
  iconSrc: string;
  /** Accent hex — MUST match tenant_settings.brand_color. */
  color: string;
}

const TENANT_BRANDING: Record<string, TenantBranding> = {
  // Alkareem Cash and Carry, Hasilpur — AK monogram on gold,
  // green primary (owner's 6 Dec 2026 app decision).
  cashcarry: {
    slug: "cashcarry",
    displayName: "Alkareem Cash and Carry",
    tagline: "Quality Products • Best Prices",
    logoSrc: "/branding/alkareem-logo.png",
    iconSrc: "/branding/alkareem-icon-192.png",
    color: "#1fa84a",
  },
};

/** Branding for a tenant slug (raw /api/me value), or null. */
export function getTenantBranding(slug: unknown): TenantBranding | null {
  if (typeof slug !== "string") return null;
  return TENANT_BRANDING[slug.trim().toLowerCase()] ?? null;
}

/**
 * The tenant slug a hostname belongs to: tenant subdomains are
 * `<slug>.asanaipos.com`, so the first label is the slug when it
 * names a branded tenant. Anything else (apex, staging, IPs,
 * localhost) resolves to null — the login page then falls back
 * to the device's boot-identity slug.
 */
export function brandingSlugFromHostname(hostname: unknown): string | null {
  if (typeof hostname !== "string") return null;
  const first = hostname.trim().toLowerCase().split(".")[0] ?? "";
  return first in TENANT_BRANDING ? first : null;
}

/** Branding resolved from a hostname, or null. */
export function getTenantBrandingByHostname(
  hostname: unknown,
): TenantBranding | null {
  const slug = brandingSlugFromHostname(hostname);
  return slug ? (TENANT_BRANDING[slug] ?? null) : null;
}
