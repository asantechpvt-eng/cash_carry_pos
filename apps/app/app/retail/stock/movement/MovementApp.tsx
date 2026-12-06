"use client";

// Retail Movement History (167, Phase 1 stock truth) —
// /retail/stock/movement?product_id=<uuid>. Every stock movement
// for one product, newest first: GRN receipts (a PO receipt is
// labelled with its PO number), sales, voided sales (stock
// returned), adjustments, transfers in/out, purchase returns,
// karkhana use + production. Quantities are signed (+ in, − out).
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
import { MOVEMENT_KIND_LABELS } from "@/lib/retail-stock";

interface MovementRow {
  kind: string;
  ref: string;
  at: string;
  qtyDelta: number;
  batchNo: string | null;
  locationName: string | null;
  note: string | null;
  linkId: string | null;
  linkKind: string | null;
}

interface MovementResponse {
  product: { id: string; name: string; sku: string; base_unit: string };
  movements: MovementRow[];
}

interface CatalogProduct {
  id: string;
  name: string;
  sku: string;
}

export default function MovementApp() {
  const searchParams = useSearchParams();
  const productId = searchParams.get("product_id") ?? "";
  const [data, setData] = useState<MovementResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [products, setProducts] = useState<CatalogProduct[] | null>(null);
  const [productSearch, setProductSearch] = useState("");

  const load = useCallback(async (id: string) => {
    try {
      const res = await apiGet<MovementResponse>(
        `/api/retail/stock/movement?product_id=${encodeURIComponent(id)}`,
      );
      setData(res);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
      setData(null);
    }
  }, []);

  useEffect(() => {
    if (productId) void load(productId);
  }, [productId, load]);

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

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Movement history"
        subtitle="Every stock movement for one product — receipts, sales, voids, adjustments, transfers, returns and production."
        back={{ href: "/retail/stock", label: "Stock" }}
        tone="light"
      />
      <div className="retail-scroll space-y-4">
      <Card title="Choose a product">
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
              <Link
                key={p.id}
                href={`/retail/stock/movement?product_id=${p.id}`}
                className="block px-3 py-2 hover:bg-white/5"
              >
                {p.name} <span className="text-ink3">· {p.sku}</span>
              </Link>
            ))}
          </div>
        )}
      </Card>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {data && (
        <Card title={`${data.product.name} — ${data.product.sku}`}>
          {data.movements.length === 0 ? (
            <EmptyNote>No movements recorded for this product yet.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>When</th>
                    <th className={thCls}>What</th>
                    <th className={thCls}>Reference</th>
                    <th className={thNumCls}>Qty</th>
                    <th className={thCls}>Batch</th>
                    <th className={thCls}>Where</th>
                    <th className={thCls}>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {data.movements.map((m, i) => (
                    <tr key={`${m.at}-${m.kind}-${i}`} className={trCls}>
                      <td className={tdCls}>{new Date(m.at).toLocaleString()}</td>
                      <td className={tdCls}>
                        {MOVEMENT_KIND_LABELS[m.kind as keyof typeof MOVEMENT_KIND_LABELS] ?? m.kind}
                      </td>
                      <td className={tdCls}>{m.ref}</td>
                      <td className={tdNumCls}>
                        <strong className={m.qtyDelta < 0 ? "text-red-300" : "text-green-300"}>
                          {m.qtyDelta > 0 ? `+${m.qtyDelta}` : m.qtyDelta} {data.product.base_unit}
                        </strong>
                      </td>
                      <td className={tdCls}>{m.batchNo ?? "—"}</td>
                      <td className={tdCls}>{m.locationName ?? "—"}</td>
                      <td className={tdCls}>{m.note ?? "—"}</td>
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
