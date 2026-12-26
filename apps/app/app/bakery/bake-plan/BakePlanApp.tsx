"use client";

// Bakery bake plan (164, Bakery P1) — "kal kitna banana hai": the
// suggestion comes from the last N days of sales minus what is
// already on the shelf; one tap creates the production orders.
// The owner can change any planned quantity before saving; a line
// with 0 planned bakes nothing. A raw-short line says plainly
// which raw material is short.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiGet, apiPost, errorText } from "@/lib/client";
import { BakeryPopup } from "@/lib/bakery-popup";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface SuggestionRow {
  recipeId: string;
  recipeName: string;
  finishedProductId: string;
  finishedProductName: string;
  yieldQty: number;
  yieldUnit: string;
  avgDailyQty: number;
  onHandQty: number;
  suggestedQty: number;
  rawShort: boolean;
  rawShortNote: string | null;
}

interface PlanLineRow {
  id: string;
  recipeId: string;
  recipeName: string;
  finishedProductId: string;
  finishedProductName: string;
  suggestedQty: number;
  plannedQty: number;
  avgDailyQty: number;
  onHandQty: number;
  rawShort: boolean;
  rawShortNote: string | null;
}

interface RecipeDetailRow {
  id: string;
  name: string;
  departmentId: string | null;
  departmentName: string | null;
  yieldQty: number;
  lines: Array<{
    ingredientProductId: string;
    ingredientName: string;
    qtyPerYield: number;
    unit: string;
  }>;
}

interface DepartmentBreakdownRow {
  productId: string;
  productName: string;
  unit: string;
  departmentId: string;
  departmentName: string;
  balanceQty: number;
}

interface RawMaterialRow {
  productId: string;
  name: string;
}

interface PlanRow {
  id: string;
  planDate: string;
  status: string;
  createdAt: string | null;
  lines: PlanLineRow[];
}

