import Link from "next/link";
import { readSession } from "@/lib/auth";
import { sessionBusinessType } from "@/lib/guard";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
import { SidebarBackButton } from "./ui";

const MENU_LINKS = [
  ["/menu/categories", "Categories"],
  ["/menu/items", "Items"],
  ["/menu/addons", "Addon Groups"],
  ["/menu/deals", "Deals"],
  ["/menu/discounts", "Discounts"],
  ["/menu/import", "CSV Import"],
] as const;

// Settings tabs. `retail: false` marks a restaurant-suite surface a
// retail-family tenant never sees (its own settings live at
// /retail/settings); `retailLabel` renames a shared tab whose
// restaurant name carries dining concepts (floors/tables) that a
// shop does not have.
const SETTINGS_LINKS: {
  href: string;
  label: string;
  retailLabel?: string;
  retail?: boolean;
}[] = [
  { href: "/settings/taxes", label: "Taxes" },
  { href: "/settings/payments", label: "Payment Methods" },
  { href: "/settings/charges", label: "Service Charges", retail: false },
  { href: "/settings/receipt", label: "Receipt & Currency", retail: false },
  {
    href: "/settings/branches",
    label: "Branches, Floors & Tables",
    retailLabel: "Branches",
  },
  { href: "/settings/kitchen", label: "Kitchen & KDS", retail: false },
];

export default async function AdminNav({ section }: { section: "menu" | "settings" }) {
  // Business-type dimension (035): a retail-family tenant's settings
  // tabs drop the restaurant-suite surfaces. No session (pages
  // redirect before rendering anyway) resolves to the restaurant
  // default, exactly as before.
  const session = await readSession();
  const retailFamily = session
    ? isRetailFamilyBusinessType(await sessionBusinessType(session))
    : false;
  const links =
    section === "menu"
      ? MENU_LINKS.map(([href, label]) => ({ href, label }))
      : SETTINGS_LINKS.filter((l) => !retailFamily || l.retail !== false).map(
          (l) => ({
            href: l.href,
            label: retailFamily && l.retailLabel ? l.retailLabel : l.label,
          }),
        );
  const home = section === "menu" ? "/menu" : "/settings";
  return (
    <nav className="flex flex-wrap items-center gap-2">
      {retailFamily ? (
        <SidebarBackButton />
      ) : (
        <Link href="/" className="inline-flex min-h-10 items-center text-sm font-medium text-muted transition hover:text-ink">
          ← Home
        </Link>
      )}
      <Link
        href={home}
        className="rounded-xl bg-grad-primary px-3.5 py-2 text-sm font-medium text-white shadow-lg brand-sel-shadow-lg ring-1 ring-inset ring-white/15 transition duration-200 min-h-10"
      >
        {section === "menu" ? "Menu" : "Settings"}
      </Link>
      {links.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          className="rounded-xl border border-line bg-gradient-to-b from-raised/80 to-panel px-3.5 py-2 text-sm font-medium text-ink2 shadow-sm transition duration-200 brand-ghost-hover hover:bg-raised hover:text-ink min-h-10"
        >
          {label}
        </Link>
      ))}
      {/* The cross-link to the restaurant Menu never renders for a
          retail-family tenant (its catalog is Products). */}
      {!(section === "settings" && retailFamily) && (
        <Link
          href={section === "menu" ? "/settings" : "/menu"}
          className="ml-auto inline-flex min-h-10 items-center text-sm font-medium text-muted transition hover:text-ink"
        >
          {section === "menu" ? "Go to Settings →" : "Go to Menu →"}
        </Link>
      )}
    </nav>
  );
}
