"use client";

// Platform tenant detail (Phase 10, M16) — one restaurant in full:
// its Performance (sales and earnings, owner decision 12 Oct 2026 —
// full operator visibility, superseding the original counts-only
// boundary; computed with the restaurant's own report definitions
// and audit-logged as platform.stats_viewed), its Features,
// Subscription and Staff cards, and the audit trail of platform
// actions taken on it.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatPaisa } from "@/lib/money";
import {
  FEATURE_KEYS,
  FEATURE_LABELS,
  type FeatureKey,
  type FeatureSet,
} from "@/lib/feature-keys";
import {
  STAFF_ROLES,
  STAFF_ROLE_LABELS,
  type StaffRole,
} from "@/lib/staff-roles";
import {
  SUBSCRIPTION_PLAN_PRESETS,
  SUBSCRIPTION_STATUS_LABELS,
  SUBSCRIPTION_STATUS_PILL,
  subscriptionDaysText,
  type SubscriptionView,
} from "@/lib/subscription-types";
import { Card, EmptyNote, ErrorBox, Field, btnCls, btnDangerCls, btnGhostCls, inputCls, selectCls } from "../../../components/ui";
import AdminShell from "../../AdminShell";
import PerformanceCard from "../../PerformanceCard";
import {
  BUSINESS_TYPE_LABELS,
  coerceBusinessType,
  type BusinessType,
} from "@/lib/business-type";
import { desiTemplateLabel } from "@/lib/desi-template";

interface Tenant {
  tenant_id: string; name: string; slug: string; status: string;
  business_type: string;
  /** Onboarding template stamp (084): "desi_restaurant" or null. */
  template: string | null;
  plan_name: string | null; monthly_fee_paisa: number;
  created_at: string; branches_count: number; users_count: number;
  paid_orders_count: number;
}
interface AuditRow {
  id: number; action: string; entity_id: string | null;
  details: Record<string, unknown>; created_at: string;
}
interface StaffRow {
  id: string; name: string; email: string | null; role: string | null;
  is_active: boolean; pin_set: boolean; created_at: string;
}
type StaffAction = "deactivate" | "reactivate" | "reset_password" | "reset_pin";

function fmtSubDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString("en-PK", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
}

const ROLE_CHIP_CLS: Record<string, string> = {
  owner: "bg-emerald-500/12 text-emerald-300 ring-emerald-400/25",
  supervisor: "bg-sky-500/12 text-sky-300 ring-sky-400/25",
  cashier: "bg-amber-500/12 text-amber-300 ring-amber-400/25",
  kitchen: "bg-violet-500/12 text-violet-300 ring-violet-400/25",
  waiter: "bg-teal-500/12 text-teal-300 ring-teal-400/25",
  rider: "bg-indigo-500/12 text-indigo-300 ring-indigo-400/25",
};

/* Ring colour per subscription status — pairs with the shared
   SUBSCRIPTION_STATUS_PILL bg/text mapping (lib, unchanged) to give
   every badge the design system's ringed-pill treatment. */
const SUBSCRIPTION_RING: Record<string, string> = {
  active: "ring-emerald-400/25",
  expiring: "ring-amber-400/25",
  expired: "ring-red-400/25",
  cancelled: "ring-red-400/25",
};

