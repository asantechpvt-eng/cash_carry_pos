"use client";

// AdminShell — the platform back office's chrome (owner request,
// 12 Oct 2026: "proper dashboard bnao sidebar wala"). A deliberate
// mirror of the tenant AppShell — same 248px sidebar, glass top
// bar, emerald active states, identity chip and the shared
// collapse-to-icon-rail behaviour (lib/sidebar.ts + the shell-*
// CSS) — so the platform and the restaurant app feel like one
// product. Platform pages render inside this shell; /platform/login
// stays bare. The session guard itself is unchanged: every platform
// page still checks readPlatformSession() server-side and redirects
// to the platform login when there is no admin session.

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ComponentType, ReactNode, SVGProps } from "react";
import {
  BrandMark,
  IconChevronLeft,
  IconChevronRight,
  IconHome,
  IconPlus,
  IconSignOut,
  IconStore,
} from "../components/icons";
import { toggleSidebar } from "@/lib/sidebar";
import ThemeToggle from "../components/ThemeToggle";

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

const NAV: { href: string; label: string; icon: Icon }[] = [
  { href: "/platform", label: "Overview", icon: IconHome },
  { href: "/platform/tenants", label: "Tenants", icon: IconStore },
  { href: "/platform/onboard", label: "Onboard restaurant", icon: IconPlus },
  { href: "/platform/onboard?type=retail", label: "Onboard retail", icon: IconStore },
  { href: "/platform/onboard?type=desi_restaurant", label: "Onboard Desi Restaurant", icon: IconStore },
  // (154) Bakery + department store onboarding entries.
  { href: "/platform/onboard?type=bakery", label: "Onboard bakery", icon: IconStore },
  { href: "/platform/onboard?type=department_store", label: "Onboard department store", icon: IconStore },
];

function sectionOf(
  pathname: string,
  onboardType: string | null,
): { title: string; activeHref: string } {
  if (pathname === "/platform/onboard") {
    if (onboardType === "retail") {
      return { title: "Onboard retail", activeHref: "/platform/onboard?type=retail" };
    }
    if (onboardType === "desi_restaurant") {
      return {
        title: "Onboard Desi Restaurant",
        activeHref: "/platform/onboard?type=desi_restaurant",
      };
    }
    if (onboardType === "bakery") {
      return {
        title: "Onboard bakery",
        activeHref: "/platform/onboard?type=bakery",
      };
    }
    if (onboardType === "department_store") {
      return {
        title: "Onboard department store",
        activeHref: "/platform/onboard?type=department_store",
      };
    }
    return { title: "Onboard restaurant", activeHref: "/platform/onboard" };
  }
  if (
    pathname === "/platform/tenants" ||
    pathname.startsWith("/platform/tenants/")
  ) {
    return {
      title: pathname === "/platform/tenants" ? "Tenants" : "Tenant detail",
      activeHref: "/platform/tenants",
    };
  }
  return { title: "Overview", activeHref: "/platform" };
}

