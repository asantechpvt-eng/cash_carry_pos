import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
/* Self-hosted type (Design Phase 4): Inter for UI text, Manrope for
   display/headings + big figures. @fontsource serves the woff2 from
   our own build — no runtime CDN requests, font-display: swap. */
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/manrope/500.css";
import "@fontsource/manrope/600.css";
import "@fontsource/manrope/700.css";
import "@fontsource/manrope/800.css";
import "./globals.css";
import { headers } from "next/headers";
import AppShell from "./components/AppShell";
import LicenseGate from "./components/LicenseGate";
import { PopupArrowKeys } from "./components/ui";
import { SIDEBAR_INIT_SCRIPT } from "@/lib/sidebar";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import { getTenantBrandingByHostname } from "@/lib/tenant-branding";
import { DEMO_SHOP_NAME, isDemoMode } from "@/lib/demo-mode";

/* Meta description by tenant family (audit #2 ISSUE-2, owner
 * order Dec 6 2026): the Cash & Carry POS must carry no
 * restaurant mention anywhere — the served HTML's description
 * (browser tab / search / link-preview text) still said
 * "restaurant". The hostname is the only pre-auth tenant signal
 * (same mechanism as the branded login page), so a branded
 * retail host (lib/tenant-branding.ts registry) gets the retail
 * wording and every other host keeps the exact previous
 * description — restaurant tenants' metadata is unchanged. */
const DESCRIPTION_DEFAULT =
  "Multi-tenant restaurant POS by AsanTech (Pvt) Ltd";
const DESCRIPTION_RETAIL =
  "Asan POS — Billing + Inventory Management Software by AsanTech (Pvt) Ltd";

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const host = h.get("host") ?? h.get("x-forwarded-host");
  const branded = getTenantBrandingByHostname(host);
  // Demo Cash & Carry (owner Dec 21, 2026): demo name + placeholder
  // icon only, no platform branding in title/description/favicon.
  if (isDemoMode()) {
    return {
      title: DEMO_SHOP_NAME,
      description: "Demo Cash & Carry — demo store with sample data",
      icons: {
        icon: [{ url: "/branding/demo-logo.svg", type: "image/svg+xml" }],
        apple: [{ url: "/branding/demo-logo.svg", type: "image/svg+xml" }],
      },
    };
  }
  return {
    title: "AsanTech POS",
    description: branded ? DESCRIPTION_RETAIL : DESCRIPTION_DEFAULT,
    icons: {
      icon: [
        { url: "/favicon.ico", sizes: "any" },
        { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
        { url: "/favicon-16.png", sizes: "16x16", type: "image/png" },
      ],
      apple: [{ url: "/favicon-180.png", sizes: "180x180", type: "image/png" }],
    },
  };
}

/* Mobile viewport (Nov 2026): device-width at scale 1 with
   viewport-fit=cover so fixed phone bars can use the bottom
   safe-area inset (globals.css .pb-safe). Pinch zoom stays allowed
   (no maximum-scale) — the owner rule is "easily usable", not locked. */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-app font-sans text-ink antialiased">
        {/* Applies the persisted sidebar-collapse state before first
            paint (lib/sidebar.ts) — no layout flash on reload. */}
        <script dangerouslySetInnerHTML={{ __html: SIDEBAR_INIT_SCRIPT }} />
        {/* Same pre-paint pattern for the light/dark theme
            (lib/theme.ts): resolves the stored choice BEFORE first
            paint — the retail per-user choice (light by default)
            for Cash & Carry devices, the platform choice (dark by
            default) everywhere else — so no dark-theme flash. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <PopupArrowKeys />
        <AppShell>{children}</AppShell>
        {/* Offline desktop license (owner Dec 16): trial/month key
            expiry renewal screen. No bridge on live web = renders
            nothing, live POS never locked. */}
        <LicenseGate />
      </body>
    </html>
  );
}
