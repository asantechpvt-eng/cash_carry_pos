"use client";

// Retail Lot Recall (167, Phase 1 stock truth) —
// /retail/stock/recall?batch_id=<uuid>. One batch and every sale /
// usage of it: sales, karkhana use, transfers out, purchase
// returns, adjustments — with the total used. A voided sale's
// stock came back, so its quantity is listed but NOT counted in
// the total. Pick a product first, then its batch.
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { apiGet } from "@/lib/client";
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

interface BatchInfo {
  id: string;
  product_id: string;
  product_name: string;
  sku: string;
  base_unit: string;
  batch_no: string;
  expiry_date: string | null;
  qty_on_hand: number;
  cost_paisa: number;
  location_name: string | null;
  markdown_percent: number | null;
}

interface RecallUsage {
  kind: string;
  ref: string;
  at: string;
  qty: number;
  note: string | null;
  linkId: string | null;
}

interface RecallResponse {
  batch: BatchInfo;
  usages: RecallUsage[];
  total_used: number;
}

interface CatalogProduct {
  id: string;
  name: string;
  sku: string;
}

interface ProductBatch {
  id: string;
  batch_no: string | null;
  expiry_date: string | null;
  qty_on_hand: string | number;
}

const USAGE_LABELS: Record<string, string> = {
  sale: "Sale",
  production_use: "Used in production",
  transfer_out: "Transfer out",
  purchase_return: "Returned to supplier",
  adjustment: "Stock adjustment",
};

export default function RecallApp() {
  const searchParams = useSearchParams();
  const batchId = searchParams.get("batch_id") ?? "";
  const [data, setData] = useState<RecallResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [products, setProducts] = useState<CatalogProduct[] | null>(null);
  const [productSearch, setProductSearch] = useState("");
  const [pickedProduct, setPickedProduct] = useState<CatalogProduct | null>(null);
  const [batches, setBatches] = useState<ProductBatch[] | null>(null);

  const load = useCallback(async (id: string) => {
    try {
      const res = await apiGet<RecallResponse>(
        `/api/retail/stock/recall?batch_id=${encodeURIComponent(id)}`,
      );
      setData(res);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
      setData(null);
    }
  }, []);

  useEffect(() => {
    if (batchId) void load(batchId);
  }, [batchId, load]);

  useEffect(() => {
    apiGet<{ products: CatalogProduct[] }>("/api/retail/counter")
      .then((r) => setProducts(r.products ?? []))
      .catch(() => setProducts([]));
  }, []);

  const filteredProducts = useMemo(() => {
    if (!products || !productSearch.trim()) return [];
    const needle = productSearch.trim().toLowerCase();
    return products
      .filter(
        (p) =>
          p.name.toLowerCase().includes(needle) ||
          p.sku.toLowerCase().includes(needle),
      )
      .slice(0, 8);
  }, [products, productSearch]);

  async function pickProduct(p: CatalogProduct) {
    setPickedProduct(p);
    setProductSearch("");
    setBatches(null);
    try {
      const res = await apiGet<{ batches: ProductBatch[] }>(
        `/api/retail/products/${p.id}`,
      );
      setBatches(res.batches ?? []);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Lot recall"
        subtitle="Find every sale and usage of one batch — so a bad lot can be traced in minutes, not hours."
        back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
        tone="light"
      />
      <div className="retail-scroll space-y-4">
      <Card title="Choose a product, then its batch">
        <input
          value={productSearch}
          onChange={(e) => setProductSearch(e.target.value)}
          className={inputCls}
          placeholder="Search products by name or SKU…"
          aria-label="Search products"
        />
        {filteredProducts.length > 0 && (
          <div className="mt-2 divide-y divide-line rounded-lg border border-line">
            {filteredProducts.map((p) => (
              <button
                key={p.id}
                type="button"
                className="block w-full px-3 py-2 text-left hover:bg-white/5"
                onClick={() => void pickProduct(p)}
              >
                {p.name} <span className="text-ink3">· {p.sku}</span>
              </button>
            ))}
          </div>
        )}
        {pickedProduct && (
          <div className="mt-4">
            <p className="mb-2 text-sm font-medium text-ink2">
              Batches of {pickedProduct.name}:
            </p>
            {batches === null ? (
              <p className="text-sm text-ink2">Loading batches…</p>
            ) : batches.length === 0 ? (
              <EmptyNote>No batches for this product yet.</EmptyNote>
            ) : (
              <div className="flex flex-wrap gap-2">
                {batches.map((b) => (
                  <Link
                    key={b.id}
                    href={`/retail/stock/recall?batch_id=${b.id}`}
                    className={`rounded-lg border px-3 py-2 text-sm ${batchId === b.id ? "border-white/60 bg-white/10" : "border-line hover:bg-white/5"}`}
                  >
                    {b.batch_no ?? "NO-BATCH"} · {Number(b.qty_on_hand)} left
                    {b.expiry_date ? ` · exp ${b.expiry_date}` : ""}
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}
      </Card>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {data && (
        <Card title={`Batch ${data.batch.batch_no} — ${data.batch.product_name}`}>
          <dl className="mb-4 grid gap-2 text-sm sm:grid-cols-2">
            <div><span className="text-ink3">On hand: </span><strong>{data.batch.qty_on_hand} {data.batch.base_unit}</strong></div>
            <div><span className="text-ink3">Total used: </span><strong>{data.batch ? data.total_used : 0} {data.batch.base_unit}</strong></div>
            <div><span className="text-ink3">Expiry: </span>{data.batch.expiry_date ?? "—"}</div>
            <div><span className="text-ink3">Location: </span>{data.batch.location_name ?? "—"}</div>
          </dl>
          {data.usages.length === 0 ? (
            <EmptyNote>This batch has never been sold or used — it is all still on hand.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>When</th>
                    <th className={thCls}>What</th>
                    <th className={thCls}>Reference</th>
                    <th className={thNumCls}>Qty</th>
                    <th className={thCls}>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {data.usages.map((u, i) => (
                    <tr key={`${u.at}-${u.kind}-${i}`} className={trCls}>
                      <td className={tdCls}>{new Date(u.at).toLocaleString()}</td>
                      <td className={tdCls}>{USAGE_LABELS[u.kind] ?? u.kind}</td>
                      <td className={tdCls}>{u.ref}</td>
                      <td className={tdNumCls}>{u.qty}</td>
                      <td className={tdCls}>{u.note ?? "—"}</td>
                    </tr>
                  ))}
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
