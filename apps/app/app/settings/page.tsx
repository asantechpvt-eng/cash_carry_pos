import Link from "next/link";
import type { ComponentType, SVGProps } from "react";
import { requireAdminSession, sessionBusinessType } from "@/lib/guard";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
import AdminNav from "../components/AdminNav";
import SubscriptionCard from "./SubscriptionCard";
import SectionsCard from "./SectionsCard";
import StockReasonsCard from "./StockReasonsCard";
import {
  IconAccounting,
  IconBanknote,
  IconCustomers,
  IconHome,
  IconKds,
  IconLock,
  IconOrders,
  IconRider,
  IconSettings,
  IconStore,
} from "../components/icons";

export const dynamic = "force-dynamic";

type IconType = ComponentType<SVGProps<SVGSVGElement>>;

// `retail: false` marks a restaurant-suite surface a retail-family
// tenant never sees (its own settings live at /retail/settings);
// `retailTitle`/`retailDesc` rename a shared card whose restaurant
// wording carries dining concepts a shop does not have.
const SECTIONS: {
  href: string;
  title: string;
  desc: string;
  icon: IconType;
  retail?: boolean;
  retailTitle?: string;
  retailDesc?: string;
}[] = [
  { href: "/settings/taxes", title: "Taxes", desc: "Tax profiles (GST, PRA…) and the default rate", icon: IconAccounting },
  { href: "/settings/payments", title: "Payment Methods", desc: "Cash, card, wallets — what the till accepts", icon: IconBanknote },
  { href: "/settings/charges", title: "Service Charges", desc: "Percent or fixed charges, per order type", icon: IconOrders, retail: false },
  { href: "/settings/receipt", title: "Receipt & Invoice Studio", desc: "Paper size, logo, branding and a live preview of what prints", icon: IconOrders, retail: false },
  {
    href: "/settings/branches",
    title: "Branches, Floors & Tables",
    desc: "Branch hours, floors/zones and tables",
    icon: IconCustomers,
    retailTitle: "Branches",
    retailDesc: "Branch details and opening hours",
  },
  { href: "/settings/kitchen", title: "Kitchen & KDS", desc: "Stations, category routing and the stale threshold", icon: IconKds, retail: false },
  { href: "/settings/storefront", title: "Online Ordering (Storefront)", desc: "Public menu page: enable, texts, minimum order, accepting toggle", icon: IconStore, retail: false },
  { href: "/settings/delivery", title: "Delivery Zones", desc: "Named areas with their own fees — the till fills the fee from the zone", icon: IconRider, retail: false },
  { href: "/settings/storefront/qr", title: "Table QR Cards", desc: "Printable scan-to-order cards — one per table, plus a generic menu card", icon: IconStore, retail: false },
  { href: "/settings/fbr", title: "FBR Integration", desc: "Per-branch FBR: POS ID, NTN, test/live mode — invoice number + QR on every receipt", icon: IconSettings },
  { href: "/settings/display", title: "Display", desc: "Choose which cards and sections appear on the Home dashboard", icon: IconHome },
  {
    href: "/settings/backup",
    title: "Backup & Import",
    desc: "Download a full backup of your restaurant, restore from one, or export and import each list separately",
    icon: IconLock,
    retailDesc: "Download a backup of your shop's setup, restore from one, or export and import each list separately",
  },
];

export default async function SettingsHomePage() {
  const session = await requireAdminSession();
  // Business-type dimension (035): a retail-family tenant sees only
  // the shared settings surfaces — never the restaurant suite's.
  const retailFamily = isRetailFamilyBusinessType(
    await sessionBusinessType(session),
  );
  const sections = SECTIONS.filter((s) => !retailFamily || s.retail !== false);
  return (
    <main className="w-full space-y-6">
      <AdminNav section="settings" />
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-ink">Settings</h1>
        <p className="mt-1 text-sm text-muted">
          How this {retailFamily ? "shop" : "restaurant"} sells, taxes and
          prints — set once, applied everywhere.
        </p>
      </div>
      <SubscriptionCard retailFamily={retailFamily} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {sections.map((s) => {
          const Icon = s.icon;
          return (
            <Link
              key={s.href}
              href={s.href}
              className="group panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl transition-all duration-200 hover:-translate-y-0.5 brand-hover-border"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-300 shadow-inner ring-1 ring-inset ring-white/10">
                <Icon className="h-[22px] w-[22px]" />
              </span>
              <h2 className="mt-3.5 text-[15px] font-semibold tracking-tight text-ink">
                {retailFamily && s.retailTitle ? s.retailTitle : s.title}
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-muted">
                {retailFamily && s.retailDesc ? s.retailDesc : s.desc}
              </p>
              <span className="mt-3 block text-sm font-medium text-emerald-400 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                Open →
              </span>
            </Link>
          );
        })}
        {/* Desi pack only (069) — renders nothing for other tenants. */}
        <SectionsCard />
        {/* Inventory tenants only (Train 40) — renders nothing otherwise. */}
        <StockReasonsCard />
      </div>
    </main>
  );
}
