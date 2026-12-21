// One consistent inline-SVG icon set for the whole app — 24px grid,
// 1.8 stroke, currentColor. No external assets. Used by the app shell,
// the home module grid and the designed empty states.
import type { SVGProps } from "react";
import { DEMO_SHOP_NAME, DEMO_TAGLINE, isDemoMode } from "@/lib/demo-mode";

type P = SVGProps<SVGSVGElement>;

function base(props: P) {
  return {
    xmlns: "http://www.w3.org/2000/svg",
    width: 24,
    height: 24,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    ...props,
  };
}

export const IconHome = (p: P) => (
  <svg {...base(p)}>
    <rect x="3" y="3" width="7.5" height="9" rx="1.5" />
    <rect x="13.5" y="3" width="7.5" height="5.5" rx="1.5" />
    <rect x="13.5" y="12" width="7.5" height="9" rx="1.5" />
    <rect x="3" y="15.5" width="7.5" height="5.5" rx="1.5" />
  </svg>
);

export const IconAssistant = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3.5l1.7 4.3 4.3 1.7-4.3 1.7L12 15.5l-1.7-4.3L6 9.5l4.3-1.7L12 3.5z" />
    <path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z" />
  </svg>
);

export const IconTill = (p: P) => (
  <svg {...base(p)}>
    <rect x="3" y="4" width="18" height="13" rx="2" />
    <path d="M7 9h4M7 13h7" />
    <path d="M9 21h6M12 17v4" />
  </svg>
);

export const IconKds = (p: P) => (
  <svg {...base(p)}>
    <path d="M7 13.5A4 4 0 1 1 8.6 5.6a5 5 0 0 1 6.8 0A4 4 0 1 1 17 13.5V17H7z" />
    <path d="M7 20.5h10" />
  </svg>
);

export const IconWaiter = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 17.5h16" />
    <path d="M12 8a7.5 7.5 0 0 1 7.5 7.5h-15A7.5 7.5 0 0 1 12 8Z" />
    <path d="M12 8V6.8" />
    <circle cx="12" cy="5" r="1" />
    <path d="M2.5 20.5h19" />
  </svg>
);

export const IconRider = (p: P) => (
  <svg {...base(p)}>
    <circle cx="5.5" cy="17" r="3" />
    <circle cx="18.5" cy="17" r="3" />
    <path d="M8.5 17h4l2.5-6.5h3" />
    <path d="M12.5 17 10 9.5H7.5" />
    <path d="M14.5 5.5h3l1 5" />
  </svg>
);

export const IconPin = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 21.5s-7-5.6-7-11a7 7 0 1 1 14 0c0 5.4-7 11-7 11Z" />
    <circle cx="12" cy="10.5" r="2.6" />
  </svg>
);

export const IconOrders = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 3h12v18l-2-1.5L14 21l-2-1.5L10 21l-2-1.5L6 21z" />
    <path d="M9 8h6M9 12h6" />
  </svg>
);

export const IconReservations = (p: P) => (
  <svg {...base(p)}>
    <rect x="3.5" y="5" width="17" height="16" rx="2.5" />
    <path d="M3.5 10h17" />
    <path d="M8 3v4M16 3v4" />
    <path d="M7.5 15.5l2.5 2.5 4-4" />
  </svg>
);

export const IconReports = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 20.5h16" />
    <path d="M7 20.5v-6M12 20.5V6M17 20.5v-9" />
  </svg>
);

export const IconCustomers = (p: P) => (
  <svg {...base(p)}>
    <circle cx="9" cy="8.5" r="3.5" />
    <path d="M3.5 20a5.5 5.5 0 0 1 11 0" />
    <path d="M16 5.4a3.5 3.5 0 0 1 0 6.2M17.8 15a5.5 5.5 0 0 1 2.7 5" />
  </svg>
);

export const IconAccounting = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4H6.5A2.5 2.5 0 0 0 4 6.5z" />
    <path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5" />
    <path d="M9 8h7" />
  </svg>
);

export const IconInventory = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3 4 7v10l8 4 8-4V7z" />
    <path d="M4 7l8 4 8-4M12 11v10" />
    <path d="M8 5l8 4" />
  </svg>
);

/** Retail Products — a shelf price tag: the catalog's goods. */
export const IconProducts = (p: P) => (
  <svg {...base(p)}>
    <path d="M3.5 3.5H12L20.5 12a2.1 2.1 0 0 1 0 3l-5.5 5.5a2.1 2.1 0 0 1-3 0L3.5 12z" />
    <circle cx="8" cy="8" r="1.4" />
  </svg>
);

export const IconPayroll = (p: P) => (
  <svg {...base(p)}>
    <rect x="3" y="6" width="18" height="13" rx="2.5" />
    <path d="M3 10.5h18" />
    <path d="M16.5 15.5h1.8" />
    <path d="M6.5 3.8 12 2l5.5 1.8" opacity="0" />
  </svg>
);
/** Owner Dashboard — a crown: the owner's money view. */
export const IconOwner = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 18.5 3.2 8.8 8 12l4-5.6L16 12l4.8-3.2L20 18.5z" />
    <path d="M4.5 21h15" />
  </svg>
);

