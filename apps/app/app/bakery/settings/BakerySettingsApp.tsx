"use client";

// Bakery settings (164, Bakery P1) — every P1 feature switchable +
// tuned per tenant, nothing hard-coded for one bakery. Owner only:
// changing a setting changes what the whole bakery sees.
// NOTE (merge flag): the parallel karkhana-simplify branch created
// the same /bakery/settings page + /api/bakery/settings route for
// the karkhana custom-field definitions — the merge must combine
// the two into ONE settings page with two sections.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, apiGet, errorText } from "@/lib/client";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  btnCls,
  inputCls,
  selectCls,
} from "../../components/ui";

interface P1Settings {
  bakery_bake_plan_enabled: boolean;
  bakery_bake_plan_lookback_days: number;
  bakery_cake_matrix_enabled: boolean;
  bakery_cake_pricing_basis: "per_kg" | "per_serving";
  bakery_daily_cake_limit: number;
  bakery_delivery_enabled: boolean;
  bakery_labour_rate_paisa_per_hour: number;
  bakery_overhead_percent: number;
  bakery_leftover_enabled: boolean;
}

/** Demand settings (169): how karigar demands are decided. */
interface DemandSettings {
  approvalMode: "required" | "auto_under_limit";
  autoApproveLimitPaisa: number | null;
  shortfallRedemand: boolean;
  sectionStockVisibleToKarigar: boolean;
}

