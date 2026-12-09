"use client";

// Retail Purchase Suggestions (167, Phase 1 stock truth) —
// /retail/purchase-suggestions. The buy list: products the sales
// math says to buy, plus products sitting at/below their own
// reorder point — grouped by last supplier, so one tap raises one
// purchase order per supplier with the last paid cost carried over
// as the starting price. Empty when the tenant switched reorder
// suggestions OFF in Stock Settings.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { formatPaisa } from "@/lib/money";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  btnCls,
  btnGhostCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface Suggestion {
  product_id: string;
  sku: string;
  name: string;
  base_unit: string;
  stock_qty: number;
  avg_daily_sales: number;
  days_of_stock_left: number | null;
  suggested_reorder_qty: number;
  lowStockAlert: number | null;
  shelfLifeDays: number | null;
  lastSupplierId: string | null;
  lastSupplierName: string | null;
  lastCostPaisa: number | null;
  reason: string;
  estimatedCostPaisa: number;
}

interface SupplierGroup {
  supplierId: string | null;
  supplierName: string;
  suggestions: Suggestion[];
  estimatedCostPaisa: number;
}

interface SuggestionsResponse {
  settings: { reorder_enabled: boolean; reorder_lead_days: number };
  suggestions: Suggestion[];
  by_supplier: SupplierGroup[];
}

export default function PurchaseSuggestionsApp() {
  const [data, setData] = useState<SuggestionsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyGroup, setBusyGroup] = useState<string | null>(null);
  const [raised, setRaised] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const res = await apiGet<SuggestionsResponse>("/api/retail/purchase-suggestions");
      setData(res);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch suggestions in place.
  useRetailRefresh(() => load());

  async function raisePo(group: SupplierGroup) {
    const key = group.supplierId ?? `name:${group.supplierName}`;
    setBusyGroup(key);
    setError(null);
    try {
      const res = await apiPost<{ purchase_order: { id: string; po_no: string } }>(
        "/api/retail/purchase-orders",
        {
          supplierId: group.supplierId,
          supplierName: group.supplierName,
          items: group.suggestions.map((s) => ({
            productId: s.product_id,
            qty: s.suggested_reorder_qty,
            costPaisa: s.lastCostPaisa ?? 0,
            // Draft only — the owner checks the date on the order
            // before it is placed: shelf life when the product has
            // one, otherwise 30 days.
            expiryDate: new Date(Date.now() + (s.shelfLifeDays ?? 30) * 86_400_000).toISOString().slice(0, 10),
          })),
        },
      );
      setRaised((prev) => ({ ...prev, [key]: res.purchase_order.po_no }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyGroup(null);
    }
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="What to buy"
        subtitle="Purchase suggestions from your sales and stock — what is running low, how much to order, and from whom. One tap raises a purchase order per supplier."
        back={{ href: "/retail/purchases", label: "Goods Received Note", iconOnly: true }}
        tone="light"
        actions={
          <Link href="/retail/settings" className={btnGhostCls}>
            Reorder settings
          </Link>
        }
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {data === null ? (
        <p className="text-sm text-ink2">Loading…</p>
      ) : !data.settings.reorder_enabled ? (
        <Card title="Suggestions are off">
          <EmptyNote>
            Purchase suggestions are switched off in Stock Settings. Turn “Reorder suggestions” on to see what to buy.
          </EmptyNote>
        </Card>
      ) : data.suggestions.length === 0 ? (
        <Card title="Nothing to buy">
          <EmptyNote>
            Stock looks healthy — nothing is selling faster than its stock on hand, and no product is at its reorder point.
            Suggestions use the last {data.settings.reorder_lead_days} days of sales.
          </EmptyNote>
        </Card>
      ) : (
        data.by_supplier.map((group) => {
          const key = group.supplierId ?? `name:${group.supplierName}`;
          const poNo = raised[key];
          return (
            <Card
              key={key}
              title={`${group.supplierName} — ${formatPaisa(group.estimatedCostPaisa)}`}
              action={
                poNo ? (
                  <Link href="/retail/purchase-orders" className={btnGhostCls}>
                    Order {poNo} raised →
                  </Link>
                ) : (
                  <button
                    type="button"
                    className={btnCls}
                    disabled={busyGroup === key}
                    onClick={() => void raisePo(group)}
                  >
                    {busyGroup === key ? "Raising…" : `Raise order (${group.suggestions.length} items)`}
                  </button>
                )
              }
            >
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Product</th>
                      <th className={thNumCls}>In stock</th>
                      <th className={thNumCls}>Selling / day</th>
                      <th className={thNumCls}>Days left</th>
                      <th className={thNumCls}>Buy</th>
                      <th className={thNumCls}>Est. cost</th>
                      <th className={thCls}>Why</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.suggestions.map((s) => (
                      <tr key={s.product_id} className={trCls}>
                        <td className={tdCls}>
                          {s.name} <span className="text-ink3">· {s.sku}</span>
                        </td>
                        <td className={tdNumCls}>{s.stock_qty} {s.base_unit}</td>
                        <td className={tdNumCls}>{s.avg_daily_sales}</td>
                        <td className={tdNumCls}>{s.days_of_stock_left === null ? "—" : s.days_of_stock_left}</td>
                        <td className={tdNumCls}>
                          {s.suggested_reorder_qty} {s.base_unit}
                        </td>
                        <td className={tdNumCls}>{formatPaisa(s.estimatedCostPaisa)}</td>
                        <td className={tdCls}>{s.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          );
        })
      )}
      </div>
    </div>
  );
}
