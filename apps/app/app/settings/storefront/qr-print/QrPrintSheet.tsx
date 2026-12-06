"use client";

// Print sheet for table QR cards: renders exactly the cards the
// owner selected on /settings/storefront/qr (branch, template,
// generic card, table ids arrive as query params) at print size on
// an A4 sheet.
//
// Print isolation is THIS page's own, scoped, and follows the house
// rule learned from the receipt bugs: when a .qr-print-area exists,
// everything else takes NO space (display:none — never
// visibility:hidden, which keeps layout), ancestors collapse, and
// the sheet anchors to the page top. The receipt system's rules key
// on .receipt-print, which never exists here, so the two print
// worlds cannot interfere.

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  apiGet,
  type BranchRow,
  type FloorRow,
  type TableRow,
} from "@/lib/client";
import {
  storefrontUrl,
  tableStorefrontUrl,
  type QrCardData,
  type QrCardTemplate,
} from "@/lib/qr-cards";
import { btnCls } from "../../../components/ui";
import { QrCard } from "../qr/QrCard";

const QR_PRINT_CSS = `
@media print {
  @page { size: A4 portrait; margin: 10mm; }
  body:has(.qr-print-area) *:not(:has(.qr-print-area)):not(.qr-print-area):not(.qr-print-area *) {
    display: none !important;
  }
  body:has(.qr-print-area) *:has(.qr-print-area) {
    position: static !important;
    height: auto !important;
    min-height: 0 !important;
    max-height: none !important;
    margin: 0 !important;
    padding: 0 !important;
    transform: none !important;
    overflow: visible !important;
    background: transparent !important;
    box-shadow: none !important;
  }
  .qr-print-area {
    display: flex !important;
    flex-wrap: wrap;
    gap: 7mm;
    align-content: flex-start;
  }
  .qr-sheet-item { break-inside: avoid; page-break-inside: avoid; }
  .qr-card { box-shadow: none !important; }
}
@media screen {
  .qr-print-area {
    display: flex;
    flex-wrap: wrap;
    gap: 22px;
    align-content: flex-start;
  }
  .qr-sheet-item {
    outline: 1px dashed rgb(140 140 140 / 0.5);
    outline-offset: 5px;
    border-radius: 6px;
  }
}
`;

interface MeRow {
  tenant: { slug: string; name: string };
  role: string | null;
  features: Record<string, boolean>;
}

