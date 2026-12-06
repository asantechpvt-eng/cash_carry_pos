"use client";

// The "Stock Reasons" settings card (Train 40, G10) — rendered ONLY
// when the tenant's effective features include the inventory module.
// For every other tenant this renders nothing.
import { useEffect, useState } from "react";
import Link from "next/link";
import { apiGet } from "@/lib/client";
import { IconInventory } from "../components/icons";

export default function StockReasonsCard() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    apiGet<{ features?: Record<string, boolean> }>("/api/me")
      .then((d) => setShow(d.features?.inventory === true))
      .catch(() => setShow(false));
  }, []);
  if (!show) return null;
  return (
    <Link
      href="/settings/stock-reasons"
      className="group panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl transition-all duration-200 hover:-translate-y-0.5 brand-hover-border"
    >
      <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-300 shadow-inner ring-1 ring-inset ring-white/10">
        <IconInventory className="h-[22px] w-[22px]" />
      </span>
      <h2 className="mt-3.5 text-[15px] font-semibold tracking-tight text-ink">
        Stock Reasons
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-muted">
        One-tap reasons for wastage and stock adjustments — your own words, kept tidy for reports
      </p>
      <span className="mt-3 block text-sm font-medium text-emerald-400 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
        Open →
      </span>
    </Link>
  );
}
