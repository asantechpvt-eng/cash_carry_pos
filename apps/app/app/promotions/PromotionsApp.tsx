"use client";

// Promotions — campaigns that run inside the one billing engine:
// auto-apply discounts with a badge on the till's item cards, and
// coupon-style promo codes, plus the Combos & Deals overview over
// the existing deals. Every figure on this page comes from the
// attribution the order path records (campaign_redemptions) and
// from canonical order data — nothing here recomputes a sale.
//
// Create/edit follows the suite's preview + confirm pattern (menu
// items): the form writes NOTHING until Confirm on the preview.

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, apiGet, type CampaignRow, type CategoryRow, type ItemRow } from "@/lib/client";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { tileToneBackground } from "@/lib/tile-tones";
import {
  Card, DialogCloseButton, EmptyNote, ErrorBox, Field, PageHeader, Pill, StatCard,
  btnCls, btnDangerCls, btnGhostCls, inputCls,
} from "../components/ui";
import { IconCheck, IconClock, IconPromotions, IconReports } from "../components/icons";

interface Overview {
  totalCampaigns: number;
  activeNow: number;
  monthRedemptions: number;
  monthDiscountPaisa: number;
  monthRevenuePaisa: number;
  top: { campaignId: string | null; name: string; redemptions: number; discountPaisa: number; revenuePaisa: number }[];
}

interface DealOverviewRow {
  id: string; name: string; price_paisa: number; is_active: boolean;
  schedule_state: string;
  month_orders: number; month_qty: number;
  month_revenue_paisa: number; month_savings_paisa: number;
  savings_estimated: boolean;
}
interface DealsOverview {
  totalDeals: number; activeDeals: number; comboValueListedPaisa: number;
  monthOrdersWithDeals: number; monthSavingsPaisa: number;
  monthSavingsOrdersExact: number; monthSavingsOrdersEstimated: number;
  avgSavingsPerDealOrderPaisa: number;
  topDeal: { id: string; name: string; orders: number; savingsPaisa: number } | null;
  deals: DealOverviewRow[];
}

type Status = "Active" | "Upcoming" | "Expired" | "Inactive";
function campaignStatus(c: CampaignRow): Status {
  if (!c.is_active) return "Inactive";
  if (c.schedule_state === "expired") return "Expired";
  if (c.schedule_state === "scheduled") return "Upcoming";
  return "Active";
}
const STATUS_TONE: Record<Status, "green" | "blue" | "red" | "neutral"> = {
  Active: "green",
  Upcoming: "blue",
  Expired: "red",
  Inactive: "neutral",
};

const WEEKDAYS: { label: string; bit: number }[] = [
  { label: "Mon", bit: 1 }, { label: "Tue", bit: 2 }, { label: "Wed", bit: 4 },
  { label: "Thu", bit: 8 }, { label: "Fri", bit: 16 }, { label: "Sat", bit: 32 },
  { label: "Sun", bit: 64 },
];

interface FormState {
  id: string | null;
  name: string;
  kind: "percent" | "fixed";
  value: string; // percent number, or rupees for fixed
  targetType: "all" | "categories" | "items";
  targetIds: string[];
  badgeLabel: string;
  promoCode: string;
  validFrom: string;
  validTo: string;
  timeFrom: string;
  timeTo: string;
  weekdayMask: number; // 0 or 127 = every day
  isActive: boolean;
}
const emptyForm: FormState = {
  id: null, name: "", kind: "percent", value: "", targetType: "all",
  targetIds: [], badgeLabel: "", promoCode: "", validFrom: "", validTo: "",
  timeFrom: "", timeTo: "", weekdayMask: 0, isActive: true,
};

function formFromCampaign(c: CampaignRow): FormState {
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    value:
      c.kind === "percent"
        ? c.value_percent !== null ? String(c.value_percent) : ""
        : c.value_paisa !== null ? String(c.value_paisa / 100) : "",
    targetType: c.target_type,
    targetIds: [...c.target_ids],
    badgeLabel: c.badge_label ?? "",
    promoCode: c.promo_code ?? "",
    validFrom: c.valid_from ?? "",
    validTo: c.valid_to ?? "",
    timeFrom: c.time_from ? c.time_from.slice(0, 5) : "",
    timeTo: c.time_to ? c.time_to.slice(0, 5) : "",
    weekdayMask: c.weekdays ?? 0,
    isActive: c.is_active,
  };
}