export default function QrPrintSheet() {
  const params = useSearchParams();
  const branchId = params.get("branch") ?? "";
  const template: QrCardTemplate =
    params.get("template") === "square" ? "square" : "portrait";
  const wantGeneric = params.get("generic") === "1";
  const wantedIds = useMemo(
    () =>
      (params.get("tables") ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    [params],
  );

  const [me, setMe] = useState<MeRow | null>(null);
  const [branchName, setBranchName] = useState("");
  const [cards, setCards] = useState<QrCardData[] | null>(null);
  const [skipped, setSkipped] = useState(0);
  const [error, setError] = useState("");
  const [ready, setReady] = useState<Set<string>>(new Set());

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const meRow = await apiGet<MeRow>("/api/me");
        if (!live) return;
        setMe(meRow);
        if (!branchId) {
          setError("No branch was selected. Go back and pick a branch first.");
          setCards([]);
          return;
        }
        const { branches } = await apiGet<{ branches: BranchRow[] }>("/api/branches");
        const branch = branches.find((b) => b.id === branchId);
        if (!branch) {
          setError("That branch no longer exists.");
          setCards([]);
          return;
        }
        setBranchName(branch.name);
        const [{ floors }, { tables }] = await Promise.all([
          apiGet<{ floors: FloorRow[] }>(`/api/branches/${branchId}/floors`),
          apiGet<{ tables: TableRow[] }>(`/api/branches/${branchId}/tables`),
        ]);
        if (!live) return;
        const origin = window.location.origin;
        const slug = meRow.tenant.slug;
        const floorById = new Map(floors.map((f) => [f.id, f]));
        const wanted = new Set(wantedIds);
        const picked = tables
          .filter((t) => t.is_active && wanted.has(t.id))
          .sort((a, b) => {
            const fa = a.floor_id ? floors.findIndex((f) => f.id === a.floor_id) : 999;
            const fb = b.floor_id ? floors.findIndex((f) => f.id === b.floor_id) : 999;
            if (fa !== fb) return fa - fb;
            if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
            return a.name.localeCompare(b.name, undefined, { numeric: true });
          });
        setSkipped(wantedIds.length - picked.length);
        const out: QrCardData[] = [];
        if (wantGeneric) {
          out.push({
            key: `generic:${branch.id}`,
            kind: "generic",
            url: storefrontUrl(origin, slug),
            tableName: null,
            floorName: null,
            branchName: branch.name,
          });
        }
        for (const t of picked) {
          out.push({
            key: t.id,
            kind: "table",
            url: tableStorefrontUrl(origin, slug, t.id),
            tableName: t.name,
            floorName: t.floor_id ? (floorById.get(t.floor_id)?.name ?? null) : null,
            branchName: branch.name,
          });
        }
        setCards(out);
      } catch (e) {
        if (live) {
          setError((e as Error).message);
          setCards([]);
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [branchId, wantGeneric, wantedIds]);

  const allReady =
    cards !== null && cards.length > 0 && ready.size >= cards.length;
  const roleBlocked =
    me !== null && me.role !== "owner" && me.role !== "supervisor";
  const featureOff = me !== null && me.features.online_store === false;

  return (
    <main className="mx-auto w-full max-w-[1200px] space-y-5 p-6">
      <style>{QR_PRINT_CSS}</style>

      {/* Screen-only toolbar — the print CSS removes it entirely. */}
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/settings/storefront/qr" className={`${btnCls} border border-line`}>
          ← Back to QR cards
        </Link>
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">
            Print sheet{branchName ? ` — ${branchName}` : ""}
          </h1>
          <p className="text-sm text-muted">
            {template === "portrait" ? "Portrait placard" : "Square card"} ·{" "}
            {cards === null
              ? "Preparing cards…"
              : `${cards.length} card${cards.length === 1 ? "" : "s"}`}
            {skipped > 0 &&
              ` · ${skipped} selected table${skipped === 1 ? "" : "s"} no longer exist and were skipped`}
          </p>
        </div>
        <button
          onClick={() => window.print()}
          disabled={!allReady || roleBlocked || featureOff}
          className={`${btnCls} ml-auto bg-emerald-600 text-white disabled:opacity-50`}
        >
          {cards !== null && cards.length > 0 && !allReady
            ? "Preparing QR codes…"
            : "🖨 Print"}
        </button>
      </div>

      <p className="rounded-xl border border-line bg-panel px-4 py-3 text-sm text-muted">
        Print on <strong className="text-ink">A4</strong>, then cut along the
        dashed guides. In the print dialog keep{" "}
        <strong className="text-ink">Background graphics ON</strong> for the
        full colour design (the cards still scan and read fine without it),
        and use <strong className="text-ink">Margins: Default</strong>. Tip:
        laminate the cards or use table-tent holders — they live on tables.
      </p>

      {error && (
        <p className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-500">
          {error}
        </p>
      )}
      {roleBlocked && (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-600 dark:text-amber-300">
          QR cards are managed by the owner or a supervisor — this sheet
          stays blank for your role.
        </p>
      )}
      {featureOff && (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-600 dark:text-amber-300">
          The Online Store feature is switched off for this restaurant —
          these cards would open an unavailable page.
        </p>
      )}

      {cards !== null && cards.length === 0 && !error && (
        <p className="text-sm text-muted">
          No cards to print — go back and select at least one table or the
          generic card.
        </p>
      )}

      {!roleBlocked && me && cards && cards.length > 0 && (
        <div className="qr-print-area">
          {cards.map((card) => (
            <div
              key={card.key}
              className="qr-sheet-item"
              style={{ width: "84mm" }}
            >
              <QrCard
                restaurantName={me.tenant.name}
                card={card}
                template={template}
                onQrReady={(key) =>
                  setReady((cur) => {
                    if (cur.has(key)) return cur;
                    const next = new Set(cur);
                    next.add(key);
                    return next;
                  })
                }
              />
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