export const IconLoyalty = (p: P) => (
  <svg {...base(p)}>
    <rect x="3.5" y="8" width="17" height="4" />
    <path d="M5.5 12v8.5h13V12M12 8v12.5" />
    <path d="M12 8a2.6 2.6 0 1 1 2.6-2.6c0 1.7-2.6 2.6-2.6 2.6Zm0 0a2.6 2.6 0 1 0-2.6-2.6C9.4 6.7 12 8 12 8Z" />
  </svg>
);

export const IconFeedback = (p: P) => (
  <svg {...base(p)}>
    <path d="M21 11.5a8.38 8.38 0 0 1-8.5 8.5 8.5 8.5 0 0 1-3.4-.7L3 21l1.7-6.1A8.38 8.38 0 0 1 3.5 11.5 8.5 8.5 0 0 1 12 3a8.38 8.38 0 0 1 9 8.5Z" />
    <path d="M12 7.2l.95 1.95 2.15.3-1.56 1.5.38 2.13L12 12.05l-1.92 1.03.38-2.13-1.56-1.5 2.15-.3L12 7.2Z" />
  </svg>
);

export const IconMenu = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 3.5v6a2 2 0 0 0 2 2v9M6 3.5V8M10 3.5V8a2 2 0 0 1-2 2" />
    <path d="M8 3.5v18" opacity="0" />
    <path d="M17.5 3.5c-1.8 1.8-2.6 4-2.6 6.6 0 1.8.9 2.9 2.6 2.9v7.5M17.5 3.5V21" />
  </svg>
);

export const IconSettings = (p: P) => (
  <svg {...base(p)}>
    <path d="M5 7h9M18 7h1M5 12h3M12 12h7M5 17h11" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="10" cy="12" r="2" />
    <circle cx="18" cy="17" r="2" />
  </svg>
);

export const IconStore = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 7.5 5.5 3.5h13L20 7.5a2.6 2.6 0 0 1-5.2 0 2.6 2.6 0 0 1-5.6 0 2.6 2.6 0 0 1-5.2 0Z" />
    <path d="M5 10.3V20h14v-9.7M9.5 20v-5.5h5V20" />
  </svg>
);

export const IconLock = (p: P) => (
  <svg {...base(p)}>
    <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
    <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    <circle cx="12" cy="15.2" r="1.3" />
  </svg>
);

export const IconAlert = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 4 2.8 20h18.4z" />
    <path d="M12 10v4.2M12 17.2v.3" />
  </svg>
);

export const IconBanknote = (p: P) => (
  <svg {...base(p)}>
    <rect x="3" y="6.5" width="18" height="11" rx="2" />
    <circle cx="12" cy="12" r="2.6" />
    <path d="M6.2 9.5h.3M17.5 14.5h.3" />
  </svg>
);

export const IconClock = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </svg>
);

export const IconCheck = (p: P) => (
  <svg {...base(p)}>
    <path d="m4.5 12.5 5 5 10-11" />
  </svg>
);

export const IconInbox = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 13.5 6.5 5h11L20 13.5V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z" />
    <path d="M4 13.5h5l1.2 2h3.6l1.2-2h5" />
  </svg>
);

export const IconPlus = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const IconTrash = (p: P) => (
  <svg {...base(p)}>
    <path d="M3.5 6h17" />
    <path d="M8.5 6V4.5A1.5 1.5 0 0 1 10 3h4a1.5 1.5 0 0 1 1.5 1.5V6" />
    <path d="M19 6l-.9 13.1a2 2 0 0 1-2 1.9H7.9a2 2 0 0 1-2-1.9L5 6" />
    <path d="M10 11v6M14 11v6" />
  </svg>
);

export const IconDownload = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 4v10.5M7.5 10.5 12 15l4.5-4.5" />
    <path d="M4.5 19.5h15" />
  </svg>
);

export const IconChevronLeft = (p: P) => (
  <svg {...base(p)}>
    <path d="m14 5.5-6.5 6.5L14 18.5" />
  </svg>
);

export const IconChevronRight = (p: P) => (
  <svg {...base(p)}>
    <path d="m10 5.5 6.5 6.5L10 18.5" />
  </svg>
);

export const IconSignOut = (p: P) => (
  <svg {...base(p)}>
    <path d="M13 4h5a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.5 0 0 1 18 20h-5" />
    <path d="M10.5 8 6.5 12l4 4" />
    <path d="M6.5 12H16" />
  </svg>
);

/** Brand mark — the official Asan POS colour icon (No. 15, cursor in
    emerald circle). Replaces the old generic receipt-glyph tile: the
    icon file is theme-neutral, so it reads on dark and light alike. */
export function BrandMark({ className = "h-9 w-9" }: { className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={isDemoMode() ? "/branding/demo-logo.svg" : "/brand/asan-pos-icon-color.svg"}
      alt=""
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    />
  );
}