export default function BakerySettingsApp() {
  const [settings, setSettings] = useState<P1Settings | null>(null);
  const [demandSettings, setDemandSettings] = useState<DemandSettings | null>(null);
  const [demandBusy, setDemandBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await apiGet<{ settings: P1Settings; demandSettings?: DemandSettings }>(
        "/api/bakery/settings",
      );
      setSettings(data.settings);
      setDemandSettings(data.demandSettings ?? null);
    } catch (e) {
      setError(errorText(e, "Could not load Bakery Settings"));
    } finally {
      setLoaded(true);
    }
  }, []);

  async function saveDemand() {
    if (!demandSettings) return;
    setError(null);
    setNotice(null);
    setDemandBusy(true);
    try {
      const body: Record<string, unknown> = {
        approvalMode: demandSettings.approvalMode,
        shortfallRedemand: demandSettings.shortfallRedemand,
        sectionStockVisibleToKarigar: demandSettings.sectionStockVisibleToKarigar,
      };
      // The API only takes a positive rupee limit; an empty field
      // leaves the stored limit alone (there is no "clear" — the
      // mode switch to Required turns auto-approve off).
      if (demandSettings.autoApproveLimitPaisa !== null) {
        body.autoApproveLimitRupees = demandSettings.autoApproveLimitPaisa / 100;
      }
      const data = await api<{ demandSettings: DemandSettings }>("/api/bakery/settings", {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setDemandSettings(data.demandSettings);
      setNotice("Demand settings saved.");
    } catch (e2) {
      setError(errorText(e2, "Could not save demand settings"));
    } finally {
      setDemandBusy(false);
    }
  }

  useEffect(() => {
    load();
  }, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const data = await api<{ settings: P1Settings }>("/api/bakery/settings", {
        method: "PATCH",
        body: JSON.stringify({
          bakery_bake_plan_enabled: settings.bakery_bake_plan_enabled,
          bakery_bake_plan_lookback_days: settings.bakery_bake_plan_lookback_days,
          bakery_cake_matrix_enabled: settings.bakery_cake_matrix_enabled,
          bakery_cake_pricing_basis: settings.bakery_cake_pricing_basis,
          bakery_daily_cake_limit: settings.bakery_daily_cake_limit,
          bakery_delivery_enabled: settings.bakery_delivery_enabled,
          bakery_labour_rate_paisa_per_hour: settings.bakery_labour_rate_paisa_per_hour,
          bakery_overhead_percent: settings.bakery_overhead_percent,
          bakery_leftover_enabled: settings.bakery_leftover_enabled,
        }),
      });
      setSettings(data.settings);
      setNotice("Bakery Settings saved.");
    } catch (e2) {
      setError(errorText(e2, "Could not save Bakery Settings"));
    } finally {
      setBusy(false);
    }
  }

  const set = <K extends keyof P1Settings>(key: K, value: P1Settings[K]) =>
    setSettings((s) => (s ? { ...s, [key]: value } : s));

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Bakery Settings"
        subtitle="Every new bakery feature, switched on or off and tuned for this bakery — no code changes."
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
      />
      <div className="retail-scroll">
      <ErrorBox error={error} />
      {notice && (
        <div className="mb-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700">
          {notice}
        </div>
      )}
      {!loaded ? (
        <EmptyNote>Loading…</EmptyNote>
      ) : !settings ? (
        <EmptyNote>Could not load Bakery Settings.</EmptyNote>
      ) : (
        <form onSubmit={save}>
          <Card title="Bake plan">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Bake plan on or off" hint="Off hides the Bake Plan page.">
                <select
                  className={selectCls}
                  value={settings.bakery_bake_plan_enabled ? "on" : "off"}
                  onChange={(e) => set("bakery_bake_plan_enabled", e.target.value === "on")}
                >
                  <option value="on">On — suggest tomorrow&apos;s bake</option>
                  <option value="off">Off</option>
                </select>
              </Field>
              <Field
                label="Look back how many days?"
                hint="The suggestion averages sales over this many days."
              >
                <input
                  type="number"
                  min={1}
                  max={30}
                  step={1}
                  className={inputCls}
                  value={settings.bakery_bake_plan_lookback_days}
                  onChange={(e) => set("bakery_bake_plan_lookback_days", Number(e.target.value) || 7)}
                />
              </Field>
            </div>
          </Card>

          <Card title="Custom cakes">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Cake matrix on or off" hint="Off hides the Custom Cakes page and refuses custom-cake orders.">
                <select
                  className={selectCls}
                  value={settings.bakery_cake_matrix_enabled ? "on" : "off"}
                  onChange={(e) => set("bakery_cake_matrix_enabled", e.target.value === "on")}
                >
                  <option value="on">On — price cakes from the matrix</option>
                  <option value="off">Off</option>
                </select>
              </Field>
              <Field
                label="Quote cakes per kg or per serving?"
                hint="The whole-cake price never changes — this only picks the quote shown beside it."
              >
                <select
                  className={selectCls}
                  value={settings.bakery_cake_pricing_basis}
                  onChange={(e) =>
                    set(
                      "bakery_cake_pricing_basis",
                      e.target.value as "per_kg" | "per_serving",
                    )
                  }
                >
                  <option value="per_kg">Per kg</option>
                  <option value="per_serving">Per serving</option>
                </select>
              </Field>
              <Field
                label="Custom cakes per day (0 = no limit)"
                hint="When the day is full, new custom cakes are refused with a plain message."
              >
                <input
                  type="number"
                  min={0}
                  max={1000}
                  step={1}
                  className={inputCls}
                  value={settings.bakery_daily_cake_limit}
                  onChange={(e) => set("bakery_daily_cake_limit", Number(e.target.value) || 0)}
                />
              </Field>
            </div>
          </Card>

          <Card title="Delivery">
            <Field label="Delivery on or off" hint="Off hides the Deliveries page.">
              <select
                className={selectCls}
                value={settings.bakery_delivery_enabled ? "on" : "off"}
                onChange={(e) => set("bakery_delivery_enabled", e.target.value === "on")}
              >
                <option value="on">On — our own riders deliver</option>
                <option value="off">Off</option>
              </select>
            </Field>
          </Card>

          <Card title="True cost">
            <p className="mb-3 text-sm text-ink2">
              The true cost of a recipe is ingredients + karigar time +
              packaging + overhead. Set the karigar rate and the overhead
              here — recipes show their true cost right away.
            </p>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Karigar rate (Rs per hour)" hint="0 = karigar time is not costed.">
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  className={inputCls}
                  value={settings.bakery_labour_rate_paisa_per_hour / 100}
                  onChange={(e) =>
                    set(
                      "bakery_labour_rate_paisa_per_hour",
                      Math.round(Number(e.target.value || 0) * 100),
                    )
                  }
                />
              </Field>
              <Field label="Overhead (%)" hint="Percent of ingredients + labour + packaging.">
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.1"
                  className={inputCls}
                  value={settings.bakery_overhead_percent}
                  onChange={(e) => set("bakery_overhead_percent", Number(e.target.value) || 0)}
                />
              </Field>
            </div>
          </Card>

          <Card title="Leftovers">
            <Field label="Leftover write-off on or off" hint="Off hides the Leftovers page.">
              <select
                className={selectCls}
                value={settings.bakery_leftover_enabled ? "on" : "off"}
                onChange={(e) => set("bakery_leftover_enabled", e.target.value === "on")}
              >
                <option value="on">On — close the day with a write-off</option>
                <option value="off">Off</option>
              </select>
            </Field>
          </Card>

          <div className="mt-4">
            <button type="submit" className={btnCls} disabled={busy}>
              {busy ? "Saving…" : "Save Bakery Settings"}
            </button>
          </div>
        </form>
      )}
      {demandSettings ? (
        <Card title="Demand settings">
          <p className="mb-3 text-sm text-ink2">
            How karigar demands are decided. A karigar raises a demand for their own section;
            the owner or supervisor approves it (trimming quantities if needed), then issues
            it from the karkhana godown.
          </p>
          <div className="grid gap-4 md:grid-cols-2">
            <Field
              label="Approval"
              hint="Required means a person decides every demand. Auto-approve under a limit approves small demands on its own; bigger ones still need a person."
            >
              <select
                className={selectCls}
                value={demandSettings.approvalMode}
                onChange={(e) =>
                  setDemandSettings({
                    ...demandSettings,
                    approvalMode: e.target.value as DemandSettings["approvalMode"],
                  })
                }
              >
                <option value="required">Required — a person decides every demand</option>
                <option value="auto_under_limit">Auto-approve under a limit</option>
              </select>
            </Field>
            <Field
              label="Auto-approve limit (Rs)"
              hint="Demands worth less than this are approved automatically. Empty leaves the stored limit alone."
            >
              <input
                type="number"
                min={0}
                step="0.01"
                className={inputCls}
                value={
                  demandSettings.autoApproveLimitPaisa === null
                    ? ""
                    : demandSettings.autoApproveLimitPaisa / 100
                }
                onChange={(e) => {
                  const v = e.target.value.trim();
                  setDemandSettings({
                    ...demandSettings,
                    autoApproveLimitPaisa:
                      v === "" ? null : Math.round(Number(v || 0) * 100),
                  });
                }}
              />
            </Field>
            <Field label="Shortfall re-demand" hint="When an issue falls short, offer a one-tap re-demand of what is missing.">
              <select
                className={selectCls}
                value={demandSettings.shortfallRedemand ? "on" : "off"}
                onChange={(e) =>
                  setDemandSettings({
                    ...demandSettings,
                    shortfallRedemand: e.target.value === "on",
                  })
                }
              >
                <option value="on">On — offer the re-demand</option>
                <option value="off">Off</option>
              </select>
            </Field>
            <Field
              label="Karigar sees section stock"
              hint="A karigar sees their own section's quantities. Money values are never shown to a karigar, whatever this says."
            >
              <select
                className={selectCls}
                value={demandSettings.sectionStockVisibleToKarigar ? "on" : "off"}
                onChange={(e) =>
                  setDemandSettings({
                    ...demandSettings,
                    sectionStockVisibleToKarigar: e.target.value === "on",
                  })
                }
              >
                <option value="on">On — quantities visible</option>
                <option value="off">Off — hidden</option>
              </select>
            </Field>
          </div>
          <div className="mt-4">
            <button type="button" className={btnCls} disabled={demandBusy} onClick={() => void saveDemand()}>
              {demandBusy ? "Saving…" : "Save demand settings"}
            </button>
          </div>
        </Card>
      ) : null}
      </div>
    </div>
  );
}
