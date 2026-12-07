"use client";

// Retail Movement History (167, Phase 1 stock truth) —
// /retail/stock/movement?product_id=<uuid>. Every stock movement
// for one product, newest first: GRN receipts (a PO receipt is
// labelled with its PO number), sales, voided sales (stock
// returned), adjustments, transfers in/out, purchase returns,
// karkhana use + production. Quantities are signed (+ in, − out).
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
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
import {
  ADJUSTMENT_MOVEMENT_KINDS,
  MOVEMENT_KIND_LABELS,
  PRODUCTION_MOVEMENT_KINDS,
  PRODUCTION_USE_MOVEMENT_KINDS,
  PURCHASE_MOVEMENT_KINDS,
  PURCHASE_RETURN_MOVEMENT_KINDS,
  RETURN_MOVEMENT_KINDS,
  SALE_MOVEMENT_KINDS,
  SALE_RETURN_MOVEMENT_KINDS,
  TRANSFER_IN_MOVEMENT_KINDS,
  TRANSFER_OUT_MOVEMENT_KINDS,
  VOIDED_SALE_MOVEMENT_KINDS,
} from "@/lib/retail-stock";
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
  // Movement tabs (owner Dec 7 + Dec 8, 2026): one tab per
  // movement kind — "All movements", "Sale" (order-punch sales
  // only), "Purchase" (GRN receipts only), "Purchase Return"
  // (goods sent back to the supplier only), "Sale Return",
  // "Voided Sales", "Adjustments", "Transfer In", "Transfer Out",
  // "Production Use" (stock consumed in karkhana), "Production"
  // (finished goods produced) and "Return movement" (returns
  // only: sale returns, voided sales, purchase returns). Zero
  // counts stay visible — no tab is ever hidden. The date +
  // item filters above apply to every tab.
  type MovementTab =
    | "all"
    | "sale"
    | "purchase"
    | "purchase_return"
    | "sale_return"
    | "sale_void"
    | "adjustment"
    | "transfer_in"
    | "transfer_out"
    | "production_use"
    | "production"
    | "returns";
  const TAB_KINDS: Record<MovementTab, string[] | null> = {
    all: null,
    sale: SALE_MOVEMENT_KINDS as string[],
    purchase: PURCHASE_MOVEMENT_KINDS as string[],
    purchase_return: PURCHASE_RETURN_MOVEMENT_KINDS as string[],
    sale_return: SALE_RETURN_MOVEMENT_KINDS as string[],
    sale_void: VOIDED_SALE_MOVEMENT_KINDS as string[],
    adjustment: ADJUSTMENT_MOVEMENT_KINDS as string[],
    transfer_in: TRANSFER_IN_MOVEMENT_KINDS as string[],
    transfer_out: TRANSFER_OUT_MOVEMENT_KINDS as string[],
    production_use: PRODUCTION_USE_MOVEMENT_KINDS as string[],
    production: PRODUCTION_MOVEMENT_KINDS as string[],
    returns: RETURN_MOVEMENT_KINDS as string[],
  };
  const TAB_ALL_KINDS_LABEL: Record<MovementTab, string> = {
    all: "All kinds",
    sale: "All sale kinds",
    purchase: "All purchase kinds",
    purchase_return: "All purchase return kinds",
    sale_return: "All sale return kinds",
    sale_void: "All voided sale kinds",
    adjustment: "All adjustment kinds",
    transfer_in: "All transfer in kinds",
    transfer_out: "All transfer out kinds",
    production_use: "All production use kinds",
    production: "All production kinds",
    returns: "All return kinds",
  };
  const TAB_EMPTY_NOTE: Record<MovementTab, string> = {
    all: "No movements match these filters.",
    sale: "No sale movements match these filters.",
    purchase: "No purchase movements match these filters.",
    purchase_return: "No purchase return movements match these filters.",
    sale_return: "No sale return movements match these filters.",
    sale_void: "No voided sale movements match these filters.",
    adjustment: "No adjustment movements match these filters.",
    transfer_in: "No transfer in movements match these filters.",
    transfer_out: "No transfer out movements match these filters.",
    production_use: "No production use movements match these filters.",
    production: "No production movements match these filters.",
    returns: "No return movements match these filters.",
  };
  const [tab, setTab] = useState<MovementTab>("all");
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
  // Kinds offered in the dropdown follow the active tab: each tab
  // only offers its own kinds.
  const kindOptions = useMemo(
    () =>
      TAB_KINDS[tab]
        ? kinds.filter((k) => (TAB_KINDS[tab] as string[]).includes(k))
        : kinds,
    [kinds, tab],
  );
  const tabCounts = useMemo(() => {
    const counts: Record<MovementTab, number> = {
      all: 0,
      sale: 0,
      purchase: 0,
      purchase_return: 0,
      sale_return: 0,
      sale_void: 0,
      adjustment: 0,
      transfer_in: 0,
      transfer_out: 0,
      production_use: 0,
      production: 0,
      returns: 0,
    };
    for (const m of data?.movements ?? []) {
      counts.all += 1;
      (Object.keys(TAB_KINDS) as MovementTab[]).forEach((t) => {
        if (t !== "all" && (TAB_KINDS[t] as string[]).includes(m.kind)) {
          counts[t] += 1;
        }
      });
    }
    return counts;
  }, [data]);
  const visible = useMemo(
    () =>
      (data?.movements ?? []).filter((m) => {
        const tabKinds = TAB_KINDS[tab];
        if (tabKinds && !tabKinds.includes(m.kind)) return false;
        const day = String(m.at).slice(0, 10);
        if (day < range.from || day > range.to) return false;
        if (kind !== "all" && m.kind !== kind) return false;
        return true;
      }),
    [data, range, kind, tab],
  );

  return (
    <div className="retail-neat retail-fit space-y-4">
      {/* Back to Stock (owner Dec 8, 2026 — the PageHeader back
          arrow on the banner is a bare "←" with no text, so the
          owner could not see any way back to Stock: this screen
          carries its own clear labeled link instead). */}
      <Link
        href="/retail/stock"
        aria-label="Back to Stock"
        className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-inset/40 px-4 text-sm font-semibold text-ink2 transition hover:border-emerald-500/50 hover:text-ink"
      >
        ← Stock
      </Link>
      <PageHeader
        title="Movement history"
        subtitle={
          businessType === "bakery" || businessType === "department_store"
            ? "Every stock movement for one product — receipts, sales, voids, adjustments, transfers, returns and production."
            : "Every stock movement for one product — receipts, sales, voids, adjustments, transfers and returns."
        }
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
              { value: "all", label: TAB_ALL_KINDS_LABEL[tab] },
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
            {(
              [
                ["all", "All movements"],
                ["sale", "Sale"],
                ["purchase", "Purchase"],
                ["purchase_return", "Purchase Return"],
                ["sale_return", "Sale Return"],
                ["sale_void", "Voided Sales"],
                ["adjustment", "Adjustments"],
                ["transfer_in", "Transfer In"],
                ["transfer_out", "Transfer Out"],
                ["production_use", "Production Use"],
                ["production", "Production"],
                ["returns", "Return movement"],
              ] as [MovementTab, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setTab(key);
                  const tabKinds = TAB_KINDS[key];
                  if (
                    kind !== "all" &&
                    tabKinds &&
                    !tabKinds.includes(kind)
                  ) {
                    setKind("all");
                  }
                }}
                aria-pressed={tab === key}
                className={`rounded-full px-3 py-1.5 text-[13px] font-semibold transition ${
                  tab === key
                    ? "bg-grad-primary text-white"
                    : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
                }`}
              >
                {label} ({tabCounts[key]})
              </button>
            ))}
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
            <EmptyNote>{TAB_EMPTY_NOTE[tab]}</EmptyNote>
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
