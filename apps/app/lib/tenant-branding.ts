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
  /** Secondary accent hex (AK gold), when the brand carries one. */
  gold?: string;
}

/**
 * AK logo colours, sampled from public/branding/alkareem-logo.png
 * (red ≈ #d71213, gold ≈ #c88632), MUTED for the UI (owner order
 * 21 Dec 2026: saturated colour aankhon mein parta hai — soft
 * premium scheme, AK identity only in small accents, live +
 * offline same, green sirf Cash+ ke liye). The logo artwork itself
 * is untouched; only the UI accent hexes softened.
 */
export const AK_RED = "#9c4a44";
export const AK_GOLD = "#b08d57";
/** The pre-16-Dec Alkareem green, remapped wherever it still sits
 * (DB row before migration 243, on-device caches). */
export const AK_OLD_GREEN = "#1fa84a";

const ALKAREEM_BRANDING = {
  displayName: "Alkareem Cash and Carry",
  tagline: "Quality Products • Best Prices",
  logoSrc: "/branding/alkareem-logo.png",
  iconSrc: "/branding/alkareem-icon-192.png",
  color: AK_RED,
  gold: AK_GOLD,
} as const;

const TENANT_BRANDING: Record<string, TenantBranding> = {
  // Alkareem Cash and Carry, Hasilpur — AK monogram, red primary
  // + gold secondary (owner order 16 Dec 2026, superseding the
  // 6 Dec green: "color scheme poori AK logo red/gold").
  cashcarry: { slug: "cashcarry", ...ALKAREEM_BRANDING },
  // The same shop on its own domain (pos.akcc.pk, owner Dec 24
  // 2026): a fresh tenant with slug "akcc" — SAME Alkareem
  // branding, never the generic ASAN POS fallback.
  akcc: { slug: "akcc", ...ALKAREEM_BRANDING },
  // Demo Cash & Carry (owner Dec 21, 2026) — marketing demo with a
  // demo name and NO client/platform branding: neutral blue,
  // placeholder cart logo, sample-data tagline. The demo tenant's
  // slug is "demo-retail" and its hostname is
  // demo-retail.asanaipos.com, so both the slug lookup and the
  // hostname lookup resolve here. See lib/demo-mode.ts.
  "demo-retail": {
    slug: "demo-retail",
    displayName: "Demo Cash & Carry",
    tagline: "Demo Store • Sample Data",
    logoSrc: "/branding/demo-logo.svg",
    iconSrc: "/branding/demo-logo.svg",
    color: "#2563eb",
  },
  // Demo Bakery (owner Dec 22, 2026) — same pattern, cocoa accent.
  "demo-bakery": {
    slug: "demo-bakery",
    displayName: "Demo Bakery",
    tagline: "Demo Bakery • Sample Data",
    logoSrc: "/branding/demo-logo.svg",
    iconSrc: "/branding/demo-logo.svg",
    color: "#7c4a21",
  },
};

/** Slugs that are the Alkareem Cash and Carry shop (either host). */
export function isAlkareemSlug(slug: unknown): boolean {
  if (typeof slug !== "string") return false;
  const s = slug.trim().toLowerCase();
  return s === "cashcarry" || s === "akcc";
}

/** Exact public hostnames that belong to a branded tenant whose
 * first label is not the slug (pos.akcc.pk — the shop's own
 * domain, owner Dec 24 2026). */
const HOSTNAME_SLUG: Record<string, string> = {
  "pos.akcc.pk": "akcc",
};

/** Branding for a tenant slug (raw /api/me value), or null. */
export function getTenantBranding(slug: unknown): TenantBranding | null {
  if (typeof slug !== "string") return null;
  return TENANT_BRANDING[slug.trim().toLowerCase()] ?? null;
}

/**
 * The tenant slug a hostname belongs to: tenant subdomains are
 * `<slug>.asanaipos.com`, so the first label is the slug when it
 * names a branded tenant.
 *
 * Offline POS (owner Dec 15, 2026): the installed Cash & Carry app
 * is served from the main computer itself — localhost on the main
 * PC, a private LAN address (192.168.x.x etc.) on counters. There
 * is no tenant subdomain there, so without this the offline login
 * fell back to the generic "ASAN POS / Welcome back" screen
 * instead of the live Alkareem Cash and Carry login. This repo
 * ships only the Cash & Carry shop, so a local/private hostname
 * is that shop. Public non-tenant hostnames still resolve to
 * null and fall back to the device's boot-identity slug.
 */
