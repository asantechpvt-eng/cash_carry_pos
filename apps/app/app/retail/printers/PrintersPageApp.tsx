"use client";

// Printers page — printer settings ki EK HI JAGAH (owner
// Dec 24, 2026: sidebar mein Printers hai to Settings se hata
// diya). Complete printer configuration aur slip design yahi
// hai; System Configuration mein Printers section nahi raha.
// Open to a counter login holding the "Printer settings
// (this PC)" tick so each counter sets its own printer.
// Settings save on this PC only; shop default printer names
// stay owner-only.

import { useEffect, useState } from "react";
import { PageHeader } from "../../components/ui";
import PrintersCard from "../settings/PrintersCard";
import { canEditPrinterSettings } from "@/lib/retail-printer-settings";

export default function PrintersPageApp() {
  const [allowed, setAllowed] = useState<boolean | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const [meRes, permRes] = await Promise.all([
          fetch("/api/me").catch(() => null),
          fetch("/api/retail/roles/my-permissions").catch(() => null),
        ]);
        const me = meRes?.ok
          ? ((await meRes.json()) as { role?: string | null })
          : null;
        const perm = permRes?.ok
          ? ((await permRes.json()) as { permissions?: string[] })
          : null;
        setAllowed(
          canEditPrinterSettings(me?.role ?? null, perm?.permissions ?? null),
        );
      } catch {
        setAllowed(false);
      }
    })();
  }, []);

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 p-4 sm:p-6">
      <PageHeader
        title="Printers"
        subtitle="Bill, label and A4 printers and slip design for this PC. Every counter keeps its own printer settings."
      />
      {allowed === null ? (
        <p className="text-sm text-muted">Loading printer settings…</p>
      ) : allowed ? (
        <PrintersCard />
      ) : (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-300">
          You do not have permission to change printer settings. Ask the owner
          to tick &quot;Printer settings (this PC)&quot; for you in Users.
        </p>
      )}
    </div>
  );
}