/** Full Asan POS horizontal lockup, theme-aware: the app defaults to
    dark (white reverse lockup No. 14) and switches to the light
    lockup (No. 10, navy wordmark) under html[data-theme="light"].
    The navy wordmark would be illegible on the dark panels, so a
    single lockup cannot serve both themes — the .brand-logo-*
    helpers in globals.css swap them. Height h-14 keeps the lockup
    ~143px wide, meeting the brand minimum of 140px. */
export function AsanLogo({ className = "h-14 w-auto" }: { className?: string }) {
  if (isDemoMode()) {
    return (
      <span className="inline-flex items-center justify-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/branding/demo-logo.svg"
          alt={DEMO_SHOP_NAME}
          width={512}
          height={512}
          className={className}
        />
      </span>
    );
  }
  return (
    <span className="inline-flex items-center justify-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/brand/asan-pos-horizontal-mono-white-transparent.png"
        alt="Asan POS"
        width={2300}
        height={900}
        className={`brand-logo-dark ${className}`}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/brand/asan-pos-horizontal-light-transparent.png"
        alt="Asan POS"
        width={2300}
        height={900}
        className={`brand-logo-light ${className}`}
      />
    </span>
  );
}

/** "AsanTech POS" wordmark lockup — mark + two-line name.
 *  Pass `brand` (lib/brand-copy.ts) for a tenant-family brand
 *  instead: retail tenants show "Asan POS Billing / Inventory
 *  Management Software". With no `brand` (business type not yet
 *  known on this device) the subtitle is neutral — never
 *  "Restaurant Suite" on a Cash & Carry counter (owner Dec 18,
 *  2026); explicit restaurant tenants pass their brand copy. */
export function BrandLockup({
  compact = false,
  brand,
  logoSrc,
  iconOnly = false,
}: {
  compact?: boolean;
  brand?: { title: string; subtitle: string; fullName: string };
  /** Per-tenant logo artwork (lib/tenant-branding.ts): when set,
   *  the tenant's own logo replaces the Asan mark. */
  logoSrc?: string;
  /** Owner order 6 Dec 2026: show JUST the logo icon, no name or
   *  tagline text next to it (sidebar/mobile lockup for branded
   *  tenants). The full name stays on the title attribute. */
  iconOnly?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-2.5" title={brand?.fullName}>
      {logoSrc ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={logoSrc}
          alt={brand?.fullName ?? ""}
          width={512}
          height={512}
          className={`shrink-0 rounded-[8px] object-cover shadow-sm ${compact ? "h-8 w-8" : "h-10 w-10"}`}
        />
      ) : (
        <BrandMark className={compact ? "h-8 w-8" : "h-10 w-10"} />
      )}
      {!iconOnly && (
      <span className="leading-tight">
        {brand ? (
          <span className="block text-[15px] font-bold tracking-tight text-ink">
            {brand.title}
          </span>
        ) : isDemoMode() ? (
          <span className="block text-[15px] font-bold tracking-tight text-ink">
            {DEMO_SHOP_NAME}
          </span>
        ) : (
          <span className="block text-[15px] font-bold tracking-tight text-ink">
            AsanTech <span className="text-gradient-brand">POS</span>
          </span>
        )}
        {!compact && (
          <span className="block text-[11px] font-medium tracking-wide text-faint">
            {brand ? brand.subtitle : isDemoMode() ? DEMO_TAGLINE : "Point of Sale"}
          </span>
        )}
      </span>
      )}
    </span>
  );
}

export const IconSun = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" />
  </svg>
);

export const IconMoon = (p: P) => (
  <svg {...base(p)}>
    <path d="M20 13.2A8.1 8.1 0 0 1 10.8 4 8.5 8.5 0 1 0 20 13.2Z" />
  </svg>
);

export const IconRefresh = (p: P) => (
  <svg {...base(p)}>
    <path d="M20 12a8 8 0 1 1-2.3-5.6" />
    <path d="M20 3.5v4h-4" />
  </svg>
);

export const IconBell = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2.5h-15Z" />
    <path d="M10 21a2.2 2.2 0 0 0 4 0" />
  </svg>
);

export const IconBellOff = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 16v-5a6 6 0 0 1 2.2-4.5M12 5a6 6 0 0 1 6 6v5l1.5 2.5h-15Z" />
    <path d="M10 21a2.2 2.2 0 0 0 4 0" />
    <path d="M4 4l16 16" />
  </svg>
);
export const IconPromotions = (p: P) => (
  <svg {...base(p)}>
    <path d="M12.6 3.6H5A1.4 1.4 0 0 0 3.6 5v7.6c0 .37.15.73.4.99l8.26 8.26a1.4 1.4 0 0 0 1.98 0l6.52-6.52a1.4 1.4 0 0 0 0-1.98L13.59 4a1.4 1.4 0 0 0-.99-.4Z" />
    <circle cx="8.6" cy="8.6" r="1.4" />
    <path d="m15.3 8.7-6.6 6.6" />
    <path d="M15.3 15.3h.01M8.7 8.7h.01" strokeWidth={2.6} />
  </svg>
);