function derivedBadge(f: FormState): string {
  if (f.badgeLabel.trim()) return f.badgeLabel.trim();
  if (f.kind === "percent" && f.value.trim()) return `${f.value.trim()}% OFF`;
  if (f.kind === "fixed" && f.value.trim()) return `Rs ${f.value.trim()} OFF`;
  return "SALE";
}

function discountText(c: CampaignRow): string {
  return c.kind === "percent"
    ? `${c.value_percent ?? 0}% off`
    : `${formatPaisa(c.value_paisa ?? 0)} off per line`;
}
function targetText(c: CampaignRow, cats: CategoryRow[], items: ItemRow[]): string {
  if (c.target_type === "all") return "All items";
  if (c.target_type === "categories") {
    const names = c.target_ids.map((id) => cats.find((x) => x.id === id)?.name ?? "…");
    return names.join(", ") || "Categories";
  }
  const names = c.target_ids.map((id) => items.find((x) => x.id === id)?.name ?? "…");
  return names.join(", ") || "Items";
}
function scheduleText(c: CampaignRow): string {
  const parts: string[] = [];
  if (c.valid_from || c.valid_to) parts.push(`${c.valid_from ?? "…"} → ${c.valid_to ?? "…"}`);
  if (c.weekdays) {
    parts.push(WEEKDAYS.filter((d) => (c.weekdays! & d.bit) !== 0).map((d) => d.label).join(" "));
  }
  if (c.time_from || c.time_to) {
    parts.push(`${(c.time_from ?? "").slice(0, 5)}–${(c.time_to ?? "").slice(0, 5)}`);
  }
  return parts.length ? parts.join(" · ") : "Always";
}

