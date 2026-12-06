"use client";

// Table QR cards (owner-approved after the Axsura tour): every table
// gets a printable card whose QR opens THIS restaurant's storefront
// with the table attached — a scan becomes a dine-in order for that
// table (wired through the public order path in lib/storefront.ts).
// Plus one generic "online menu" card per branch.
//
// Cards are generated locally in the browser (qrcode package — no QR
// web service), printed from a dedicated print sheet, or downloaded
// one by one as PNGs. Nothing here writes anything: cards encode the
// table's stable id, so renaming a table never needs a reprint.
//
// Gate (display-level, matching the house pattern): the Online Store
// feature must be on and the signed-in role owner/supervisor. The
// underlying tables/branches APIs enforce their own rules server-side.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  apiGet,
  type BranchRow,
  type FloorRow,
  type StorefrontSettingsRow,
  type TableRow,
} from "@/lib/client";
import {
  QR_CARD_TEMPLATES,
  storefrontUrl,
  tableStorefrontUrl,
  type QrCardData,
  type QrCardTemplate,
} from "@/lib/qr-cards";
import { Card, ErrorBox, btnCls, inputCls } from "../../../components/ui";
import { QrCard } from "./QrCard";
import { downloadQrCardPng } from "./qr-card-png";

interface MeRow {
  tenant: { slug: string; name: string };
  role: string | null;
  features: Record<string, boolean>;
}