function tomorrow(): string {
  return new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function fmtQty(q: number): string {
  return Number.isInteger(q) ? String(q) : q.toFixed(2).replace(/\.?0+$/, "");
}

export default function BakePlanApp() {
  const [planDate, setPlanDate] = useState(tomorrow());
  const [suggestions, setSuggestions] = useState<SuggestionRow[]>([]);
  const [bakePlanEnabled, setBakePlanEnabled] = useState(true);
  const [lookbackDays, setLookbackDays] = useState(7);
  const [planned, setPlanned] = useState<Record<string, string>>({});
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Section balance vs need (169): the recipe's department and its
  // raw-material balances, so a short line can raise a demand in
  // one tap.
  const [recipes, setRecipes] = useState<RecipeDetailRow[]>([]);
  const [breakdown, setBreakdown] = useState<DepartmentBreakdownRow[]>([]);
  const [materialNames, setMaterialNames] = useState<Record<string, string>>({});

  // Raise-demand popup — opened from a short line's "Raise demand"
  // button, on this page (no trip to the Demands page). The demand
  // goes to the recipe's own section, for the short material only.
  const [raiseFor, setRaiseFor] = useState<{
    productId: string;
    name: string;
    unit: string;
    departmentId: string;
    departmentName: string;
    need: number;
    have: number;
  } | null>(null);
  const [raiseQty, setRaiseQty] = useState("");
  const [raiseUrgency, setRaiseUrgency] = useState<
    "normal" | "running_low" | "finished"
  >("running_low");
  const [popupError, setPopupError] = useState<string | null>(null);

  // Apply / cancel confirm popup for a saved plan.
  const [planAction, setPlanAction] = useState<{
    kind: "apply" | "cancel";
    id: string;
    date: string;
  } | null>(null);

  const loadSectionData = useCallback(async () => {
    try {
      const r = await apiGet<{ recipes: RecipeDetailRow[] }>("/api/bakery/recipes");
      setRecipes(r.recipes ?? []);
    } catch {
      setRecipes([]);
    }
    try {
      const m = await apiGet<{
        materials: RawMaterialRow[];
        breakdown?: DepartmentBreakdownRow[];
      }>("/api/bakery/raw-materials?breakdown=1");
      setBreakdown(m.breakdown ?? []);
      const names: Record<string, string> = {};
      for (const x of m.materials ?? []) names[x.productId] = x.name;
      setMaterialNames(names);
    } catch {
      setBreakdown([]);
      setMaterialNames({});
    }
  }, []);

  useEffect(() => {
    loadSectionData();
  }, [loadSectionData]);

  const loadSuggestions = useCallback(async (date: string) => {
    const data = await apiGet<{
      planDate: string;
      bakePlanEnabled: boolean;
      lookbackDays: number;
      suggestions: SuggestionRow[];
    }>(`/api/bakery/bake-plan/suggest?planDate=${date}`);
    setSuggestions(data.suggestions);
    setBakePlanEnabled(data.bakePlanEnabled);
    setLookbackDays(data.lookbackDays);
    const next: Record<string, string> = {};
    for (const s of data.suggestions) next[s.recipeId] = String(s.suggestedQty);
    setPlanned(next);
  }, []);

  const loadPlans = useCallback(async () => {
    const data = await apiGet<{ plans: PlanRow[] }>("/api/bakery/bake-plan");
    setPlans(data.plans);
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      await Promise.all([loadSuggestions(planDate), loadPlans()]);
    } catch (e) {
      setError(errorText(e, "Could not load the bake plan"));
    } finally {
      setLoaded(true);
    }
  }, [planDate, loadSuggestions, loadPlans]);

  useEffect(() => {
    load();
  }, [load]);

  async function savePlan(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const lines = suggestions.map((s) => ({
        recipeId: s.recipeId,
        plannedQty: Number(planned[s.recipeId] ?? s.suggestedQty) || 0,
      }));
      const data = await apiPost<{ plan: PlanRow }>("/api/bakery/bake-plan", {
        planDate,
        lines,
      });
      setNotice(`Bake plan for ${data.plan.planDate} is saved — apply it to create the production orders.`);
      await loadPlans();
    } catch (e2) {
      setError(errorText(e2, "Could not save the bake plan"));
    } finally {
      setBusy(false);
    }
  }

  function openRaiseDemand(
    short: { productId: string; name: string; unit: string; need: number; have: number },
    departmentId: string,
    departmentName: string,
  ) {
    setPopupError(null);
    setRaiseFor({ ...short, departmentId, departmentName });
    const shortfall = Math.round((short.need - short.have) * 1000) / 1000;
    setRaiseQty(shortfall > 0 ? String(shortfall) : "");
    setRaiseUrgency("running_low");
  }

  async function submitRaiseDemand() {
    if (!raiseFor) return;
    const n = Number(raiseQty);
    if (!Number.isFinite(n) || n <= 0) {
      setPopupError("Enter a quantity greater than zero");
      return;
    }
    setPopupError(null);
    setBusy(true);
    try {
      // Same create payload as the Demands page raise popup.
      await apiPost("/api/bakery/demands", {
        departmentId: raiseFor.departmentId,
        lines: [
          {
            rawMaterialProductId: raiseFor.productId,
            qtyRequested: n,
            urgency: raiseUrgency,
          },
        ],
      });
      setNotice(
        `Demand raised for ${raiseFor.departmentName} — ${raiseFor.name}, ${fmtQty(n)} ${raiseFor.unit}. It is waiting for a decision on the Demands page.`,
      );
      setRaiseFor(null);
      await loadSectionData();
    } catch (e) {
      setPopupError(errorText(e, "Could not raise the demand"));
    } finally {
      setBusy(false);
    }
  }

  async function submitPlanAction() {
    if (!planAction) return;
    setPopupError(null);
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      if (planAction.kind === "apply") {
        await apiPost(`/api/bakery/bake-plan/${planAction.id}/apply`, {});
        setNotice(
          `Production orders for ${planAction.date} are created — see them in Production.`,
        );
      } else {
        await apiPost(`/api/bakery/bake-plan/${planAction.id}/cancel`, {});
        setNotice("Bake plan cancelled.");
      }
      setPlanAction(null);
      await loadPlans();
    } catch (e) {
      setPopupError(
        errorText(
          e,
          planAction.kind === "apply"
            ? "Could not apply the bake plan"
            : "Could not cancel the bake plan",
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  const q = search.trim().toLowerCase();
  const visible = suggestions.filter(
    (s) =>
      q === "" ||
      s.recipeName.toLowerCase().includes(q) ||
      s.finishedProductName.toLowerCase().includes(q),
  );
  const existing = plans.find((p) => p.planDate === planDate);
  const recipeById = new Map(recipes.map((r) => [r.id, r]));
  const balanceByKey = new Map(
    breakdown.map((b) => [`${b.departmentId}|${b.productId}`, b.balanceQty]),
  );

  /** Per-line section check: for the planned quantity, what the
   * recipe's section holds vs what the bake needs — and which
   * materials are short, each with a one-tap Raise demand link. */
  function sectionCheck(s: SuggestionRow): {
    departmentName: string | null;
    shorts: Array<{ productId: string; name: string; unit: string; need: number; have: number }>;
  } {
    const recipe = recipeById.get(s.recipeId);
    if (!recipe || !recipe.departmentId) {
      return { departmentName: recipe?.departmentName ?? null, shorts: [] };
    }
    const plannedQty = Number(planned[s.recipeId] ?? s.suggestedQty) || 0;
    const shorts: Array<{ productId: string; name: string; unit: string; need: number; have: number }> = [];
    if (recipe.yieldQty > 0 && plannedQty > 0) {
      for (const line of recipe.lines) {
        const need = Math.round(((line.qtyPerYield * plannedQty) / recipe.yieldQty) * 1000) / 1000;
        const have = balanceByKey.get(`${recipe.departmentId}|${line.ingredientProductId}`) ?? 0;
        if (have < need) {
          shorts.push({
            productId: line.ingredientProductId,
            name: line.ingredientName || materialNames[line.ingredientProductId] || "Raw material",
            unit: line.unit,
            need,
            have,
          });
        }
      }
    }
    return { departmentName: recipe.departmentName, shorts };
  }

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Bake Plan"
        subtitle="Tomorrow's bake, from yesterday's sales. Check the quantities, save the plan, then create the production orders."
        back="sidebar"
      />
      {loaded && bakePlanEnabled ? (
        <div className="flex flex-wrap items-center gap-2 py-2">
          <Pill tone="neutral">{suggestions.length} recipes suggested</Pill>
          <Pill tone={plans.filter((p) => p.status === "draft").length > 0 ? "amber" : "neutral"}>
            {plans.filter((p) => p.status === "draft").length} draft plan
            {plans.filter((p) => p.status === "draft").length === 1 ? "" : "s"} waiting
          </Pill>
          <span className="text-sm text-ink2">
            Set the bake quantities below, then press Save bake plan.
          </span>
        </div>
      ) : null}
      <div className="retail-scroll">
      <ErrorBox error={error} />
      {notice && (
        <div className="mb-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700">
          {notice}
        </div>
      )}
      {!loaded ? (
        <EmptyNote>Loading…</EmptyNote>
      ) : !bakePlanEnabled ? (
        <Card title="Bake plan is switched off">
          <p className="text-sm text-ink2">
            The bake plan is switched off. Switch it on in Bakery Settings to
            see tomorrow&apos;s suggestion here.
          </p>
        </Card>
      ) : (
        <>
          <Card title="Bake plan">
            <form onSubmit={savePlan}>
              <div className="mb-4 flex flex-wrap items-end gap-3">
                <Field label="Bake day">
                  <input
                    type="date"
                    className={inputCls}
                    value={planDate}
                    onChange={(e) => setPlanDate(e.target.value)}
                  />
                </Field>
                <Field label="Find a recipe">
                  <input
                    type="search"
                    className={inputCls}
                    placeholder="Search recipes…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </Field>
                <span className="pb-2 text-sm text-ink2">
                  Average of the last {lookbackDays} days, minus what is already
                  on the shelf.
                </span>
              </div>
              {existing && existing.status === "draft" && (
                <p className="mb-3 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-700">
                  A draft plan already exists for {planDate}. Saving again will
                  be refused — open the draft below and apply or cancel it.
                </p>
              )}
              {visible.length === 0 ? (
                <EmptyNote>
                  No active recipes yet — add a recipe first, then the bake plan
                  can suggest quantities.
                </EmptyNote>
              ) : (
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={theadCls}>
                      <tr>
                        <th className={thCls}>Recipe</th>
                        <th className={thNumCls}>Sold / day</th>
                        <th className={thNumCls}>On hand</th>
                        <th className={thNumCls}>Suggested</th>
                        <th className={thNumCls}>Bake this many</th>
                        <th className={thCls}>Raw material</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((s) => (
                        <tr key={s.recipeId} className={trCls}>
                          <td className={tdCls}>
                            <div className="font-medium">{s.recipeName}</div>
                            <div className="text-xs text-ink2">
                              {s.finishedProductName} · one batch makes{" "}
                              {fmtQty(s.yieldQty)} {s.yieldUnit}
                            </div>
                          </td>
                          <td className={tdNumCls}>{fmtQty(s.avgDailyQty)}</td>
                          <td className={tdNumCls}>{fmtQty(s.onHandQty)}</td>
                          <td className={tdNumCls}>{fmtQty(s.suggestedQty)}</td>
                          <td className={tdNumCls}>
                            <input
                              type="number"
                              min={0}
                              step="0.001"
                              className={`${inputCls} w-24 text-right`}
                              value={planned[s.recipeId] ?? String(s.suggestedQty)}
                              onChange={(e) =>
                                setPlanned((p) => ({
                                  ...p,
                                  [s.recipeId]: e.target.value,
                                }))
                              }
                              aria-label={`Bake quantity for ${s.recipeName}`}
                            />
                          </td>
                          <td className={tdCls}>
                            {s.rawShort ? (
                              <span className="text-amber-700">{s.rawShortNote}</span>
                            ) : (
                              <span className="text-ink2">Enough in stock</span>
                            )}
                            {(() => {
                              const check = sectionCheck(s);
                              if (!check.departmentName) {
                                return (
                                  <div className="text-xs text-ink2">
                                    No section — this recipe has no department yet.
                                  </div>
                                );
                              }
                              if (check.shorts.length === 0) {
                                return (
                                  <div className="text-xs text-ink2">
                                    {check.departmentName} section: enough for this bake.
                                  </div>
                                );
                              }
                              const deptId = recipeById.get(s.recipeId)?.departmentId ?? "";
                              return (
                                <div className="text-xs">
                                  <div className="font-medium">{check.departmentName} section short:</div>
                                  {check.shorts.map((short) => (
                                    <div key={short.productId} className="text-amber-700">
                                      {short.name} — need {fmtQty(short.need)} {short.unit}, have{" "}
                                      {fmtQty(short.have)} {short.unit}{" "}
                                      <button
                                        type="button"
                                        className="font-semibold underline"
                                        onClick={() =>
                                          openRaiseDemand(
                                            short,
                                            deptId,
                                            check.departmentName ?? "the section",
                                          )
                                        }
                                      >
                                        Raise demand
                                      </button>
                                    </div>
                                  ))}
                                </div>
                              );
                            })()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="mt-4 flex gap-2">
                <button type="submit" className={btnCls} disabled={busy || visible.length === 0}>
                  {busy ? "Saving…" : "Save bake plan"}
                </button>
                <button
                  type="button"
                  className={btnGhostCls}
                  disabled={busy}
                  onClick={() => {
                    const next: Record<string, string> = {};
                    for (const s of suggestions) next[s.recipeId] = String(s.suggestedQty);
                    setPlanned(next);
                  }}
                >
                  Reset to suggested
                </button>
              </div>
            </form>
          </Card>

          <Card title="Saved plans">
            {plans.length === 0 ? (
              <EmptyNote>No bake plans yet.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Bake day</th>
                      <th className={thCls}>Status</th>
                      <th className={thCls}>Lines</th>
                      <th className={thCls}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plans.map((p) => (
                      <tr key={p.id} className={trCls}>
                        <td className={tdCls}>{p.planDate}</td>
                        <td className={tdCls}>
                          <Pill
                            tone={
                              p.status === "applied"
                                ? "green"
                                : p.status === "cancelled"
                                  ? "red"
                                  : "amber"
                            }
                          >
                            {p.status}
                          </Pill>
                        </td>
                        <td className={tdCls}>
                          {p.lines
                            .map((l) => `${l.recipeName} × ${fmtQty(l.plannedQty)}`)
                            .join(", ")}
                        </td>
                        <td className={tdCls}>
                          {p.status === "draft" && (
                            <span className="flex gap-2">
                              <button
                                type="button"
                                className={btnCls}
                                disabled={busy}
                                onClick={() => {
                                  setPopupError(null);
                                  setPlanAction({ kind: "apply", id: p.id, date: p.planDate });
                                }}
                              >
                                Create production orders
                              </button>
                              <button
                                type="button"
                                className={btnDangerCls}
                                disabled={busy}
                                onClick={() => {
                                  setPopupError(null);
                                  setPlanAction({ kind: "cancel", id: p.id, date: p.planDate });
                                }}
                              >
                                Cancel
                              </button>
                            </span>
                          )}
                          {p.status === "applied" && (
                            <span className="text-ink2">
                              Production orders are in Production.
                            </span>
                          )}
                        </td>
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

      {raiseFor ? (
        <BakeryPopup
          title={`Raise a demand — ${raiseFor.departmentName}`}
          subtitle="Ask Production for this raw material, from this page. The owner or supervisor decides, then issues it from the store room."
          onClose={() => setRaiseFor(null)}
          onSubmit={() => void submitRaiseDemand()}
          submitLabel="Raise demand"
          busy={busy}
          error={popupError}
        >
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0 }}>
              {raiseFor.name} — this bake needs{" "}
              <strong>
                {fmtQty(raiseFor.need)} {raiseFor.unit}
              </strong>
              , the section holds{" "}
              <strong>
                {fmtQty(raiseFor.have)} {raiseFor.unit}
              </strong>
              .
            </p>
            <Field label={`Quantity (${raiseFor.unit})`}>
              <input
                className={inputCls}
                type="number"
                min="0.001"
                step="0.001"
                value={raiseQty}
                onChange={(e) => setRaiseQty(e.target.value)}
                autoFocus
              />
            </Field>
            <Field label="Urgency">
              <select
                className={selectCls}
                value={raiseUrgency}
                onChange={(e) =>
                  setRaiseUrgency(e.target.value as typeof raiseUrgency)
                }
              >
                <option value="normal">Normal</option>
                <option value="running_low">Running low</option>
                <option value="finished">Finished</option>
              </select>
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {planAction ? (
        <BakeryPopup
          title={
            planAction.kind === "apply"
              ? `Create production orders for ${planAction.date}?`
              : `Cancel the bake plan for ${planAction.date}?`
          }
          subtitle={
            planAction.kind === "apply"
              ? "One production order is created for every line in this plan, ready to start in Production."
              : "This plan is closed and creates no production orders. The saved quantities are kept in the plan history."
          }
          onClose={() => setPlanAction(null)}
          onSubmit={() => void submitPlanAction()}
          submitLabel={
            planAction.kind === "apply"
              ? "Create production orders"
              : "Cancel this plan"
          }
          busy={busy}
          error={popupError}
        >
          <p style={{ margin: 0 }}>
            {planAction.kind === "apply"
              ? "Check the plan lines above first — after this, bakers can start these orders."
              : "You can make a new plan for this day after cancelling."}
          </p>
        </BakeryPopup>
      ) : null}
    </div>
  );
}