export default function AdminShell({
  adminName,
  adminEmail,
  children,
}: {
  adminName: string;
  adminEmail: string;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "/platform";
  const searchParams = useSearchParams();
  const router = useRouter();
  const onboardType =
    pathname === "/platform/onboard" ? (searchParams?.get("type") ?? null) : null;
  const { title, activeHref } = sectionOf(pathname, onboardType);

  const initials = (adminName || "?")
    .split(" ")
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  const today = new Date().toLocaleDateString("en-PK", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  async function logout() {
    await fetch("/api/platform/logout", { method: "POST" });
    router.push("/platform/login");
    router.refresh();
  }

  const navLink = (item: (typeof NAV)[number]) => {
    const active = activeHref === item.href;
    const I = item.icon;
    return (
      <Link
        key={item.href}
        href={item.href}
        title={item.label}
        aria-label={item.label}
        aria-current={active ? "page" : undefined}
        className={`shell-navlink group relative flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
          active
            ? "bg-grad-primary text-white shadow-sm shadow-emerald-600/25 ring-1 ring-inset ring-white/15"
            : "text-muted hover:bg-emerald-500/[0.07] hover:text-ink"
        }`}
      >
        <I className="h-5 w-5 shrink-0" />
        <span className="shell-navlabel">{item.label}</span>
      </Link>
    );
  };

  return (
    <div className="min-h-screen">
      {/* ---------- sidebar (desktop; collapses to the shared icon rail) */}
      <aside className="shell-sidebar fixed inset-y-0 left-0 z-40 hidden w-[248px] flex-col border-r border-line bg-panel lg:flex">
        <div className="shell-head flex items-center border-b border-line px-5 py-5">
          <span className="inline-flex min-w-0 items-center gap-2.5">
            <BrandMark className="h-10 w-10 shrink-0" />
            <span className="shell-brandtext leading-tight">
              <span className="block whitespace-nowrap text-[15px] font-bold tracking-tight text-ink">
                AsanTech <span className="text-gradient-brand">Platform</span>
              </span>
              <span className="block whitespace-nowrap text-[11px] font-medium tracking-wide text-faint">
                Operator Console
              </span>
            </span>
          </span>
          {/* Collapse toggle — an integrated header button in the
              design system's own language (bordered ghost chip, panel
              tokens, chevron icons): last item of the header row when
              expanded; the collapsed rail's column header centres it
              beneath the brand mark (globals.css shell rules). */}
          <button
            type="button"
            onClick={toggleSidebar}
            title="Collapse / expand sidebar"
            aria-label="Collapse or expand sidebar"
            className="shell-toggle ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-raised/70 text-muted shadow-sm transition hover:border-emerald-500/40 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 active:scale-95"
          >
            <IconChevronLeft className="shell-icon-collapse h-4 w-4" />
            <IconChevronRight className="shell-icon-expand h-4 w-4" />
          </button>
        </div>
        <nav className="shell-nav flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {NAV.map(navLink)}
        </nav>
        <div className="space-y-3 border-t border-line px-4 py-4">
          <div className="shell-identity flex items-center gap-3 rounded-xl border border-line/60 bg-raised/70 px-3 py-2.5 shadow-sm">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-emerald-400/25 to-teal-500/20 text-sm font-bold text-emerald-200 ring-1 ring-inset ring-emerald-400/25">
              {initials}
            </span>
            <span className="shell-identitytext min-w-0 leading-tight">
              <span className="block truncate text-sm font-semibold text-ink">
                {adminName}
              </span>
              <span className="block truncate text-xs text-faint">
                {adminEmail}
              </span>
            </span>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            title="Sign out"
            aria-label="Sign out"
            className="shell-navlink flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-muted transition hover:bg-raised hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
          >
            <IconSignOut className="h-5 w-5 shrink-0" />
            <span className="shell-navlabel">Sign out</span>
          </button>
        </div>
      </aside>

      {/* ---------- main column ---------- */}
      <div className="shell-main lg:pl-[248px]">
        <header className="sticky top-0 z-30 border-b border-line bg-panel/95 backdrop-blur-xl">
          <div className="mx-auto flex w-full max-w-[1600px] items-center gap-3 px-4 py-3 sm:px-6 lg:px-8">
            <span className="inline-flex items-center gap-2.5 lg:hidden">
              <BrandMark className="h-8 w-8" />
              <span className="text-[15px] font-bold tracking-tight text-ink">
                AsanTech <span className="text-gradient-brand">Platform</span>
              </span>
            </span>
            <div className="hidden min-w-0 lg:block">
              <p className="truncate text-[15px] font-semibold text-ink">{title}</p>
              <p className="text-xs text-faint">{today}</p>
            </div>
            <div className="ml-auto flex items-center gap-2.5">
              <ThemeToggle />
              <span className="hidden items-center gap-2.5 sm:flex">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-emerald-400/25 to-teal-500/20 text-sm font-bold text-emerald-200 ring-1 ring-inset ring-emerald-400/25">
                  {initials}
                </span>
                <span className="hidden leading-tight xl:block">
                  <span className="block text-sm font-semibold text-ink">{adminName}</span>
                  <span className="block text-xs text-faint">{adminEmail}</span>
                </span>
              </span>
              <button
                type="button"
                onClick={() => void logout()}
                className="flex items-center gap-2 rounded-xl border border-line bg-gradient-to-b from-raised/80 to-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:border-emerald-500/25 hover:text-ink lg:hidden"
              >
                <IconSignOut className="h-4 w-4" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </div>
          </div>
          {/* mobile / tablet nav — horizontal pill row, like the tenant app */}
          <nav className="flex gap-1.5 overflow-x-auto border-t border-line px-3 py-2 lg:hidden">
            {NAV.map((item) => {
              const active = activeHref === item.href;
              const I = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
                    active
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-raised text-muted hover:text-ink"
                  }`}
                >
                  <I className="h-4 w-4" />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </header>

        <div className="rise mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8">
          {children}
        </div>
      </div>
    </div>
  );
}