export default function QrCardsManager() {
  const [me, setMe] = useState<MeRow | null>(null);
  const [error, setError] = useState("");
  const [storefront, setStorefront] = useState<StorefrontSettingsRow | null>(null);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [branchId, setBranchId] = useState("");
  const [floors, setFloors] = useState<FloorRow[]>([]);
  const [tables, setTables] = useState<TableRow[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [generic, setGeneric] = useState(true);
  const [template, setTemplate] = useState<QrCardTemplate>("portrait");
  const [loadingTables, setLoadingTables] = useState(false);
  const [pngBusy, setPngBusy] = useState("");

  useEffect(() => {
    apiGet<MeRow>("/api/me")
      .then(setMe)
      .catch((e: Error) => setError(e.message));
    apiGet<{ settings: StorefrontSettingsRow }>("/api/settings/storefront")
      .then((d) => setStorefront(d.settings))
      .catch(() => setStorefront(null));
    apiGet<{ branches: BranchRow[] }>("/api/branches")
      .then((d) => {
        const active = d.branches.filter((b) => b.is_active);
        setBranches(active);
        setBranchId((cur) => cur || active[0]?.id || "");
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const loadTables = useCallback(async (bid: string) => {
    if (!bid) return;
    setLoadingTables(true);
    try {
      const [fl, tb] = await Promise.all([
        apiGet<{ floors: FloorRow[] }>(`/api/branches/${bid}/floors`),
        apiGet<{ tables: TableRow[] }>(`/api/branches/${bid}/tables`),
      ]);
      const activeTables = tb.tables.filter((t) => t.is_active);
      setFloors(fl.floors.filter((f) => f.is_active));
      setTables(activeTables);
      // Default: the full set — owners print a branch at a time.
      setSelected(new Set(activeTables.map((t) => t.id)));
      setGeneric(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingTables(false);
    }
  }, []);

  useEffect(() => {
    if (branchId) void loadTables(branchId);
  }, [branchId, loadTables]);

  const branch = branches.find((b) => b.id === branchId) ?? null;
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const slug = me?.tenant.slug ?? "";

  const floorNameOf = useCallback(
    (t: TableRow) => floors.find((f) => f.id === t.floor_id)?.name ?? null,
    [floors],
  );

  const orderedTables = useMemo(() => {
    const floorOrder = new Map(floors.map((f, i) => [f.id, i]));
    return [...tables].sort((a, b) => {
      const fa = a.floor_id ? (floorOrder.get(a.floor_id) ?? 999) : 999;
      const fb = b.floor_id ? (floorOrder.get(b.floor_id) ?? 999) : 999;
      if (fa !== fb) return fa - fb;
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });
  }, [tables, floors]);

  const cards: QrCardData[] = useMemo(() => {
    if (!branch || !slug) return [];
    const out: QrCardData[] = [];
    if (generic) {
      out.push({
        key: `generic:${branch.id}`,
        kind: "generic",
        url: storefrontUrl(origin, slug),
        tableName: null,
        floorName: null,
        branchName: branch.name,
      });
    }
    for (const t of orderedTables) {
      if (!selected.has(t.id)) continue;
      out.push({
        key: t.id,
        kind: "table",
        url: tableStorefrontUrl(origin, slug, t.id),
        tableName: t.name,
        floorName: floorNameOf(t),
        branchName: branch.name,
      });
    }
    return out;
  }, [branch, slug, generic, orderedTables, selected, origin, floorNameOf]);

  const printHref = useMemo(() => {
    const qs = new URLSearchParams({ branch: branchId, template });
    if (generic) qs.set("generic", "1");
    const ids = orderedTables.filter((t) => selected.has(t.id)).map((t) => t.id);
    if (ids.length) qs.set("tables", ids.join(","));
    return `/settings/storefront/qr-print?${qs.toString()}`;
  }, [branchId, template, generic, orderedTables, selected]);

  const toggleTable = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleGroup = (ids: string[], on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const onDownloadPng = async (card: QrCardData) => {
    if (!me) return;
    setPngBusy(card.key);
    setError("");
    try {
      await downloadQrCardPng({ restaurantName: me.tenant.name, card, template });
    } catch (e) {
      setError(`PNG download failed: ${(e as Error).message}`);
    } finally {
      setPngBusy("");
    }
  };

  // ---- Gates ------------------------------------------------------
  if (!me && !error) return <p className="text-sm text-muted">Loading…</p>;
  const role = me?.role ?? "";
  if (me && role !== "owner" && role !== "supervisor") {
    return (
      <Card title="Table QR Cards">
        <p className="text-sm text-muted">
          QR cards are managed by the owner or a supervisor. Your role
          ({role || "unknown"}) cannot open this page.
        </p>
      </Card>
    );
  }
  if (me && me.features.online_store === false) {
    return (
      <Card title="Table QR Cards">
        <p className="text-sm text-muted">
          The Online Store feature is switched off for this restaurant,
          so there is no storefront for a QR card to open. Ask AsanTech
          support to enable it.
        </p>
      </Card>
    );
  }

  const groups: { label: string; tables: TableRow[] }[] = [];
  {
    const byFloor = new Map<string, TableRow[]>();
    for (const t of orderedTables) {
      const key = t.floor_id ?? "__none";
      byFloor.set(key, [...(byFloor.get(key) ?? []), t]);
    }
    for (const f of floors) {
      const rows = byFloor.get(f.id);
      if (rows?.length) groups.push({ label: f.name, tables: rows });
    }
    const loose = byFloor.get("__none");
    if (loose?.length) groups.push({ label: "No floor", tables: loose });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Table QR Cards</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Printable QR cards for your tables. A guest scans the card,
            orders from your online menu, and the order arrives as a
            dine-in order for that exact table. Cards use each
            table&rsquo;s permanent code — rename a table any time, the
            printed card keeps working.
          </p>
        </div>
        <Link href="/settings/storefront" className={`${btnCls} border border-line`}>
          ← Storefront settings
        </Link>
      </div>

      {error && <ErrorBox error={error} />}

      {storefront && !storefront.enabled && (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-600 dark:text-amber-300">
          ⚠ Your online ordering page is currently <strong>off</strong> in{" "}
          <Link href="/settings/storefront" className="underline">
            Storefront settings
          </Link>
          . These cards will open a page that says online ordering is
          unavailable until you switch it on.
        </p>
      )}

      <Card
        title="Branch & card design"
        action={
          <a
            href={printHref}
            target="_blank"
            rel="noreferrer"
            aria-disabled={cards.length === 0}
            className={`${btnCls} bg-emerald-600 text-white ${
              cards.length === 0 ? "pointer-events-none opacity-50" : ""
            }`}
          >
            🖨 Print selected ({cards.length})
          </a>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-4">
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Branch</span>
              <select
                className={`${inputCls} w-64`}
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <fieldset>
              <legend className="mb-1 text-sm font-medium">Card design</legend>
              <div className="flex gap-2">
                {QR_CARD_TEMPLATES.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setTemplate(t.id)}
                    title={t.hint}
                    className={`rounded-lg px-3 py-2 text-sm font-medium ${
                      template === t.id
                        ? "bg-emerald-600 text-white"
                        : "border border-line"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </fieldset>
          </div>
          <p className="text-xs text-muted">
            {QR_CARD_TEMPLATES.find((t) => t.id === template)?.hint}. The print
            sheet opens in a new tab — print it on A4, cut along the cards, and
            keep <em>Background graphics</em> ON in the print dialog for the
            full colour design. Or download single cards as PNG files below.
          </p>
        </div>
      </Card>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(300px,420px)_1fr]">
        <Card title="Cards to include">
          {loadingTables ? (
            <p className="text-sm text-muted">Loading tables…</p>
          ) : tables.length === 0 ? (
            <p className="text-sm text-muted">
              This branch has no active tables yet. Add tables under{" "}
              <Link href="/settings/branches" className="text-emerald-500 underline">
                Branches &amp; Tables
              </Link>{" "}
              first — the generic card below still works for takeaway
              customers.
            </p>
          ) : (
            <div className="space-y-4">
              {groups.map((g) => {
                const ids = g.tables.map((t) => t.id);
                const allOn = ids.every((id) => selected.has(id));
                return (
                  <div key={g.label}>
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                        {g.label}
                      </h3>
                      <button
                        onClick={() => toggleGroup(ids, !allOn)}
                        className="text-xs font-medium text-emerald-500"
                      >
                        {allOn ? "None" : "All"}
                      </button>
                    </div>
                    <ul className="mt-1.5 divide-y divide-line/60">
                      {g.tables.map((t) => (
                        <li key={t.id}>
                          <label className="flex cursor-pointer items-center gap-2.5 py-1.5 text-sm">
                            <input
                              type="checkbox"
                              checked={selected.has(t.id)}
                              onChange={() => toggleTable(t.id)}
                              className="h-4 w-4 accent-emerald-600"
                            />
                            <span className="font-medium">{t.name}</span>
                            <span className="text-xs text-muted">
                              {t.seats} seat{t.seats === 1 ? "" : "s"}
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          )}
          <label className="mt-4 flex cursor-pointer items-center gap-2.5 border-t pt-3 text-sm">
            <input
              type="checkbox"
              checked={generic}
              onChange={(e) => setGeneric(e.target.checked)}
              className="h-4 w-4 accent-emerald-600"
            />
            <span>
              <span className="font-medium">Generic online-menu card</span>
              <span className="block text-xs text-muted">
                No table — opens the menu for takeaway/delivery. One per
                branch (counter, entrance, packaging).
              </span>
            </span>
          </label>
        </Card>

        <div>
          <h2 className="mb-3 font-semibold">
            Preview{" "}
            <span className="text-sm font-normal text-muted">
              — {cards.length} card{cards.length === 1 ? "" : "s"} selected
            </span>
          </h2>
          {cards.length === 0 ? (
            <Card title="Nothing selected">
              <p className="text-sm text-muted">
                Tick at least one table or the generic card to build the
                print set.
              </p>
            </Card>
          ) : (
            <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
              {cards.map((card) => (
                <div key={card.key} className="space-y-2">
                  <div className="mx-auto w-full max-w-[240px]">
                    {me && (
                      <QrCard
                        restaurantName={me.tenant.name}
                        card={card}
                        template={template}
                      />
                    )}
                  </div>
                  <p className="break-all text-center text-[11px] leading-snug text-muted">
                    {card.url}
                  </p>
                  <button
                    onClick={() => void onDownloadPng(card)}
                    disabled={pngBusy === card.key}
                    className={`${btnCls} w-full border border-line disabled:opacity-50`}
                  >
                    {pngBusy === card.key ? "Preparing…" : "⬇ Download PNG"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
