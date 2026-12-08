"use client";

// Retail Movement History (167, Phase 1 stock truth) —
// /retail/stock/movement?product_id=<uuid>. Every stock movement
// for one product, newest first: GRN receipts (a PO receipt is
// labelled with its PO number), sales, voided sales (stock
// returned), adjustments, transfers in/out, purchase returns,
// karkhana use + production. Quantities are signed (+ in, − out).
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiGet } from "@/lib/client";
import {
  RETAIL_BRANCH_CHANGED_EVENT,
  readStoredRetailBranch,
} from "@/lib/retail-branch-selection";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../../components/ui";
import { MOVEMENT_KIND_LABELS, RETURN_MOVEMENT_KINDS } from "@/lib/retail-stock";
import {
  FilterDateRange,
  FilterPicker,
  FilterSelect,
  PremiumFilterBar,
  karachiToday,
  useRetailProductSearch,
  type PickerOption,
} from "../../components/PremiumFilterBar";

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
  product: {
    id: string;
    name: string;
    sku: string;
    base_unit: string;
    // Present on-hand right now (SUM of batch qty_on_hand) — the
    // same number the Stock screen shows for this product.
    current_stock: number;
  };
  movements: MovementRow[];
}

export default function MovementApp() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const productId = searchParams.get("product_id") ?? "";
  const [data, setData] = useState<MovementResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const productSearch = useRetailProductSearch();
  // Premium filters (owner Dec 7): specific item (the picker),
  // date range and movement kind — all on one bar. The range
  // defaults to all time so no movement is ever hidden; narrowing
  // it filters the rows already loaded, on screen.
  const [range, setRange] = useState({ from: "2000-01-01", to: karachiToday() });
  const [kind, setKind] = useState("all");
  // Movement tabs (owner Dec 7, 2026): "All movements" and "Return
  // movement" — returns only (sale returns, voided sales, purchase
  // returns). The date + item filters above apply to both tabs.
  const [tab, setTab] = useState<"all" | "returns">("all");
  // No-bakery sweep (Dec 7 2026): "production" movements exist
  // only for bakery tenants — a retail subtitle must not name them.
  // Unresolved → retail wording (fail closed).
  const [businessType, setBusinessType] = useState<string | null>(null);

  useEffect(() => {
    apiGet<{ businessType?: string }>("/api/me")
      .then((d) => {
        if (d?.businessType) setBusinessType(d.businessType);
      })
      .catch(() => {});
  }, []);

  // Branch (Dec 8, 2026 — Branch Switcher): the header switcher
  // owns the selection; this screen follows it via the URL (?branch=,
  // which the switcher keeps in sync), the stored value, or the
  // broadcast event. "" = server decides (cashier: own branch;
  // head office: all) until the switcher resolves.
  const urlBranch = searchParams.get("branch");
  const [branchOverride, setBranchOverride] = useState<string | null>(null);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranchOverride(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () =>
      window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);
  const branch = branchOverride ?? urlBranch ?? readStoredRetailBranch() ?? "";

  const load = useCallback(async (id: string) => {
    try {
      const query =
        branch !== "" && branch !== "all"
          ? `&branch=${encodeURIComponent(branch)}`
          : "";
      const res = await apiGet<MovementResponse>(
        `/api/retail/stock/movement?product_id=${encodeURIComponent(id)}${query}`,
      );
      setData(res);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
      setData(null);
    }
  }, [branch]);

  useEffect(() => {
    if (productId) void load(productId);
  }, [productId, load]);

  const picked: PickerOption | null = data
    ? { id: data.product.id, label: data.product.name, sub: data.product.sku }
    : null;
  const kinds = useMemo(
    () => Array.from(new Set((data?.movements ?? []).map((m) => m.kind))),
    [data],
  );
  // Kinds offered in the dropdown follow the active tab: the
  // Returns tab only offers return kinds.
  const kindOptions = useMemo(
    () =>
      tab === "returns"
        ? kinds.filter((k) =>
            (RETURN_MOVEMENT_KINDS as string[]).includes(k),
          )
        : kinds,
    [kinds, tab],
  );
  const returnCount = useMemo(
    () =>
      (data?.movements ?? []).filter((m) =>
        (RETURN_MOVEMENT_KINDS as string[]).includes(m.kind),
      ).length,
    [data],
  );
  const visible = useMemo(
    () =>
      (data?.movements ?? []).filter((m) => {
        if (
          tab === "returns" &&
          !(RETURN_MOVEMENT_KINDS as string[]).includes(m.kind)
        )
          return false;
        const day = String(m.at).slice(0, 10);
        if (day < range.from || day > range.to) return false;
        if (kind !== "all" && m.kind !== kind) return false;
        return true;
      }),
    [data, range, kind, tab],
  );

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Movement history"
        subtitle={
          businessType === "bakery" || businessType === "department_store"
            ? "Every stock movement for one product — receipts, sales, voids, adjustments, transfers, returns and production."
            : "Every stock movement for one product — receipts, sales, voids, adjustments, transfers and returns."
        }
        back={{ href: "/retail/stock", label: "Stock" }}
        tone="light"
      />
      <div className="retail-scroll space-y-4">
      <PremiumFilterBar
        title="Filter movements"
        hasActiveFilters={picked !== null || kind !== "all" || range.from !== "2000-01-01"}
        onClear={() => {
          setKind("all");
          setRange({ from: "2000-01-01", to: karachiToday() });
          router.push("/retail/stock/movement");
        }}
        resultText={data ? `${visible.length} of ${data.movements.length} movements` : undefined}
        activeChips={[
          ...(picked ? [{ key: "item", label: `Item: ${picked.label}`, onRemove: () => router.push("/retail/stock/movement") }] : []),
          ...(kind !== "all"
            ? [{ key: "kind", label: `Kind: ${MOVEMENT_KIND_LABELS[kind as keyof typeof MOVEMENT_KIND_LABELS] ?? kind}`, onRemove: () => setKind("all") }]
            : []),
        ]}
      >
        <FilterPicker
          label="Item"
          placeholder="Type code, name or SKU — or press F1"
          options={null} searchOptions={productSearch}
          value={picked}
          onPick={(p) => router.push(`/retail/stock/movement?product_id=${p.id}`)}
          onClear={() => router.push("/retail/stock/movement")}
          f1Opens
        />
        <FilterDateRange range={range} onChange={setRange} />
        {kindOptions.length > 0 && (
          <FilterSelect
            label="Movement kind"
            value={kind}
            onChange={setKind}
            options={[
              { value: "all", label: tab === "returns" ? "All return kinds" : "All kinds" },
              ...kindOptions.map((k) => ({
                value: k,
                label: MOVEMENT_KIND_LABELS[k as keyof typeof MOVEMENT_KIND_LABELS] ?? k,
              })),
            ]}
          />
        )}
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {!data && !error && (
        <Card title="Movement history">
          <EmptyNote>Choose a product above to see its movements.</EmptyNote>
        </Card>
      )}
      {data && (
        <>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filter movements by type">
            <button
              type="button"
              onClick={() => setTab("all")}
              aria-pressed={tab === "all"}
              className={`rounded-full px-3 py-1.5 text-[13px] font-semibold transition ${
                tab === "all"
                  ? "bg-grad-primary text-white"
                  : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
              }`}
            >
              All movements ({data.movements.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setTab("returns");
                if (kind !== "all" && !(RETURN_MOVEMENT_KINDS as string[]).includes(kind)) {
                  setKind("all");
                }
              }}
              aria-pressed={tab === "returns"}
              className={`rounded-full px-3 py-1.5 text-[13px] font-semibold transition ${
                tab === "returns"
                  ? "bg-grad-primary text-white"
                  : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
              }`}
            >
              Return movement ({returnCount})
            </button>
          </div>
          <Card
            title={`${data.product.name} — ${data.product.sku}`}
            action={
              <span className="rounded-full bg-grad-primary px-3 py-1.5 text-[13px] font-semibold text-white">
                Current stock: {data.product.current_stock} {data.product.base_unit}
              </span>
            }
          >
          {visible.length === 0 ? (
            <EmptyNote>
              {tab === "returns"
                ? "No return movements match these filters."
                : "No movements match these filters."}
            </EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>When</th>
                    <th className={thCls}>What</th>
                    <th className={thCls}>Reference</th>
                    <th className={thNumCls}>Qty</th>
                    <th className={thNumCls}>Current stock</th>
                    <th className={thCls}>Batch</th>
                    <th className={thCls}>Where</th>
                    <th className={thCls}>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((m, i) => (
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
                      <td className={tdNumCls}>
                        {data.product.current_stock} {data.product.base_unit}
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
        </>
      )}
      </div>
    </div>
  );
}