export default function TenantDetailApp({ tenantId, adminName, adminEmail }: { tenantId: string; adminName: string; adminEmail: string }) {
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [trail, setTrail] = useState<AuditRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Feature control (013): the saved set (baseline) and the edited
  // draft. A key missing from the API answer means "enabled" — the
  // API always returns the full effective set.
  const [features, setFeatures] = useState<FeatureSet | null>(null);
  const [featureDraft, setFeatureDraft] = useState<FeatureSet | null>(null);
  const [featuresBusy, setFeaturesBusy] = useState(false);

  const loadFeatures = useCallback(async () => {
    try {
      const res = await fetch(`/api/platform/tenants/${tenantId}/features`);
      const data = (await res.json().catch(() => ({}))) as {
        features?: FeatureSet; error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? "Failed to load features");
      setFeatures(data.features ?? null);
      setFeatureDraft(data.features ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load features");
    }
  }, [tenantId]);
  useEffect(() => { void loadFeatures(); }, [loadFeatures]);

  const featuresDirty =
    features !== null &&
    featureDraft !== null &&
    FEATURE_KEYS.some((k) => features[k] !== featureDraft[k]);

  // Subscription records (016): AsanTech's manual bookkeeping of
  // the plan this restaurant is on. Record-keeping only — setting,
  // replacing or cancelling here changes nothing for the restaurant.
  const [subCurrent, setSubCurrent] = useState<SubscriptionView | null>(null);
  const [subHistory, setSubHistory] = useState<SubscriptionView[] | null>(null);
  const [subBusy, setSubBusy] = useState(false);
  const [subForm, setSubForm] = useState({
    planName: "", startsOn: "", endsOn: "", amount: "", notes: "",
  });
  const [cancelPending, setCancelPending] = useState(false);

  const applySubState = useCallback(
    (state: { current: SubscriptionView | null; history: SubscriptionView[] }) => {
      setSubCurrent(state.current);
      setSubHistory(state.history);
      const c = state.current;
      setSubForm({
        planName: c?.planName ?? "",
        startsOn: new Date().toLocaleDateString("en-CA"),
        endsOn: c?.endsOn ?? "",
        amount:
          c?.amountPaisa !== null && c?.amountPaisa !== undefined
            ? String(c.amountPaisa / 100)
            : "",
        notes: c?.notes ?? "",
      });
    },
    [],
  );

  const loadSubscription = useCallback(async () => {
    try {
      const res = await fetch(`/api/platform/tenants/${tenantId}/subscription`);
      const data = (await res.json().catch(() => ({}))) as {
        current?: SubscriptionView | null; history?: SubscriptionView[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? "Failed to load subscription");
      applySubState({
        current: data.current ?? null,
        history: data.history ?? [],
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load subscription");
    }
  }, [tenantId, applySubState]);
  useEffect(() => { void loadSubscription(); }, [loadSubscription]);

  async function saveSubscription() {
    setSubBusy(true); setError(null); setNotice(null); setResetEcho(null);
    try {
      const res = await fetch(`/api/platform/tenants/${tenantId}/subscription`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          planName: subForm.planName,
          startsOn: subForm.startsOn,
          endsOn: subForm.endsOn || null,
          amountRupees: subForm.amount || null,
          notes: subForm.notes || null,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        current?: SubscriptionView | null; history?: SubscriptionView[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? "Subscription save failed");
      applySubState({
        current: data.current ?? null,
        history: data.history ?? [],
      });
      setNotice(
        `Subscription recorded — ${data.current?.planName ?? subForm.planName}, ${data.current ? SUBSCRIPTION_STATUS_LABELS[data.current.status] : ""}. Record-keeping only: nothing changes for the restaurant.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Subscription save failed");
    } finally { setSubBusy(false); }
  }

  async function cancelSubscription() {
    setSubBusy(true); setError(null); setNotice(null); setResetEcho(null);
    try {
      const res = await fetch(
        `/api/platform/tenants/${tenantId}/subscription/cancel`,
        { method: "POST" },
      );
      const data = (await res.json().catch(() => ({}))) as {
        current?: SubscriptionView | null; history?: SubscriptionView[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? "Cancel failed");
      applySubState({
        current: data.current ?? null,
        history: data.history ?? [],
      });
      setCancelPending(false);
      setNotice("Subscription marked cancelled — it stays on record; the restaurant is not locked out of anything.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Cancel failed");
    } finally { setSubBusy(false); }
  }

  async function saveFeatures() {
    if (!featureDraft) return;
    setFeaturesBusy(true); setError(null); setNotice(null); setResetEcho(null);
    try {
      const res = await fetch(`/api/platform/tenants/${tenantId}/features`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ features: featureDraft }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        features?: FeatureSet; error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? "Feature update failed");
      setFeatures(data.features ?? featureDraft);
      setFeatureDraft(data.features ?? featureDraft);
      setNotice("Features updated — the restaurant sees the change on its next screen load");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Feature update failed");
    } finally { setFeaturesBusy(false); }
  }

  // Staff management: AsanTech creates and manages every staff
  // account for the restaurant (the restaurant does nothing). The
  // list never carries hashes — pin_set is a boolean from the API.
  const [staff, setStaff] = useState<StaffRow[] | null>(null);
  const [staffBusy, setStaffBusy] = useState(false);
  const [staffForm, setStaffForm] = useState({
    name: "", email: "", role: "cashier" as StaffRole, password: "", pin: "",
  });
  const [pendingAction, setPendingAction] = useState<{
    userId: string; action: StaffAction;
  } | null>(null);
  const [resetValue, setResetValue] = useState("");
  // One-time echo of a just-reset credential, so the admin can copy
  // it and hand it to the restaurant. The value comes ONLY from the
  // form the admin just submitted — the API never returns it — and it
  // lives only in this component's state: it is cleared the moment
  // another action panel opens, another operation starts, or a new
  // notice/error replaces it. Never persisted, never logged; the
  // audit trail records only the reset action itself.
  const [resetEcho, setResetEcho] = useState<{
    name: string; kind: "password" | "PIN"; value: string;
  } | null>(null);
  const [echoCopied, setEchoCopied] = useState(false);

  async function copyEcho() {
    if (!resetEcho) return;
    try {
      await navigator.clipboard.writeText(resetEcho.value);
      setEchoCopied(true);
    } catch {
      // Clipboard API unavailable (permissions/insecure context):
      // fall back to a temporary textarea + execCommand.
      const ta = document.createElement("textarea");
      ta.value = resetEcho.value;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        if (document.execCommand("copy")) setEchoCopied(true);
      } catch { /* leave the value selectable on screen instead */ }
      document.body.removeChild(ta);
    }
  }

  const loadStaff = useCallback(async () => {
    try {
      const res = await fetch(`/api/platform/tenants/${tenantId}/staff`);
      const data = (await res.json().catch(() => ({}))) as {
        staff?: StaffRow[]; error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? "Failed to load staff");
      setStaff(data.staff ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load staff");
    }
  }, [tenantId]);
  useEffect(() => { void loadStaff(); }, [loadStaff]);

  async function addStaff() {
    setStaffBusy(true); setError(null); setNotice(null); setResetEcho(null);
    try {
      const res = await fetch(`/api/platform/tenants/${tenantId}/staff`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: staffForm.name,
          email: staffForm.email,
          role: staffForm.role,
          password: staffForm.password,
          pin: staffForm.pin || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Staff create failed");
      setStaffForm({ name: "", email: "", role: staffForm.role, password: "", pin: "" });
      setNotice("Staff account created — they can sign in straight away");
      await Promise.all([loadStaff(), load()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Staff create failed");
    } finally { setStaffBusy(false); }
  }

  async function runStaffAction(user: StaffRow) {
    if (!pendingAction) return;
    const { action } = pendingAction;
    // Capture the just-typed credential before the form state clears;
    // this local value is the ONLY source of the one-time echo below.
    const submittedValue = resetValue;
    setStaffBusy(true); setError(null); setNotice(null); setResetEcho(null);
    try {
      const res = await fetch(
        `/api/platform/tenants/${tenantId}/staff/${user.id}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action,
            value:
              action === "reset_password" || action === "reset_pin"
                ? submittedValue
                : undefined,
          }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Staff action failed");
      setPendingAction(null);
      setResetValue("");
      await Promise.all([loadStaff(), load()]);
      if (action === "reset_password" || action === "reset_pin") {
        // One-time echo card (Staff card, below) replaces the plain
        // success line for resets — the admin copies the value from
        // here to hand to the restaurant; it is never shown again.
        setEchoCopied(false);
        setResetEcho({
          name: user.name,
          kind: action === "reset_password" ? "password" : "PIN",
          value: submittedValue,
        });
      } else {
        setNotice(
          action === "deactivate"
            ? `${user.name} deactivated — sign-in is blocked immediately`
            : `${user.name} reactivated — sign-in works again`,
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Staff action failed");
    } finally { setStaffBusy(false); }
  }

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/platform/tenants/${tenantId}`);
      const data = (await res.json().catch(() => ({}))) as {
        tenant?: Tenant; auditTrail?: AuditRow[]; error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? "Failed to load tenant");
      setTenant(data.tenant ?? null);
      setTrail(data.auditTrail ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load tenant");
    }
  }, [tenantId]);
  useEffect(() => { void load(); }, [load]);

  // Business type (035; desi 042): the tenant's primary module gate.
  // Switching re-seeds the other families' feature keys OFF
  // server-side; the tenant sees its new suite on the next screen
  // load.
  async function setBusinessType(businessType: BusinessType) {
    setBusy(true); setError(null); setNotice(null); setResetEcho(null);
    try {
      const res = await fetch(`/api/platform/tenants/${tenantId}/business-type`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ businessType }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Business type change failed");
      setNotice(
        businessType === "retail"
          ? "Tenant is now a Retail tenant — the restaurant-only modules (KDS, Waiter, Rider, Reservations) and the desi pack are switched off for it."
          : businessType === "desi_restaurant"
            ? "Tenant is now a Desi Restaurant tenant — the retail modules are switched off for it, and it gets the restaurant core plus the desi pack."
            : "Tenant is now a Restaurant tenant — the retail modules and the desi pack are switched off for it.",
      );
      await load();
      await loadFeatures();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Business type change failed");
    } finally { setBusy(false); }
  }

  async function setStatus(status: "active" | "suspended" | "closed") {
    setBusy(true); setError(null); setNotice(null); setResetEcho(null);
    try {
      const res = await fetch(`/api/platform/tenants/${tenantId}/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Status change failed");
      setNotice(`Tenant is now ${status}`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Status change failed");
    } finally { setBusy(false); }
  }

  return (
    <AdminShell adminName={adminName} adminEmail={adminEmail}>
    <div className="mx-auto w-full max-w-4xl">
      <header>
        <Link href="/platform/tenants" className="mb-1.5 inline-block text-sm text-muted transition hover:text-ink">
          ← All tenants
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[26px] font-bold leading-tight tracking-tight text-ink">{tenant?.name ?? "Tenant"}</h1>
          {tenant && (
            <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${tenant.status === "active" ? "bg-emerald-500/12 text-emerald-300 ring-emerald-400/25" : "bg-red-500/12 text-red-300 ring-red-400/25"}`}>
              {tenant.status}
            </span>
          )}
        </div>
      </header>
      <div className="mt-6 space-y-6">
        <ErrorBox error={error} />
        {notice && <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 shadow-sm">{notice}</p>}
        {tenant && (
          <Card title="Subscription & scale">
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-muted">Slug / storefront</dt><dd className="font-medium">/{tenant.slug} · /store/{tenant.slug}</dd></div>
              <div><dt className="text-muted">Business type</dt><dd className="font-medium">{BUSINESS_TYPE_LABELS[coerceBusinessType(tenant.business_type)]}</dd></div>
              <div><dt className="text-muted">Template</dt><dd className="font-medium">{desiTemplateLabel(tenant.template)}</dd></div>
              <div><dt className="text-muted">Plan</dt><dd className="tnum font-medium">{tenant.plan_name ?? "—"} · {formatPaisa(tenant.monthly_fee_paisa)}/mo</dd></div>
              <div><dt className="text-muted">Branches</dt><dd className="tnum font-medium">{tenant.branches_count}</dd></div>
              <div><dt className="text-muted">Users</dt><dd className="tnum font-medium">{tenant.users_count}</dd></div>
              <div><dt className="text-muted">Paid orders (all time)</dt><dd className="tnum font-medium">{tenant.paid_orders_count}</dd></div>
              <div><dt className="text-muted">Customer since</dt><dd className="tnum font-medium">{new Date(tenant.created_at).toLocaleString()}</dd></div>
            </dl>
            <div className="mt-4 flex flex-wrap gap-2">
              {tenant.business_type !== "restaurant" && (
                <button className={btnGhostCls} disabled={busy} onClick={() => void setBusinessType("restaurant")}>Switch to Restaurant</button>
              )}
              {tenant.business_type !== "retail" && (
                <button className={btnGhostCls} disabled={busy} onClick={() => void setBusinessType("retail")}>Switch to Retail</button>
              )}
              {tenant.business_type !== "desi_restaurant" && (
                <button className={btnGhostCls} disabled={busy} onClick={() => void setBusinessType("desi_restaurant")}>Switch to Desi Restaurant</button>
              )}
              {tenant.status !== "active" && (
                <button className={btnGhostCls} disabled={busy} onClick={() => void setStatus("active")}>Reactivate</button>
              )}
              {tenant.status === "active" && (
                <button className={btnDangerCls} disabled={busy} onClick={() => void setStatus("suspended")}>Suspend</button>
              )}
              {tenant.status !== "closed" && (
                <button className={btnDangerCls} disabled={busy} onClick={() => void setStatus("closed")}>Close account</button>
              )}
            </div>
          </Card>
        )}
        <PerformanceCard tenantId={tenantId} />
        <Card title="Subscription">
          <p className="text-sm text-muted">
            Which plan this restaurant is on — recorded by AsanTech by
            hand. This is bookkeeping only: nothing is billed from here,
            and an expired or cancelled record never locks the
            restaurant out of anything.
          </p>
          {subHistory === null && (
            <div className="mt-3"><EmptyNote>Loading subscription…</EmptyNote></div>
          )}
          {subHistory !== null && subCurrent === null && (
            <div className="mt-3"><EmptyNote>No subscription recorded yet — set the first one below.</EmptyNote></div>
          )}
          {subCurrent && (
            <div className="panel-sheen mt-3 rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel px-4 py-4 shadow-xl">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-base font-semibold tracking-tight text-ink">{subCurrent.planName}</span>
                <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${SUBSCRIPTION_RING[subCurrent.status] ?? "ring-white/10"} ${SUBSCRIPTION_STATUS_PILL[subCurrent.status]}`}>
                  {SUBSCRIPTION_STATUS_LABELS[subCurrent.status]}
                </span>
                {subscriptionDaysText(subCurrent) && (
                  <span className="tnum text-xs text-muted">{subscriptionDaysText(subCurrent)}</span>
                )}
              </div>
              <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                <div className="flex gap-2">
                  <dt className="text-muted">Period</dt>
                  <dd className="tnum font-medium">
                    {fmtSubDate(subCurrent.startsOn)} → {subCurrent.endsOn ? fmtSubDate(subCurrent.endsOn) : "Open-ended"}
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-muted">Amount</dt>
                  <dd className="tnum font-medium">
                    {subCurrent.amountPaisa !== null ? formatPaisa(subCurrent.amountPaisa) : "—"}
                  </dd>
                </div>
                {subCurrent.notes && (
                  <div className="flex gap-2 sm:col-span-2">
                    <dt className="text-muted">Notes</dt>
                    <dd className="font-medium">{subCurrent.notes}</dd>
                  </div>
                )}
                <div className="flex gap-2 sm:col-span-2">
                  <dt className="text-muted">Recorded</dt>
                  <dd className="tnum font-medium">
                    {new Date(subCurrent.createdAt).toLocaleString()}
                    {subCurrent.createdBy ? ` · by ${subCurrent.createdBy}` : ""}
                  </dd>
                </div>
              </dl>
              {subCurrent.status !== "cancelled" && !cancelPending && (
                <div className="mt-3">
                  <button
                    className={btnDangerCls}
                    disabled={subBusy}
                    onClick={() => setCancelPending(true)}
                  >
                    Cancel subscription
                  </button>
                </div>
              )}
              {cancelPending && (
                <div className="mt-3 rounded-xl border border-line bg-gradient-to-b from-raised/60 to-panel px-3.5 py-3 shadow-sm">
                  <p className="text-sm">
                    Mark the {subCurrent.planName} subscription as cancelled?
                    It stays on record as Cancelled (a new subscription can
                    replace it any time) and the restaurant keeps working
                    exactly as before.
                  </p>
                  <div className="mt-2 flex gap-2">
                    <button className={btnDangerCls} disabled={subBusy} onClick={() => void cancelSubscription()}>
                      {subBusy ? "Working…" : "Confirm cancel"}
                    </button>
                    <button className={btnGhostCls} disabled={subBusy} onClick={() => setCancelPending(false)}>
                      Keep it
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          <div className="mt-4 border-t border-line pt-4">
            <p className="text-sm font-medium text-ink">
              {subCurrent ? "Set / replace subscription" : "Set subscription"}
            </p>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              <Field label="Plan name" hint="Pick a preset or type a custom plan name.">
                <input
                  className={inputCls}
                  list="subscription-plan-presets"
                  value={subForm.planName}
                  onChange={(e) => setSubForm({ ...subForm, planName: e.target.value })}
                  placeholder="e.g. Monthly"
                />
                <datalist id="subscription-plan-presets">
                  {SUBSCRIPTION_PLAN_PRESETS.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </Field>
              <Field label="Amount (Rs, optional)" hint="What this plan costs for the period — record-keeping only.">
                <input
                  className={inputCls}
                  inputMode="decimal"
                  value={subForm.amount}
                  onChange={(e) => setSubForm({ ...subForm, amount: e.target.value })}
                  placeholder="e.g. 5000"
                />
              </Field>
              <Field label="Starts on">
                <input
                  className={inputCls}
                  type="date"
                  value={subForm.startsOn}
                  onChange={(e) => setSubForm({ ...subForm, startsOn: e.target.value })}
                />
              </Field>
              <Field label="Ends on (optional)" hint="Leave empty for an open-ended subscription.">
                <input
                  className={inputCls}
                  type="date"
                  value={subForm.endsOn}
                  onChange={(e) => setSubForm({ ...subForm, endsOn: e.target.value })}
                />
              </Field>
              <Field label="Notes (optional)">
                <input
                  className={inputCls}
                  value={subForm.notes}
                  onChange={(e) => setSubForm({ ...subForm, notes: e.target.value })}
                  placeholder="e.g. Paid in cash for the year"
                />
              </Field>
            </div>
            <div className="mt-3">
              <button
                className={btnCls}
                disabled={subBusy || !subForm.planName.trim() || !subForm.startsOn}
                onClick={() => void saveSubscription()}
              >
                {subBusy ? "Saving…" : subCurrent ? "Replace subscription" : "Set subscription"}
              </button>
              {subCurrent && (
                <span className="ml-3 text-xs text-muted">
                  Replacing keeps the old record in the history below.
                </span>
              )}
            </div>
          </div>
          {subHistory !== null && subHistory.length > 0 && (
            <div className="mt-4 border-t border-line pt-4">
              <p className="text-sm font-medium text-ink">History</p>
              <ul className="mt-2 divide-y divide-line">
                {subHistory.map((h) => (
                  <li key={h.id} className="-mx-2 rounded-lg px-2 py-2.5 transition-colors duration-150 hover:bg-raised/40">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-ink">{h.planName}</span>
                      {h.isCurrent ? (
                        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${SUBSCRIPTION_RING[h.status] ?? "ring-white/10"} ${SUBSCRIPTION_STATUS_PILL[h.status]}`}>
                          {SUBSCRIPTION_STATUS_LABELS[h.status]} · current
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-raised px-2.5 py-0.5 text-xs font-semibold text-muted ring-1 ring-inset ring-white/10">
                          Replaced
                        </span>
                      )}
                      <span className="tnum text-xs text-muted">
                        {fmtSubDate(h.startsOn)} → {h.endsOn ? fmtSubDate(h.endsOn) : "Open-ended"}
                        {h.amountPaisa !== null ? ` · ${formatPaisa(h.amountPaisa)}` : ""}
                      </span>
                    </div>
                    <p className="tnum mt-0.5 text-xs text-muted">
                      Recorded {new Date(h.createdAt).toLocaleString()}
                      {h.createdBy ? ` by ${h.createdBy}` : ""}
                      {h.cancelledAt ? ` · cancelled ${new Date(h.cancelledAt).toLocaleString()}` : ""}
                      {h.notes ? ` · ${h.notes}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
        <Card title="Features">
          <p className="text-sm text-muted">
            Which modules this restaurant gets. A switched-off feature
            disappears from the restaurant&rsquo;s menu and its screens
            stop working — the till, orders, menu and settings always
            stay on.
          </p>
          {featureDraft === null && (
            <div className="mt-3"><EmptyNote>Loading features…</EmptyNote></div>
          )}
          {featureDraft !== null && (
            <>
              <ul className="mt-2 divide-y divide-line">
                {FEATURE_KEYS.map((key: FeatureKey) => {
                  const on = featureDraft[key];
                  return (
                    <li key={key} className="-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-2.5 transition-colors duration-150 hover:bg-raised/40">
                      <span className="text-sm font-medium text-ink">
                        {FEATURE_LABELS[key]}
                        {features !== null && features[key] !== on && (
                          <span className="ml-2 inline-flex items-center rounded-full bg-amber-500/12 px-2.5 py-0.5 text-xs font-semibold text-amber-300 ring-1 ring-inset ring-amber-400/25">
                            unsaved
                          </span>
                        )}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={on}
                        aria-label={FEATURE_LABELS[key]}
                        disabled={featuresBusy}
                        onClick={() =>
                          setFeatureDraft({ ...featureDraft, [key]: !on })
                        }
                        className={`relative h-6 w-11 shrink-0 rounded-full transition duration-200 disabled:opacity-50 ${
                          on ? "bg-grad-primary shadow-glow ring-1 ring-inset ring-white/20" : "bg-raised shadow-[inset_0_0_0_1px_var(--color-line2)]"
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all duration-150 ${
                            on ? "left-[22px]" : "left-0.5"
                          }`}
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-4 flex items-center gap-3">
                <button
                  className={btnCls}
                  disabled={featuresBusy || !featuresDirty}
                  onClick={() => void saveFeatures()}
                >
                  {featuresBusy ? "Saving…" : "Save features"}
                </button>
                {featuresDirty && (
                  <button
                    className={btnGhostCls}
                    disabled={featuresBusy}
                    onClick={() => setFeatureDraft(features)}
                  >
                    Reset changes
                  </button>
                )}
              </div>
            </>
          )}
        </Card>
        <Card title="Staff">
          <p className="text-sm text-muted">
            Every login this restaurant uses — created and managed here
            by AsanTech, so the restaurant never has to set up its own
            staff. Deactivating an account blocks its sign-in
            immediately; accounts are never deleted, so order history
            keeps its author.
          </p>
          {resetEcho && (
            <div className="mt-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3.5 shadow-sm">
              <p className="text-sm font-medium text-emerald-200">
                {resetEcho.kind === "password" ? "Password" : "PIN"} reset
                for {resetEcho.name} — here is the new{" "}
                {resetEcho.kind === "password" ? "password" : "PIN"} to
                hand over:
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-3">
                <code className="select-all rounded-lg bg-inset px-3.5 py-2 font-mono text-xl font-semibold tracking-wide text-ink field-inset">
                  {resetEcho.value}
                </code>
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() => void copyEcho()}
                >
                  {echoCopied ? "Copied ✓" : "Copy"}
                </button>
              </div>
              <p className="mt-2 text-xs text-emerald-200/70">
                Note it now — it won&rsquo;t be shown again.
              </p>
            </div>
          )}
          {staff === null && (
            <div className="mt-3"><EmptyNote>Loading staff…</EmptyNote></div>
          )}
          {staff !== null && staff.length === 0 && (
            <div className="mt-3"><EmptyNote>No staff accounts yet — add the first one below.</EmptyNote></div>
          )}
          {staff !== null && staff.length > 0 && (
            <ul className="mt-2 divide-y divide-line">
              {staff.map((user) => {
                const isPending =
                  pendingAction?.userId === user.id;
                const action = pendingAction?.action;
                return (
                  <li key={user.id} className="-mx-2 rounded-lg px-2 py-3 transition-colors duration-150 hover:bg-raised/40">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-ink">{user.name}</span>
                      <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${ROLE_CHIP_CLS[user.role ?? ""] ?? "bg-raised text-muted ring-white/10"}`}>
                        {STAFF_ROLE_LABELS[(user.role ?? "") as StaffRole] ?? user.role ?? "no role"}
                      </span>
                      <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${user.is_active ? "bg-emerald-500/12 text-emerald-300 ring-emerald-400/25" : "bg-red-500/12 text-red-300 ring-red-400/25"}`}>
                        {user.is_active ? "Active" : "Deactivated"}
                      </span>
                      <span className="text-xs text-muted">
                        {user.pin_set ? "PIN set" : "No PIN"}
                      </span>
                      <span className="ml-auto flex flex-wrap gap-1.5">
                        {user.is_active ? (
                          <button
                            className={btnDangerCls}
                            disabled={staffBusy}
                            onClick={() => { setPendingAction({ userId: user.id, action: "deactivate" }); setResetValue(""); setResetEcho(null); }}
                          >
                            Deactivate
                          </button>
                        ) : (
                          <button
                            className={btnGhostCls}
                            disabled={staffBusy}
                            onClick={() => { setPendingAction({ userId: user.id, action: "reactivate" }); setResetValue(""); setResetEcho(null); }}
                          >
                            Reactivate
                          </button>
                        )}
                        <button
                          className={btnGhostCls}
                          disabled={staffBusy}
                          onClick={() => { setPendingAction({ userId: user.id, action: "reset_password" }); setResetValue(""); setResetEcho(null); }}
                        >
                          Reset password
                        </button>
                        <button
                          className={btnGhostCls}
                          disabled={staffBusy}
                          onClick={() => { setPendingAction({ userId: user.id, action: "reset_pin" }); setResetValue(""); setResetEcho(null); }}
                        >
                          Reset PIN
                        </button>
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-muted">{user.email ?? "—"}</p>
                    {isPending && (
                      <div className="mt-2 rounded-xl border border-line bg-gradient-to-b from-raised/60 to-panel px-3.5 py-3 shadow-sm">
                        {action === "deactivate" && (
                          <p className="text-sm">
                            Deactivate {user.name}? They will not be able
                            to sign in until reactivated.
                            {user.role === "owner" && (
                              <span className="text-amber-300"> This is an owner account.</span>
                            )}
                          </p>
                        )}
                        {action === "reactivate" && (
                          <p className="text-sm">Reactivate {user.name}? Sign-in will work again with their existing password and PIN.</p>
                        )}
                        {action === "reset_password" && (
                          <Field label={`New password for ${user.name} (min 8 characters)`}>
                            <input
                              className={inputCls}
                              type="text"
                              autoComplete="off"
                              value={resetValue}
                              onChange={(e) => setResetValue(e.target.value)}
                              placeholder="Type the new password"
                            />
                          </Field>
                        )}
                        {action === "reset_pin" && (
                          <Field label={`New PIN for ${user.name} (4–6 digits)`}>
                            <input
                              className={inputCls}
                              type="text"
                              inputMode="numeric"
                              autoComplete="off"
                              value={resetValue}
                              onChange={(e) => setResetValue(e.target.value)}
                              placeholder="e.g. 2468"
                            />
                          </Field>
                        )}
                        <div className="mt-2 flex gap-2">
                          <button
                            className={action === "deactivate" ? btnDangerCls : btnCls}
                            disabled={
                              staffBusy ||
                              (action === "reset_password" && resetValue.length < 8) ||
                              (action === "reset_pin" && !/^\d{4,6}$/.test(resetValue))
                            }
                            onClick={() => void runStaffAction(user)}
                          >
                            {staffBusy ? "Working…" : "Confirm"}
                          </button>
                          <button
                            className={btnGhostCls}
                            disabled={staffBusy}
                            onClick={() => { setPendingAction(null); setResetValue(""); }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mt-4 border-t border-line pt-4">
            <p className="text-sm font-medium text-ink">Add staff</p>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              <Field label="Full name">
                <input className={inputCls} value={staffForm.name} onChange={(e) => setStaffForm({ ...staffForm, name: e.target.value })} placeholder="e.g. Ali Raza" />
              </Field>
              <Field label="Email (their sign-in)">
                <input className={inputCls} value={staffForm.email} onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })} placeholder="e.g. ali@restaurant.pk" />
              </Field>
              <Field label="Role">
                <select className={selectCls} value={staffForm.role} onChange={(e) => setStaffForm({ ...staffForm, role: e.target.value as StaffRole })}>
                  {STAFF_ROLES.map((r) => (
                    <option key={r} value={r}>{STAFF_ROLE_LABELS[r]}</option>
                  ))}
                </select>
              </Field>
              <Field label="Password (min 8 characters)">
                <input className={inputCls} type="text" autoComplete="off" value={staffForm.password} onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })} placeholder="Set their starting password" />
              </Field>
              <Field label="PIN (optional, 4–6 digits)">
                <input className={inputCls} inputMode="numeric" value={staffForm.pin} onChange={(e) => setStaffForm({ ...staffForm, pin: e.target.value })} placeholder="Can also be set later" />
              </Field>
            </div>
            <div className="mt-3">
              <button
                className={btnCls}
                disabled={
                  staffBusy ||
                  !staffForm.name.trim() ||
                  !staffForm.email.trim() ||
                  staffForm.password.length < 8 ||
                  (staffForm.pin !== "" && !/^\d{4,6}$/.test(staffForm.pin))
                }
                onClick={() => void addStaff()}
              >
                {staffBusy ? "Working…" : "Add staff account"}
              </button>
            </div>
          </div>
        </Card>
        <Card title="Platform audit trail">
          {trail.length === 0 && <EmptyNote>No platform actions recorded for this tenant yet.</EmptyNote>}
          <ul className="divide-y divide-line text-sm">
            {trail.map((a) => (
              <li key={a.id} className="-mx-2 flex flex-wrap justify-between gap-2 rounded-lg px-2 py-2 transition-colors duration-150 hover:bg-raised/40">
                <span>
                  <strong>{a.action}</strong>
                  <span className="text-muted">
                    {" "}· by {String(a.details.platform_admin_email ?? "platform admin")}
                  </span>
                </span>
                <span className="tnum text-muted">{new Date(a.created_at).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
    </AdminShell>
  );
}