export default function PromotionsApp() {
  const [campaigns, setCampaigns] = useState<CampaignRow[]>([]);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [stacking, setStacking] = useState<"highest" | "combine">("highest");
  const [dealsOverview, setDealsOverview] = useState<DealsOverview | null>(null);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [items, setItems] = useState<ItemRow[]>([]);
  const [role, setRole] = useState<string | null>(null);
  const [tab, setTab] = useState<"campaigns" | "deals">("campaigns");
  const [listTab, setListTab] = useState<"All" | Status | "Coupons">("All");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<FormState | null>(null);
  const [editorStep, setEditorStep] = useState<"form" | "preview">("form");
  const [itemQuery, setItemQuery] = useState("");

  const load = useCallback(async () => {
    try {
      const [p, cats, its, me] = await Promise.all([
        apiGet<{ campaigns: CampaignRow[]; overview: Overview; stacking: "highest" | "combine" }>("/api/promotions"),
        apiGet<{ categories: CategoryRow[] }>("/api/menu/categories"),
        apiGet<{ items: ItemRow[] }>("/api/menu/items"),
        apiGet<{ role?: string | null }>("/api/me"),
      ]);
      setCampaigns(p.campaigns);
      setOverview(p.overview);
      setStacking(p.stacking);
      setCategories(cats.categories ?? []);
      setItems(its.items ?? []);
      setRole(me.role ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load promotions");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (tab !== "deals" || dealsOverview) return;
    void apiGet<{ overview: DealsOverview }>("/api/promotions/deals-overview")
      .then((d) => setDealsOverview(d.overview))
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load the deals overview"));
  }, [tab, dealsOverview]);

  const visible = useMemo(() => {
    if (listTab === "All") return campaigns;
    if (listTab === "Coupons") return campaigns.filter((c) => c.promo_code !== null);
    return campaigns.filter((c) => campaignStatus(c) === listTab);
  }, [campaigns, listTab]);

  function validateForm(f: FormState): string | null {
    if (!f.name.trim()) return "Give the campaign a name";
    if (f.kind === "percent") {
      const v = Number(f.value);
      if (!Number.isFinite(v) || v <= 0 || v > 100) {
        return "Percent must be more than 0 and at most 100";
      }
    } else {
      const p = rupeesToPaisa(f.value);
      if (p === null || p <= 0) return "Enter the fixed amount in rupees";
    }
    if (f.targetType !== "all" && f.targetIds.length === 0) {
      return f.targetType === "categories" ? "Pick at least one category" : "Pick at least one item";
    }
    if (f.validFrom && f.validTo && f.validTo < f.validFrom) {
      return "End date must be on or after the start date";
    }
    if (f.timeFrom && f.timeTo && f.timeTo <= f.timeFrom) {
      return "End time must be after start time (overnight windows are not supported)";
    }
    return null;
  }

  function formBody(f: FormState): Record<string, unknown> {
    const body: Record<string, unknown> = {
      name: f.name.trim(),
      kind: f.kind,
      targetType: f.targetType,
      targetIds: f.targetType === "all" ? [] : f.targetIds,
      badgeLabel: f.badgeLabel.trim() || undefined,
      promoCode: f.promoCode.trim() || null,
      validFrom: f.validFrom || null,
      validTo: f.validTo || null,
      timeFrom: f.timeFrom || null,
      timeTo: f.timeTo || null,
      weekdays: f.weekdayMask === 0 || f.weekdayMask === 127 ? null : f.weekdayMask,
      isActive: f.isActive,
    };
    if (f.kind === "percent") body.valuePercent = Number(f.value);
    else body.valuePaisa = rupeesToPaisa(f.value);
    return body;
  }

  async function confirmEditor() {
    if (!editor) return;
    const invalid = validateForm(editor);
    if (invalid) { setError(invalid); return; }
    const body = formBody(editor);
    setBusy(true); setError(null); setNotice(null);
    try {
      if (editor.id) {
        await api(`/api/promotions/${editor.id}`, { method: "PUT", body: JSON.stringify(body) });
        setNotice(`Campaign "${editor.name}" updated.`);
      } else {
        await api("/api/promotions", { method: "POST", body: JSON.stringify(body) });
        setNotice(`Campaign "${editor.name}" created.`);
      }
      setEditor(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the campaign");
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(c: CampaignRow) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const f = formFromCampaign(c);
      f.isActive = !c.is_active;
      const invalid = validateForm(f);
      if (invalid) throw new Error(invalid);
      const body = formBody(f);
      await api(`/api/promotions/${c.id}`, { method: "PUT", body: JSON.stringify(body) });
      setNotice(`Campaign "${c.name}" ${f.isActive ? "activated" : "deactivated"}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the campaign");
    } finally {
      setBusy(false);
    }
  }

  async function removeCampaign(c: CampaignRow) {
    if (!window.confirm(`Delete campaign "${c.name}"? Past orders keep their recorded discount.`)) return;
    setBusy(true); setError(null);
    try {
      await api(`/api/promotions/${c.id}`, { method: "DELETE" });
      setNotice(`Campaign "${c.name}" deleted.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete the campaign");
    } finally {
      setBusy(false);
    }
  }

  async function changeStacking(next: "highest" | "combine") {
    if (next === stacking) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await api("/api/promotions/stacking", { method: "PUT", body: JSON.stringify({ stacking: next }) });
      setStacking(next);
      setNotice(next === "highest"
        ? "Stacking: only the larger discount applies."
        : "Stacking: campaigns first, then the bill discount on the remainder.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not change the stacking rule");
    } finally {
      setBusy(false);
    }
  }

  const isOwner = role === "owner";

  return (
    <div>
      <PageHeader
        title="Promotions"
        subtitle="Campaigns that apply themselves at the till — a badge on the item card, the discount in the bill — and how every rupee of promotion performed."
        actions={
          <button
            className={btnCls}
            onClick={() => { setEditor({ ...emptyForm }); setEditorStep("form"); setError(null); }}
          >
            + New campaign
          </button>
        }
      />
      <ErrorBox error={error} />
      {notice && (
        <div className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          {notice}
        </div>
      )}

      <div className="mb-5 flex gap-2">
        {(["campaigns", "deals"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`rounded-lg px-4 py-1.5 text-sm font-medium transition ${
              tab === t ? "bg-emerald-500 text-white" : "border border-line text-muted hover:text-ink"
            }`}
          >
            {t === "campaigns" ? "Campaigns" : "Combos & Deals"}
          </button>
        ))}
      </div>

      {tab === "campaigns" ? (
        <>
          {overview && (
            <div className="mb-6 grid grid-cols-2 gap-4 xl:grid-cols-5">
              <StatCard label="Total campaigns" value={String(overview.totalCampaigns)} sub={`${campaigns.filter((c) => c.promo_code).length} with promo codes`} icon={<IconPromotions className="h-5 w-5" />} />
              <StatCard label="Active now" value={String(overview.activeNow)} sub="In their schedule window" icon={<IconCheck className="h-5 w-5" />} />
              <StatCard label="Redemptions · this month" value={String(overview.monthRedemptions)} sub="Paid orders, this month" icon={<IconReports className="h-5 w-5" />} />
              <StatCard label="Discount given · month" value={formatPaisa(overview.monthDiscountPaisa)} sub="Campaign discounts on paid orders" icon={<IconPromotions className="h-5 w-5" />} />
              <StatCard label="Revenue from promotions" value={formatPaisa(overview.monthRevenuePaisa)} sub="Totals of paid orders carrying a campaign" icon={<IconClock className="h-5 w-5" />} />
            </div>
          )}

          {overview && overview.top.length > 0 && (
            <div className="mb-6">
            <Card title="Top campaigns · this month">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wider text-faint">
                    <th className="pb-2 pr-3 font-medium">Campaign</th>
                    <th className="pb-2 pr-3 font-medium">Redemptions</th>
                    <th className="pb-2 pr-3 font-medium">Discount given</th>
                    <th className="pb-2 font-medium">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.top.map((t) => (
                    <tr key={t.campaignId ?? t.name} className="border-t border-line/60">
                      <td className="py-2 pr-3 font-medium">{t.name}</td>
                      <td className="tnum py-2 pr-3">{t.redemptions}</td>
                      <td className="tnum py-2 pr-3">{formatPaisa(t.discountPaisa)}</td>
                      <td className="tnum py-2">{formatPaisa(t.revenuePaisa)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            </div>
          )}

          <div className="mb-6">
          <Card title="Stacking rule">
            <p className="max-w-xl text-sm text-muted">
              When a bill has both a campaign discount and a bill-level discount (rule, manual or loyalty):
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {(
                [
                  { key: "highest", title: "Highest only", text: "Only the larger of the two applies — the other is dropped whole." },
                  { key: "combine", title: "Combine", text: "The campaign applies first; the bill discount then applies to what remains." },
                ] as const
              ).map((o) => (
                <button
                  key={o.key}
                  disabled={!isOwner || busy}
                  onClick={() => void changeStacking(o.key)}
                  className={`rounded-xl border p-3.5 text-left transition ${
                    stacking === o.key ? "border-emerald-500 bg-emerald-500/[0.07]" : "border-line hover:border-line2"
                  } ${!isOwner ? "cursor-not-allowed opacity-60" : ""}`}
                >
                  <span className="flex items-center gap-2 font-medium">
                    <span className={`h-2.5 w-2.5 rounded-full ${stacking === o.key ? "bg-emerald-400" : "bg-line2"}`} />
                    {o.title}
                  </span>
                  <span className="mt-1 block text-sm text-muted">{o.text}</span>
                </button>
              ))}
            </div>
            {!isOwner && (
              <p className="mt-2 text-xs text-faint">Only the owner can change the stacking rule.</p>
            )}
          </Card>
          </div>

          <div className="mb-4 flex flex-wrap gap-2">
            {(["All", "Active", "Upcoming", "Expired", "Inactive", "Coupons"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setListTab(t)}
                className={`rounded-lg px-3.5 py-1.5 text-sm transition ${
                  listTab === t ? "bg-emerald-500 text-white" : "border border-line text-muted hover:text-ink"
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          <Card title="Campaigns">
            {visible.length === 0 ? (
              <EmptyNote>
                {campaigns.length === 0
                  ? "No campaigns yet. Create one — it will apply itself at the till, with its badge on the item cards."
                  : "No campaigns in this view."}
              </EmptyNote>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[880px] text-sm">
                  <thead>
                    <tr className="text-left text-xs uppercase tracking-wider text-faint">
                      <th className="pb-2 pr-3 font-medium">Campaign</th>
                      <th className="pb-2 pr-3 font-medium">Discount</th>
                      <th className="pb-2 pr-3 font-medium">Target</th>
                      <th className="pb-2 pr-3 font-medium">Schedule</th>
                      <th className="pb-2 pr-3 font-medium">Redemptions (mo)</th>
                      <th className="pb-2 pr-3 font-medium">Status</th>
                      <th className="pb-2 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((c) => {
                      const st = campaignStatus(c);
                      return (
                        <tr key={c.id} className="border-t border-line/60 align-top">
                          <td className="py-2.5 pr-3">
                            <span className="font-medium">{c.name}</span>
                            {c.promo_code ? (
                              <span className="ml-2 rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-xs">{c.promo_code}</span>
                            ) : (
                              <span className="ml-2 text-xs text-faint">auto</span>
                            )}
                            {c.badge_label && (
                              <span className="ml-2 rounded-full bg-emerald-500 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
                                {c.badge_label}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 pr-3">{discountText(c)}</td>
                          <td className="max-w-[220px] py-2.5 pr-3 text-muted">{targetText(c, categories, items)}</td>
                          <td className="py-2.5 pr-3 text-muted">{scheduleText(c)}</td>
                          <td className="tnum py-2.5 pr-3">{c.month_redemptions ?? 0}</td>
                          <td className="py-2.5 pr-3">
                            <Pill tone={STATUS_TONE[st]}>{st}</Pill>
                          </td>
                          <td className="py-2.5">
                            <span className="flex gap-1.5">
                              <button
                                className={btnGhostCls}
                                onClick={() => { setEditor(formFromCampaign(c)); setEditorStep("form"); setError(null); }}
                              >
                                Edit
                              </button>
                              <button className={btnGhostCls} disabled={busy} onClick={() => void toggleActive(c)}>
                                {c.is_active ? "Deactivate" : "Activate"}
                              </button>
                              <button className={btnDangerCls} disabled={busy} onClick={() => void removeCampaign(c)}>
                                Delete
                              </button>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-3 text-xs text-faint">
              Month figures count paid orders in the current calendar month (Asia/Karachi trading days); voided or refunded orders stop counting.
            </p>
          </Card>
        </>
      ) : (
        <DealsTab overview={dealsOverview} />
      )}

      {editor && (
        <CampaignEditor
          form={editor}
          step={editorStep}
          categories={categories}
          items={items}
          itemQuery={itemQuery}
          busy={busy}
          onChange={(f) => setEditor(f)}
          onItemQuery={setItemQuery}
          onToPreview={() => {
            const invalid = validateForm(editor);
            if (invalid) { setError(invalid); return; }
            setError(null);
            setEditorStep("preview");
          }}
          onBack={() => setEditorStep("form")}
          onClose={() => { setEditor(null); setError(null); }}
          onConfirm={() => void confirmEditor()}
        />
      )}
    </div>
  );
}

function DealsTab({ overview }: { overview: DealsOverview | null }) {
  if (!overview) return <EmptyNote>Loading the deals overview…</EmptyNote>;
  return (
    <>
      <div className="mb-6 grid grid-cols-2 gap-4 xl:grid-cols-5">
        <StatCard label="Total deals" value={String(overview.totalDeals)} sub="Packages on the menu" icon={<IconPromotions className="h-5 w-5" />} />
        <StatCard label="Active deals" value={String(overview.activeDeals)} sub="Switched on" icon={<IconCheck className="h-5 w-5" />} />
        <StatCard label="Orders with deals · month" value={String(overview.monthOrdersWithDeals)} sub="Paid orders carrying a deal" icon={<IconReports className="h-5 w-5" />} />
        <StatCard label="Combo value listed" value={formatPaisa(overview.comboValueListedPaisa)} sub="Sum of active deal prices" icon={<IconClock className="h-5 w-5" />} />
        <StatCard
          label="Avg. savings per deal order"
          value={formatPaisa(overview.avgSavingsPerDealOrderPaisa)}
          sub={overview.topDeal ? `Top deal: ${overview.topDeal.name} (${overview.topDeal.orders} orders)` : "No deal sales this month"}
          icon={<IconPromotions className="h-5 w-5" />}
        />
      </div>
      <Card title="Deals · this month" action={<Link href="/menu/deals" className={btnGhostCls}>Manage deals →</Link>}>
        {overview.deals.length === 0 ? (
          <EmptyNote>No deals yet — create them under Menu → Deals; their performance will show here.</EmptyNote>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wider text-faint">
                  <th className="pb-2 pr-3 font-medium">Deal</th>
                  <th className="pb-2 pr-3 font-medium">Price</th>
                  <th className="pb-2 pr-3 font-medium">Status</th>
                  <th className="pb-2 pr-3 font-medium">Orders</th>
                  <th className="pb-2 pr-3 font-medium">Qty sold</th>
                  <th className="pb-2 pr-3 font-medium">Revenue</th>
                  <th className="pb-2 font-medium">Savings given</th>
                </tr>
              </thead>
              <tbody>
                {overview.deals.map((d) => (
                  <tr key={d.id} className="border-t border-line/60">
                    <td className="py-2.5 pr-3 font-medium">{d.name}</td>
                    <td className="tnum py-2.5 pr-3">{formatPaisa(d.price_paisa)}</td>
                    <td className="py-2.5 pr-3">
                      {!d.is_active ? (
                        <Pill tone={STATUS_TONE.Inactive}>Inactive</Pill>
                      ) : d.schedule_state === "expired" ? (
                        <Pill tone={STATUS_TONE.Expired}>Expired</Pill>
                      ) : d.schedule_state === "scheduled" ? (
                        <Pill tone={STATUS_TONE.Upcoming}>Scheduled</Pill>
                      ) : (
                        <Pill tone={STATUS_TONE.Active}>Active</Pill>
                      )}
                    </td>
                    <td className="tnum py-2.5 pr-3">{d.month_orders}</td>
                    <td className="tnum py-2.5 pr-3">{d.month_qty}</td>
                    <td className="tnum py-2.5 pr-3">{formatPaisa(d.month_revenue_paisa)}</td>
                    <td className="tnum py-2.5">
                      {formatPaisa(d.month_savings_paisa)}
                      {d.savings_estimated && <span className="ml-1 text-xs text-faint">(est.)</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs leading-relaxed text-faint">
          Savings = what a deal&apos;s items would have cost separately minus the deal price, per order.
          Prices are read from each order itself (the component prices stored when the sale was rung)
          {overview.monthSavingsOrdersEstimated > 0
            ? ` — except ${overview.monthSavingsOrdersEstimated} order(s) rung before those prices were stored, which use today's menu prices and are marked estimated.`
            : "."}{" "}
          Total savings given this month: {formatPaisa(overview.monthSavingsPaisa)} across {overview.monthSavingsOrdersExact + overview.monthSavingsOrdersEstimated} order(s).
        </p>
      </Card>
    </>
  );
}

function CampaignEditor({
  form, step, categories, items, itemQuery, busy,
  onChange, onItemQuery, onToPreview, onBack, onClose, onConfirm,
}: {
  form: FormState;
  step: "form" | "preview";
  categories: CategoryRow[];
  items: ItemRow[];
  itemQuery: string;
  busy: boolean;
  onChange: (f: FormState) => void;
  onItemQuery: (q: string) => void;
  onToPreview: () => void;
  onBack: () => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const set = (patch: Partial<FormState>) => onChange({ ...form, ...patch });
  const toggleTarget = (id: string) =>
    set({
      targetIds: form.targetIds.includes(id)
        ? form.targetIds.filter((x) => x !== id)
        : [...form.targetIds, id],
    });
  const badge = derivedBadge(form);
  const sampleItem = items[0];
  const filteredItems = items.filter(
    (i) => !itemQuery || i.name.toLowerCase().includes(itemQuery.toLowerCase()),
  );

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-panel p-6 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">
            {form.id ? "Edit campaign" : "New campaign"}
            {step === "preview" && <span className="ml-2 text-sm font-normal text-muted">— Preview</span>}
          </h2>
          <DialogCloseButton onClose={onClose} />
        </div>

        {step === "form" ? (
          <div className="mt-4 space-y-4">
            <Field label="Campaign name">
              <input className={inputCls} value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Happy Hour" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Discount type">
                <div className="flex gap-2">
                  {(["percent", "fixed"] as const).map((k) => (
                    <button
                      key={k}
                      onClick={() => set({ kind: k })}
                      className={`flex-1 rounded-lg border px-3 py-2 text-sm ${form.kind === k ? "border-emerald-500 bg-emerald-500/10" : "border-line"}`}
                    >
                      {k === "percent" ? "Percent %" : "Fixed Rs"}
                    </button>
                  ))}
                </div>
              </Field>
              <Field label={form.kind === "percent" ? "Percent off" : "Rupees off (per targeted line)"}>
                <input
                  className={inputCls}
                  inputMode="decimal"
                  value={form.value}
                  onChange={(e) => set({ value: e.target.value })}
                  placeholder={form.kind === "percent" ? "20" : "150"}
                />
              </Field>
            </div>

            <Field label="Applies to">
              <div className="flex gap-2">
                {(
                  [
                    { key: "all", label: "All items" },
                    { key: "categories", label: "Categories" },
                    { key: "items", label: "Specific items" },
                  ] as const
                ).map((o) => (
                  <button
                    key={o.key}
                    onClick={() => set({ targetType: o.key, targetIds: [] })}
                    className={`rounded-lg border px-3 py-2 text-sm ${form.targetType === o.key ? "border-emerald-500 bg-emerald-500/10" : "border-line"}`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </Field>
            {form.targetType === "categories" && (
              <div className="flex flex-wrap gap-2">
                {categories.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => toggleTarget(c.id)}
                    className={`rounded-lg px-3 py-1.5 text-sm ${form.targetIds.includes(c.id) ? "bg-emerald-500 text-white" : "border border-line text-muted"}`}
                  >
                    {c.name}
                  </button>
                ))}
                {categories.length === 0 && <p className="text-sm text-muted">No categories yet.</p>}
              </div>
            )}
            {form.targetType === "items" && (
              <div>
                <input
                  className={inputCls}
                  value={itemQuery}
                  onChange={(e) => onItemQuery(e.target.value)}
                  placeholder="Search items…"
                />
                <div className="mt-2 max-h-44 space-y-1 overflow-y-auto">
                  {filteredItems.map((i) => (
                    <label key={i.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-sm">
                      <input
                        type="checkbox"
                        checked={form.targetIds.includes(i.id)}
                        onChange={() => toggleTarget(i.id)}
                      />
                      <span className="flex-1">{i.name}</span>
                      <span className="tnum text-muted">{formatPaisa(i.price_paisa)}</span>
                    </label>
                  ))}
                  {filteredItems.length === 0 && <p className="text-sm text-muted">No items match.</p>}
                </div>
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Badge on till cards" hint="Shown on targeted items. Leave blank to use the derived label.">
                <input className={inputCls} value={form.badgeLabel} onChange={(e) => set({ badgeLabel: e.target.value })} placeholder={badge} maxLength={40} />
              </Field>
              <Field label="Promo code (optional)" hint="Blank = applies automatically. A code makes it coupon-style.">
                <input
                  className={`${inputCls} uppercase`}
                  value={form.promoCode}
                  onChange={(e) => set({ promoCode: e.target.value.toUpperCase() })}
                  placeholder="e.g. STUDENT20"
                  maxLength={40}
                />
              </Field>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Valid from (optional)">
                <input type="date" className={inputCls} value={form.validFrom} onChange={(e) => set({ validFrom: e.target.value })} />
              </Field>
              <Field label="Valid to (optional)">
                <input type="date" className={inputCls} value={form.validTo} onChange={(e) => set({ validTo: e.target.value })} />
              </Field>
              <Field label="From time (optional)">
                <input type="time" className={inputCls} value={form.timeFrom} onChange={(e) => set({ timeFrom: e.target.value })} />
              </Field>
              <Field label="To time (optional)">
                <input type="time" className={inputCls} value={form.timeTo} onChange={(e) => set({ timeTo: e.target.value })} />
              </Field>
            </div>
            <Field label="Days (none picked = every day)">
              <div className="flex flex-wrap gap-2">
                {WEEKDAYS.map((d) => {
                  const on = form.weekdayMask !== 0 && (form.weekdayMask & d.bit) !== 0;
                  return (
                    <button
                      key={d.bit}
                      onClick={() => set({ weekdayMask: on ? form.weekdayMask & ~d.bit : form.weekdayMask | d.bit })}
                      className={`rounded-lg px-3 py-1.5 text-sm ${on ? "bg-emerald-500 text-white" : "border border-line text-muted"}`}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.isActive} onChange={(e) => set({ isActive: e.target.checked })} />
              Active
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button className={btnGhostCls} onClick={onClose}>Cancel</button>
              <button className={btnCls} onClick={onToPreview}>Preview →</button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3 text-sm">
              Nothing is saved yet — check the campaign below, then Confirm to {form.id ? "save the changes" : "create it"}.
            </div>
            <dl className="grid grid-cols-[130px_1fr] gap-y-2 text-sm">
              <dt className="text-faint">Name</dt><dd className="font-medium">{form.name || "—"}</dd>
              <dt className="text-faint">Discount</dt>
              <dd>{form.kind === "percent" ? `${form.value}% off` : `Rs ${form.value} off per targeted line`}</dd>
              <dt className="text-faint">Applies to</dt>
              <dd>
                {form.targetType === "all"
                  ? "All items"
                  : form.targetIds
                      .map((id) =>
                        form.targetType === "categories"
                          ? categories.find((c) => c.id === id)?.name
                          : items.find((i) => i.id === id)?.name,
                      )
                      .filter(Boolean)
                      .join(", ")}
              </dd>
              <dt className="text-faint">How it applies</dt>
              <dd>{form.promoCode.trim() ? `Customer types the code ${form.promoCode.trim().toUpperCase()}` : "Automatically at the till"}</dd>
              <dt className="text-faint">Badge</dt><dd>{badge}</dd>
              <dt className="text-faint">Schedule</dt>
              <dd>
                {[
                  form.validFrom || form.validTo ? `${form.validFrom || "…"} → ${form.validTo || "…"}` : null,
                  form.weekdayMask ? WEEKDAYS.filter((d) => (form.weekdayMask & d.bit) !== 0).map((d) => d.label).join(" ") : null,
                  form.timeFrom || form.timeTo ? `${form.timeFrom}–${form.timeTo}` : null,
                ].filter(Boolean).join(" · ") || "Always"}
              </dd>
              <dt className="text-faint">Status</dt><dd>{form.isActive ? "Active" : "Inactive"}</dd>
            </dl>

            <div>
              <p className="mb-2 text-sm font-medium">On the till, a targeted card looks like this:</p>
              <div className="w-56 rounded-2xl border border-line bg-panel p-3 pb-4 shadow-md">
                <span className="till-mat relative block rounded-lg p-2.5 shadow-inner">
                  <span className="relative block aspect-[4/3] overflow-hidden rounded-xl">
                    <span
                      className="relative flex h-full w-full items-center justify-center"
                      style={{ background: tileToneBackground(sampleItem?.category_id ? categories.find((c) => c.id === sampleItem.category_id)?.name ?? null : null) }}
                    >
                      <span className="font-display text-[56px] font-extrabold leading-none text-white/60">
                        {(sampleItem?.name ?? "Item").charAt(0).toUpperCase()}
                      </span>
                      <span className="absolute inset-0 bg-gradient-to-t from-black/30 via-transparent to-white/[0.06]" />
                    </span>
                    {!form.promoCode.trim() && (
                      <span className="absolute bottom-2 left-2 rounded-full bg-emerald-500 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white shadow-md ring-1 ring-white/30">
                        {badge}
                      </span>
                    )}
                  </span>
                </span>
                <span className="block px-1.5 pt-3.5">
                  <span className="block text-base font-semibold text-ink">{sampleItem?.name ?? "Sample item"}</span>
                  <span className="tnum mt-1.5 block font-display text-[19px] font-extrabold leading-none text-emerald-400">
                    {formatPaisa(sampleItem?.price_paisa ?? 38000)}
                  </span>
                </span>
              </div>
              {form.promoCode.trim() && (
                <p className="mt-2 text-xs text-faint">Code campaigns show no badge — the card lights up only once the customer&apos;s code is typed at the till.</p>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button className={btnGhostCls} onClick={onBack}>← Edit</button>
              <button className={btnCls} disabled={busy} onClick={onConfirm}>
                {busy ? "Saving…" : form.id ? "Confirm changes" : "Confirm — create campaign"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
