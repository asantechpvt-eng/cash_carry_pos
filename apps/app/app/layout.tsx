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
import AppShell from "./components/AppShell";
import { SIDEBAR_INIT_SCRIPT } from "@/lib/sidebar";
import { THEME_INIT_SCRIPT } from "@/lib/theme";

export const metadata: Metadata = {
  title: "AsanTech POS",
  description: "Multi-tenant restaurant POS by AsanTech (Pvt) Ltd",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16.png", sizes: "16x16", type: "image/png" },
    ],
    apple: [{ url: "/favicon-180.png", sizes: "180x180", type: "image/png" }],
  },
};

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
            (lib/theme.ts): defaults to dark, sets data-theme="light"
            only when the browser stored that choice. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
