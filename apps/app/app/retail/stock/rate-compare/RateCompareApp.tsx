"use client";

// Supplier rate compare (owner Dec 8, 2026) —
// /retail/stock/rate-compare?product_id=<uuid>. One item's purchase
// rates from every supplier it was bought from, side by side,
// cheapest first. Rates come from POSTED GRNs only (a merely
// received or draft note is not a real purchase rate).
import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import type { RateCompareResult } from "@/lib/retail-rate-compare";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  Pill,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../../components/ui";
import {
  FilterPicker,
  PremiumFilterBar,
  useRetailProductSearch,
  type PickerOption,
} from "../../components/PremiumFilterBar";

function signedPaisa(paisa: number): string {
  return paisa === 0 ? "Rs 0" : `${paisa > 0 ? "+" : "−"}${formatPaisa(Math.abs(paisa))}`;
}

export default function RateCompareApp() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const productId = searchParams.get("product_id") ?? "";
  const [data, setData] = useState<RateCompareResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const productSearch = useRetailProductSearch();

  const load = useCallback(async (id: string) => {
    setLoading(true);
    try {
      const res = await apiGet<RateCompareResult>(
        `/api/retail/rate-compare?product_id=${encodeURIComponent(id)}`,
      );
      setData(res);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (productId) void load(productId);
  }, [productId, load]);

  const picked: PickerOption | null = data
    ? { id: data.product.id, label: data.product.name, sub: data.product.sku }
    : null;

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Compare supplier rates"
        subtitle="One item's purchase rates from every supplier it was bought from — cheapest first. Rates come from posted GRNs only."
        back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
        tone="light"
      />
      <div className="retail-scroll space-y-4">
        <PremiumFilterBar
          title="Pick an item"
          hasActiveFilters={picked !== null}
          onClear={() => router.push("/retail/stock/rate-compare")}
          resultText={
            data
              ? `${data.rates.length} supplier${data.rates.length === 1 ? "" : "s"}`
              : undefined
          }
          activeChips={
            picked
              ? [
                  {
                    key: "item",
                    label: `Item: ${picked.label}`,
                    onRemove: () => router.push("/retail/stock/rate-compare"),
                  },
                ]
              : []
          }
        >
          <FilterPicker
            label="Item"
            placeholder="Type code, name or SKU — or press F1"
            options={null} searchOptions={productSearch}
            value={picked}
            onPick={(p) => router.push(`/retail/stock/rate-compare?product_id=${p.id}`)}
            onClear={() => router.push("/retail/stock/rate-compare")}
            f1Opens
          />
        </PremiumFilterBar>
        <ErrorBox error={error} onDismiss={() => setError(null)} />
        {!data && !error && (
          <Card title="Supplier rates">
            <EmptyNote>
              Choose a product above to see its rates from every supplier.
            </EmptyNote>
          </Card>
        )}
        {loading && !data && <p className="text-sm text-muted">Loading rates…</p>}
        {data && (
          <Card title={`${data.product.name} — ${data.product.sku}`}>
            <div className="mb-4 flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <span className="text-muted">
                Standing cost:{" "}
                <span className="font-semibold text-ink">
                  {formatPaisa(data.product.cost_paisa)}
                </span>
              </span>
              <span className="text-muted">
                Retail price:{" "}
                <span className="font-semibold text-ink">
                  {formatPaisa(data.product.retail_price_paisa)}
                </span>
              </span>
              {data.product.barcode && (
                <span className="text-muted">
                  Barcode: <span className="font-semibold text-ink">{data.product.barcode}</span>
                </span>
              )}
            </div>
            {data.rates.length === 0 ? (
              <EmptyNote>
                No posted purchases from any supplier yet for this item — buy
                it on a GRN and post the note, and its rates will appear here.
              </EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Supplier</th>
                      <th className={thNumCls}>Last cost</th>
                      <th className={thNumCls}>Lowest cost</th>
                      <th className={thNumCls}>vs standing cost</th>
                      <th className={thCls}>Last purchase</th>
                      <th className={thNumCls}>Last qty</th>
                      <th className={thCls}>Last GRN</th>
                      <th className={thNumCls}>Purchases</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rates.map((r) => {
                      const diff = r.last_cost_paisa - data.product.cost_paisa;
                      return (
                        <tr
                          key={r.supplier_id}
                          className={`border-t border-line ${trCls} ${
                            r.cheapest ? "bg-emerald-500/10" : ""
                          }`}
                        >
                          <td className={tdCls}>
                            <span className="font-medium text-ink">{r.supplier_name}</span>{" "}
                            {r.cheapest && <Pill tone="green">Cheapest</Pill>}
                          </td>
                          <td className={tdNumCls}>{formatPaisa(r.last_cost_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(r.lowest_cost_paisa)}</td>
                          <td
                            className={`${tdNumCls} ${
                              diff < 0
                                ? "font-semibold text-emerald-300"
                                : diff > 0
                                  ? "font-semibold text-red-300"
                                  : ""
                            }`}
                          >
                            {signedPaisa(diff)}
                          </td>
                          <td className={tdCls}>{r.last_date}</td>
                          <td className={tdNumCls}>{r.last_qty}</td>
                          <td className={tdCls}>{r.last_grn_no}</td>
                          <td className={tdNumCls}>{r.purchases}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
