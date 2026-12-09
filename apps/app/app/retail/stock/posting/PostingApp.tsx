"use client";

// Goods Receipts Posting (180, Candela final, audit §4 #48) —
// /retail/stock/posting. The second step of the GRN flow: a GRN
// that is RECEIVED (the delivery is recorded) but not yet POSTED
// is listed here, and posting it is what adds the stock and moves
// the supplier payable. Posting is idempotent — a posted GRN
// leaves this list and a retry is refused server-side, so stock
// can never be doubled.
//
// Location picker: shown for bakery / department_store tenants
// only (the same /api/me businessType check as OpeningStockApp) —
// posting needs the receiving location there, and the server
// enforces it. Plain retail posts into the main store with no
// picker, exactly as receive did before the split.

import { useEffect, useState } from "react";
import Link from "next/link";
import { apiGet, apiPost } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  Pill,
  btnCls,
  btnGhostCls,
  selectCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../../components/ui";

interface GrnRow {
  id: string;
  grn_no: string;
  supplier_name: string;
  status: string;
  total_cost_paisa: number;
  grand_total_paisa: number;
  due_date: string | null;
  received_at: string | null;
  item_count: number;
  created_at: string;
}

interface LocationRow {
  id: string;
  name: string;
  branch_name: string | null;
  is_active: boolean;
}

export default function PostingApp() {
  const [grns, setGrns] = useState<GrnRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [postingId, setPostingId] = useState<string | null>(null);
  const [posted, setPosted] = useState<{ id: string; grn_no: string } | null>(null);
  const [branchScoped, setBranchScoped] = useState(false);
  const [locations, setLocations] = useState<LocationRow[]>([]);
  const [locationId, setLocationId] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{ grns: GrnRow[] }>("/api/retail/grns");
        if (live) setGrns(res.grns ?? []);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
      try {
        const me = await apiGet<{ businessType?: string }>("/api/me");
        // Retail is branch-scoped too since Dec 8, 2026 (Branch
        // Switcher) — the server refuses a location-free post for
        // retail, so the picker must show there as well.
        const scoped =
          me.businessType === "bakery" ||
          me.businessType === "department_store" ||
          me.businessType === "retail";
        if (!live) return;
        setBranchScoped(scoped);
        if (scoped) {
          const locs = await apiGet<{ locations: LocationRow[] }>("/api/retail/locations");
          const active = (locs.locations ?? []).filter((l) => l.is_active);
          if (live) {
            setLocations(active);
            if (active.length > 0) setLocationId(active[0].id);
          }
        }
      } catch {
        /* location picker stays hidden — the API enforces the rule */
      }
    })();
    return () => {
      live = false;
    };
  }, [reloadKey]);

  const unposted = grns.filter((g) => g.status === "received");

  async function postGrn(id: string) {
    setPostingId(id);
    setError(null);
    setPosted(null);
    try {
      const res = await apiPost<{ grn: { grn_no: string } }>(
        `/api/retail/grns/${id}/post`,
        branchScoped ? { locationId: locationId || null } : {},
      );
      setPosted({ id, grn_no: res.grn.grn_no });
      setReloadKey((k) => k + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPostingId(null);
    }
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Goods Receipts Posting"
        subtitle="Received GRNs waiting to be posted. Posting adds the stock to the shelves and moves the supplier payable — a GRN posts once, never twice."
        back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {posted && (
        <Card title="Posted">
          <p className="text-sm">
            <strong className="text-ink">{posted.grn_no}</strong> is posted — the stock is now on hand
            and the supplier payable includes it.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link href={`/retail/stock/label-templates?grn=${posted.id}`} className={btnCls}>Print Labels</Link>
            <Link href="/retail/stock" className={btnGhostCls}>Back to Stock</Link>
          </div>
        </Card>
      )}
      {branchScoped && locations.length > 0 && (
        <Card title="Receiving location">
          <label className="text-sm text-muted">
            Post received GRNs into this location
            <select className={selectCls} value={locationId} onChange={(e) => setLocationId(e.target.value)} aria-label="Receiving location">
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}{l.branch_name ? ` · ${l.branch_name}` : ""}
                </option>
              ))}
            </select>
          </label>
          <p className="mt-2 text-xs text-muted">Stock lands in this location only — a post into one branch never tops up another branch&apos;s stock.</p>
        </Card>
      )}
      <Card title={`Received — awaiting posting [${unposted.length}]`}>
        {unposted.length === 0 ? (
          <EmptyNote>
            Nothing to post. GRNs appear here once they are received — record a delivery from the
            receive wizard or a held GRN on the Stock screen, then post it here.
          </EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>GRN</th>
                  <th className={thCls}>Supplier</th>
                  <th className={thCls}>Status</th>
                  <th className={thNumCls}>Items</th>
                  <th className={thNumCls}>Grand Total</th>
                  <th className={thCls}>Received</th>
                  <th className={thCls}>Action</th>
                </tr>
              </thead>
              <tbody>
                {unposted.map((g) => (
                  <tr key={g.id} className={`border-t border-line ${trCls}`}>
                    <td className={`${tdCls} font-medium text-ink`}>{g.grn_no}</td>
                    <td className={tdCls}>{g.supplier_name}</td>
                    <td className={tdCls}><Pill tone="amber">Received — awaiting posting</Pill></td>
                    <td className={tdNumCls}>{g.item_count}</td>
                    <td className={tdNumCls}>{formatPaisa(g.grand_total_paisa)}</td>
                    <td className={tdCls}>{g.received_at ? new Date(g.received_at).toLocaleDateString("en-PK") : new Date(g.created_at).toLocaleDateString("en-PK")}</td>
                    <td className={tdCls}>
                      <span className="flex flex-wrap gap-2">
                        <button type="button" className={btnCls} disabled={postingId === g.id} onClick={() => void postGrn(g.id)}>
                          {postingId === g.id ? "Posting…" : "Post"}
                        </button>
                        <Link href={`/retail/stock/grn-detail?id=${g.id}`} className={btnGhostCls}>View</Link>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      </div>
    </div>
  );
}