export function brandingSlugFromHostname(hostname: unknown): string | null {
  if (typeof hostname !== "string") return null;
  const host = hostname.trim().toLowerCase().replace(/:\d+$/, "");
  if (host in HOSTNAME_SLUG) return HOSTNAME_SLUG[host];
  const first = host.split(".")[0] ?? "";
  if (first in TENANT_BRANDING) return first;
  // Demo stack (lib/demo-mode.ts): a local/private hostname is the
  // DEMO shop there, never Alkareem.
  const localSlug =
    process.env.NEXT_PUBLIC_DEMO_MODE === "1" ? "demo-bakery" : "cashcarry";
  if (host === "localhost" || host.endsWith(".local")) return localSlug;
  const octets = host.split(".").map((part) => Number(part));
  if (
    octets.length === 4 &&
    octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
  ) {
    const [a, b] = octets;
    if (
      a === 127 ||
      a === 10 ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31)
    ) {
      return localSlug;
    }
  }
  return null;
}

/** Branding resolved from a hostname, or null. */
export function getTenantBrandingByHostname(
  hostname: unknown,
): TenantBranding | null {
  const slug = brandingSlugFromHostname(hostname);
  return slug ? (TENANT_BRANDING[slug] ?? null) : null;
}

// ---- AK red/gold remap (owner order 16 Dec 2026) -------------------
// Migration 243 rewrites the cashcarry tenant_settings row, but a
// device can still paint from the old green first: the shell's
// on-device brand/scheme caches and the till snapshot all predate
// the change. These pure remaps run in AppShell wherever a saved
// colour enters, so live and offline paint AK red/gold from the
// first frame. Only the exact old Alkareem green (and its scheme
// companions) move — any other colour the owner saved himself is
// respected untouched.

const AK_SCHEME_REMAP: Readonly<Record<string, string>> = {
  "#1fa84a": AK_RED, // old green primary / buttonBg -> soft brick
  "#c1272d": AK_RED, // saturated 16-Dec AK red -> soft brick (Dec 21)
  "#0d9a47": "#8a4038", // old light accent -> deep soft brick
  "#a31621": "#8a4038", // saturated light accent -> deep soft brick
  "#3ecf6f": "#c9a86a", // old dark accent -> soft gold
  "#e0a83c": "#c9a86a", // bright gold accent -> soft gold
  "#edf7f0": "#f4f1ec", // old light background -> neutral warm grey
  "#fbf3ec": "#f4f1ec", // cream background -> neutral warm grey
  "#14231a": "#2b2624", // old light text -> neutral ink
  "#2a1414": "#2b2624", // warm-red ink -> neutral ink
  "#0a120d": "#171615", // old dark background -> neutral charcoal
  "#140d0d": "#171615", // red-tinted dark background -> neutral
  "#14211a": "#201e1c", // old dark surface -> neutral surface
  "#211414": "#201e1c", // red-tinted dark surface -> neutral
  "#eaf3ed": "#f2ede8", // old dark text
  "#f7ecec": "#f2ede8", // pink-tinted dark text -> neutral
  "#10b981": "#2e7d5b", // bright success -> soft green (Cash+ stays green)
};

/** Saved brand colour with the old Alkareem green — and the
 * saturated 16-Dec AK red — remapped to the soft brick (cashcarry
 * only; every other tenant/value untouched). */
export function akBrandColor(
  slug: unknown,
  color: string | null,
): string | null {
  if (!getTenantBranding(slug) || !color) return color;
  const v = color.trim().toLowerCase();
  return v === AK_OLD_GREEN || v === "#c1272d" ? AK_RED : color;
}

/** Saved colour scheme with old Alkareem-green fields remapped to
 * AK red/gold (cashcarry only). Shape-preserving: unknown fields
 * and non-string values pass through exactly. */
export function akColorScheme<T>(slug: unknown, scheme: T): T {
  if (!getTenantBranding(slug) || !scheme || typeof scheme !== "object") {
    return scheme;
  }
  const out: Record<string, unknown> = {};
  for (const [mode, fields] of Object.entries(
    scheme as Record<string, unknown>,
  )) {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
      out[mode] = fields;
      continue;
    }
    const next: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(
      fields as Record<string, unknown>,
    )) {
      next[field] =
        typeof value === "string"
          ? (AK_SCHEME_REMAP[value.trim().toLowerCase()] ?? value)
          : value;
    }
    out[mode] = next;
  }
  return out as T;
}
