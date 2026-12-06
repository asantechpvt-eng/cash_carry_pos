"use client";

// Platform Tenants page — every restaurant on the platform with its
// plan, fee, status, subscription badge and scale (branches / users /
// paid orders), plus the Suspend/Reactivate actions. This is the
// tenant list that used to sit on the single long /platform page,
// moved unchanged into the sidebar dashboard (AdminShell provides
// the chrome; behaviour is identical).

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatPaisa } from "@/lib/money";
import {
  Card, EmptyNote, ErrorBox, PageHeader, btnDangerCls, btnGhostCls,
} from "../components/ui";
import {
  BusinessTypePill, SubscriptionPill, TenantStatusPill, pfetch, type PlatformTenant,
} from "./platform-shared";

export default function TenantsApp() {
  const [tenants, setTenants] = useState<PlatformTenant[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await pfetch<{ tenants: PlatformTenant[] }>("/api/platform/tenants");
      setTenants(d.tenants);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load tenants");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function setStatus(id: string, name: string, status: "active" | "suspended") {
    setBusy(true); setError(null); setNotice(null);
    try {
      await pfetch(`/api/platform/tenants/${id}/status`, {
        method: "POST", body: JSON.stringify({ status }),
      });
      setNotice(
        status === "suspended"
          ? `"${name}" suspended — its logins are refused and its storefront is dark. No data was touched.`
          : `"${name}" reactivated — logins and storefront work again.`,
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Status change failed");
    } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader
        title="Tenants"
        subtitle="Every business on AsanTech POS. Open one for its performance, features, staff and subscription."
      />
      <div className="space-y-6">
        <ErrorBox error={error} />
        {notice && <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 shadow-sm">{notice}</p>}

        <Card title={`All tenants (${tenants.length})`}>
          {tenants.length === 0 && <EmptyNote>No tenants yet — onboard the first business from the Onboard page.</EmptyNote>}
          <div className="space-y-3">
            {tenants.map((t) => (
              <div key={t.tenant_id} className="panel-sheen flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line/70 bg-gradient-to-b from-raised/45 via-panel/95 to-panel px-4 py-3.5 shadow-md transition duration-200 hover:-translate-y-0.5 hover:border-line2 hover:shadow-xl">
                <div>
                  <p className="font-medium">
                    <Link href={`/platform/tenants/${t.tenant_id}`} className="font-semibold text-ink underline decoration-line2 underline-offset-4 transition hover:text-emerald-300 hover:decoration-emerald-400/50">
                      {t.name}
                    </Link>
                    <span className="ml-2"><TenantStatusPill status={t.status} /></span>
                    <span className="ml-2"><BusinessTypePill businessType={t.business_type} /></span>
                    <span className="ml-2"><SubscriptionPill subscription={t.subscription} /></span>
                  </p>
                  <p className="tnum mt-0.5 text-sm text-muted">
                    /{t.slug} · plan {t.plan_name ?? "—"} · {formatPaisa(t.monthly_fee_paisa)}/mo ·
                    {" "}{t.branches_count} branches · {t.users_count} users · {t.paid_orders_count} paid orders ·
                    {" "}since {new Date(t.created_at).toLocaleDateString()}
                  </p>
                </div>
                {t.status === "active" ? (
                  <button className={btnDangerCls} disabled={busy} onClick={() => void setStatus(t.tenant_id, t.name, "suspended")}>
                    Suspend
                  </button>
                ) : t.status === "suspended" ? (
                  <button className={btnGhostCls} disabled={busy} onClick={() => void setStatus(t.tenant_id, t.name, "active")}>
                    Reactivate
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}
