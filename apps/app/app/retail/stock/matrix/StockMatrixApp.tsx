"use client";

// Retail Stock Matrix (167, Phase 1 stock truth) —
// /retail/stock/matrix. Stock per product per location (Main Store
// + every active location: Karkhana, branches, godowns) in one
// view, with a total per product and the nearest expiry. Products
// with no batches anywhere do not appear — the matrix is a stock
// map, not a catalog.
import { useCallback, useEffect, useState } from "react";
import { matchesRetailProductSearch } from "@/lib/retail-product-search";
import Link from "next/link";
import { apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../../components/ui";

interface MatrixLocation {
  id: string | null;
  name: string;
}

interface MatrixRow {
  product_id: string;
  name: string;
  sku: string;
  base_unit: string;
  by_location: Record<string, number>;
  total_qty: number;
  batch_count: number;
  nearest_expiry: string | null;
}

export default function StockMatrixApp() {
  const [locations, setLocations] = useState<MatrixLocation[] | null>(null);
  const [rows, setRows] = useState<MatrixRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  // No-bakery sweep (Dec 7 2026): the subtitle names Karkhana — a
  // bakery location a retail tenant never has. Unresolved → retail
  // wording (fail closed).
  const [businessType, setBusinessType] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiGet<{ locations: MatrixLocation[]; rows: MatrixRow[] }>(
        "/api/retail/stock/matrix",
      );
      setLocations(res.locations);
      setRows(res.rows);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    apiGet<{ businessType?: string }>("/api/me")
      .then((d) => {
        if (d?.businessType) setBusinessType(d.businessType);
      })
      .catch(() => {});
  }, [load]);

  // Header refresh button: re-fetch the stock matrix in place.
  useRetailRefresh(() => load());

  const filtered =
    rows?.filter((r) => {
      if (!q.trim()) return true;
      const needle = q.trim().toLowerCase();
      return matchesRetailProductSearch(r, needle);
    }) ?? null;

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Stock by location"
        subtitle={
          businessType === "bakery" || businessType === "department_store"
            ? "How much of each product sits where — Main Store, Production, branches and warehouses — in one view."
            : "How much of each product sits where — Main Store, branches and warehouses — in one view."
        }
        back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
        tone="light"
      />
      <div className="retail-scroll space-y-4">
      <Card title="Stock matrix">
        <div className="mb-4">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className={inputCls}
            placeholder="Search products…"
            aria-label="Search products"
          />
        </div>
        <ErrorBox error={error} onDismiss={() => setError(null)} />
        {rows === null || locations === null ? (
          <p className="text-sm text-ink2">Loading…</p>
        ) : filtered !== null && filtered.length === 0 ? (
          <EmptyNote>No stock anywhere yet — receive a GRN or a purchase order to fill the shelves.</EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Product</th>
                  {locations.map((l) => (
                    <th key={l.id ?? "main"} className={thNumCls}>{l.name}</th>
                  ))}
                  <th className={thNumCls}>Total</th>
                  <th className={thCls}>Nearest expiry</th>
                </tr>
              </thead>
              <tbody>
                {(filtered ?? []).map((r) => (
                  <tr key={r.product_id} className={trCls}>
                    <td className={tdCls}>
                      <Link href={`/retail/stock/movement?product_id=${r.product_id}`} className="underline">
                        {r.name}
                      </Link>{" "}
                      <span className="text-ink3">· {r.sku}</span>
                    </td>
                    {locations.map((l) => {
                      const key = l.id ?? "main";
                      const qty = r.by_location[key] ?? 0;
                      return (
                        <td key={key} className={tdNumCls}>
                          {qty === 0 ? "—" : `${qty} ${r.base_unit}`}
                        </td>
                      );
                    })}
                    <td className={tdNumCls}>
                      <strong>{r.total_qty} {r.base_unit}</strong>
                    </td>
                    <td className={tdCls}>{r.nearest_expiry ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-ink3">
          Tap a product name to see its full movement history — every receipt, sale, transfer and adjustment.
        </p>
      </Card>
      </div>
    </div>
  );
}
