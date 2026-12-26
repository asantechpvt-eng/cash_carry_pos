"use client";

// Custom cakes (164, Bakery P1) — the Cake Matrix: size × tiers ×
// filling × decoration → automatic price, plus a daily cake limit
// and pickup time slots. The price calculator quotes a cake
// exactly as an order would be priced (server-side, never from
// the screen). Sizes, options and slots are all editable here —
// deactivating one never deletes history, old orders keep their
// snapshot.

import { useCallback, useEffect, useState } from "react";
import { api, apiGet, apiPost, errorText } from "@/lib/client";
import { BakeryPopup } from "@/lib/bakery-popup";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  btnCls,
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

interface CakeSizeRow {
  id: string;
  name: string;
  weightKg: number;
  servings: number;
  basePricePaisa: number;
  isActive: boolean;
  sortOrder: number;
}

interface CakeOptionRow {
  id: string;
  kind: string;
  name: string;
  pricePaisa: number;
  priceMode: string;
  isActive: boolean;
  sortOrder: number;
}

interface PickupSlotRow {
  id: string;
  label: string;
  startTime: string;
  endTime: string;
  maxOrders: number;
  isActive: boolean;
  sortOrder: number;
}

interface PriceBreakdown {
  sizeName: string;
  weightKg: number;
  servings: number;
  basePricePaisa: number;
  tierPricePaisa: number;
  fillingPricePaisa: number;
  decorationPricePaisa: number;
  totalPaisa: number;
  perUnitPaisa: number;
  perUnitLabel: string;
}

function rs(paisa: number | null | undefined): string {
  if (paisa === null || paisa === undefined) return "—";
  return `Rs ${(paisa / 100).toLocaleString("en-PK")}`;
}

function rs2(paisa: number): string {
  return `Rs ${(paisa / 100).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const kindLabel: Record<string, string> = {
  tier: "Tiers",
  filling: "Fillings",
  decoration: "Decorations",
};

export default function CakesApp() {
  const [sizes, setSizes] = useState<CakeSizeRow[]>([]);
  const [options, setOptions] = useState<CakeOptionRow[]>([]);
  const [slots, setSlots] = useState<PickupSlotRow[]>([]);
  const [pricingBasis, setPricingBasis] = useState("per_kg");
  const [dailyCakeLimit, setDailyCakeLimit] = useState(5);
  const [cakeMatrixEnabled, setCakeMatrixEnabled] = useState(true);
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [popupError, setPopupError] = useState<string | null>(null);
  // Every action on this page finishes in one of these popups — no
  // inline add/edit forms in the tables, no navigation away.
  const [popup, setPopup] = useState<
    | "price"
    | "addSize"
    | "addOption"
    | "addSlot"
    | "editSize"
    | "editOption"
    | "editSlot"
    | null
  >(null);

  // Price calculator state
  const [calcSizeId, setCalcSizeId] = useState("");
  const [calcTiers, setCalcTiers] = useState<string[]>([]);
  const [calcFillings, setCalcFillings] = useState<string[]>([]);
  const [calcDecorations, setCalcDecorations] = useState<string[]>([]);
  const [calcDate, setCalcDate] = useState("");
  const [calcSlotId, setCalcSlotId] = useState("");
  const [quote, setQuote] = useState<PriceBreakdown | null>(null);
  const [quoteInfo, setQuoteInfo] = useState<{
    customCakesBooked?: number;
    dailyLimitReached?: boolean;
    pickupSlot?: { label: string; booked: number; maxOrders: number; full: boolean } | null;
  } | null>(null);

  // Add forms
  const [sizeForm, setSizeForm] = useState({ name: "", weightKg: "", servings: "", basePrice: "" });
  const [optionForm, setOptionForm] = useState({ kind: "tier", name: "", price: "", priceMode: "flat" });
  const [slotForm, setSlotForm] = useState({ label: "", startTime: "16:00", endTime: "17:00", maxOrders: "5" });
  const [editingSize, setEditingSize] = useState<string | null>(null);
  const [editingOption, setEditingOption] = useState<string | null>(null);
  const [editingSlot, setEditingSlot] = useState<string | null>(null);
  const [editPrice, setEditPrice] = useState("");
  const [editName, setEditName] = useState("");

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await apiGet<{
        sizes: CakeSizeRow[];
        options: CakeOptionRow[];
        slots: PickupSlotRow[];
        cakeMatrixEnabled: boolean;
        pricingBasis: string;
        dailyCakeLimit: number;
      }>("/api/bakery/cake-matrix");
      setSizes(data.sizes);
      setOptions(data.options);
      setSlots(data.slots);
      setCakeMatrixEnabled(data.cakeMatrixEnabled);
      setPricingBasis(data.pricingBasis);
      setDailyCakeLimit(data.dailyCakeLimit);
      if (!calcSizeId && data.sizes.length > 0) {
        const first = data.sizes.find((s) => s.isActive) ?? data.sizes[0];
        setCalcSizeId(first.id);
      }
    } catch (e) {
      setError(errorText(e, "Could not load the cake matrix"));
    } finally {
      setLoaded(true);
    }
  }, [calcSizeId]);

  useEffect(() => {
    load();
  }, [load]);

  function toggle(list: string[], id: string, set: (v: string[]) => void) {
    set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  }

  async function getPrice() {
    setPopupError(null);
    setNotice(null);
    setQuote(null);
    setQuoteInfo(null);
    setBusy(true);
    try {
      const data = await apiPost<{
        breakdown: PriceBreakdown;
        customCakesBooked?: number;
        dailyLimitReached?: boolean;
        pickupSlot?: { label: string; booked: number; maxOrders: number; full: boolean } | null;
      }>("/api/bakery/cake-price", {
        sizeId: calcSizeId,
        tierOptionIds: calcTiers,
        fillingOptionIds: calcFillings,
        decorationOptionIds: calcDecorations,
        deliveryDate: calcDate || undefined,
        pickupSlotId: calcSlotId || undefined,
      });
      setQuote(data.breakdown);
      setQuoteInfo({
        customCakesBooked: data.customCakesBooked,
        dailyLimitReached: data.dailyLimitReached,
        pickupSlot: data.pickupSlot ?? null,
      });
    } catch (e2) {
      setPopupError(errorText(e2, "Could not price this cake"));
    } finally {
      setBusy(false);
    }
  }

  async function addSize() {
    setPopupError(null);
    setBusy(true);
    try {
      await apiPost("/api/bakery/cake-matrix/sizes", {
        name: sizeForm.name,
        weightKg: Number(sizeForm.weightKg),
        servings: Number(sizeForm.servings),
        basePricePaisa: Math.round(Number(sizeForm.basePrice) * 100),
      });
      setSizeForm({ name: "", weightKg: "", servings: "", basePrice: "" });
      setNotice("Cake size added.");
      setPopup(null);
      await load();
    } catch (e2) {
      setPopupError(errorText(e2, "Could not add the cake size"));
    } finally {
      setBusy(false);
    }
  }

  async function addOption() {
    setPopupError(null);
    setBusy(true);
    try {
      await apiPost("/api/bakery/cake-matrix/options", {
        kind: optionForm.kind,
        name: optionForm.name,
        pricePaisa: Math.round(Number(optionForm.price) * 100),
        priceMode: optionForm.priceMode,
      });
      setOptionForm({ kind: "tier", name: "", price: "", priceMode: "flat" });
      setNotice("Cake option added.");
      setPopup(null);
      await load();
    } catch (e2) {
      setPopupError(errorText(e2, "Could not add the cake option"));
    } finally {
      setBusy(false);
    }
  }

  async function addSlot() {
    setPopupError(null);
    setBusy(true);
    try {
      await apiPost("/api/bakery/cake-matrix/slots", {
        label: slotForm.label,
        startTime: slotForm.startTime,
        endTime: slotForm.endTime,
        maxOrders: Number(slotForm.maxOrders),
      });
      setSlotForm({ label: "", startTime: "16:00", endTime: "17:00", maxOrders: "5" });
      setNotice("Pickup slot added.");
      setPopup(null);
      await load();
    } catch (e2) {
      setPopupError(errorText(e2, "Could not add the pickup slot"));
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(kind: "size" | "option" | "slot", id: string) {
    setPopupError(null);
    setBusy(true);
    try {
      if (kind === "size") {
        await api(`/api/bakery/cake-matrix/sizes/${id}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: editName || undefined,
            basePricePaisa:
              editPrice === "" ? undefined : Math.round(Number(editPrice) * 100),
          }),
        });
      } else if (kind === "option") {
        await api(`/api/bakery/cake-matrix/options/${id}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: editName || undefined,
            pricePaisa:
              editPrice === "" ? undefined : Math.round(Number(editPrice) * 100),
          }),
        });
      } else {
        await api(`/api/bakery/cake-matrix/slots/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ label: editName || undefined }),
        });
      }
      setEditingSize(null);
      setEditingOption(null);
      setEditingSlot(null);
      setPopup(null);
      setNotice("Saved.");
      await load();
    } catch (e) {
      setPopupError(errorText(e, "Could not save the change"));
    } finally {
      setBusy(false);
    }
  }

  async function setActive(
    kind: "size" | "option" | "slot",
    id: string,
    isActive: boolean,
  ) {
    setError(null);
    try {
      const path =
        kind === "size"
          ? `/api/bakery/cake-matrix/sizes/${id}`
          : kind === "option"
            ? `/api/bakery/cake-matrix/options/${id}`
            : `/api/bakery/cake-matrix/slots/${id}`;
      await api(path, {
        method: "PATCH",
        body: JSON.stringify({ isActive }),
      });
      await load();
    } catch (e) {
      setError(errorText(e, "Could not change this"));
    }
  }

  const q = search.trim().toLowerCase();
  const match = (name: string) => q === "" || name.toLowerCase().includes(q);
  const activeSizes = sizes.filter((s) => s.isActive);

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Custom Cakes"
        subtitle="Simple steps: pick a size and the extras — the price works itself out. Use “Price a cake” to quote a customer."
        back="sidebar"
        actions={
          <button
            type="button"
            className={btnCls}
            disabled={!cakeMatrixEnabled}
            onClick={() => {
              setPopupError(null);
              setPopup("price");
            }}
          >
            Price a cake
          </button>
        }
      />
      <div className="mb-3 flex flex-wrap gap-2">
        {[
          { label: "Active sizes", value: String(sizes.filter((x) => x.isActive).length) },
          { label: "Active options", value: String(options.filter((x) => x.isActive).length) },
          { label: "Pickup slots", value: String(slots.filter((x) => x.isActive).length) },
          {
            label: "Daily limit",
            value: dailyCakeLimit > 0 ? String(dailyCakeLimit) : "No limit",
          },
        ].map((st) => (
          <div key={st.label} className="rounded-xl border border-line bg-panel px-3 py-2">
            <span className="text-xs text-muted">{st.label}: </span>
            <span className="text-sm font-bold">{st.value}</span>
          </div>
        ))}
      </div>
      <div className="retail-scroll">
      <ErrorBox error={error} />
      {notice && (
        <div className="mb-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700">
          {notice}
        </div>
      )}
      {!loaded ? (
        <EmptyNote>Loading…</EmptyNote>
      ) : !cakeMatrixEnabled ? (
        <Card title="Custom cakes are switched off">
          <p className="text-sm text-ink2">
            Custom cakes are switched off. Switch the cake matrix on in Bakery
            Settings to price and book custom cakes.
          </p>
        </Card>
      ) : (
        <>
          <Card title="Cake matrix">
            <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
              <input
                type="search"
                className={`${inputCls} w-64`}
                placeholder="Find a size, option or slot…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <h3 className="mb-2 font-medium">Sizes</h3>
            {sizes.filter((s) => match(s.name)).length === 0 ? (
              <EmptyNote>No cake sizes yet — add the first one below.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Size</th>
                      <th className={thNumCls}>Weight</th>
                      <th className={thNumCls}>Servings</th>
                      <th className={thNumCls}>Base price</th>
                      <th className={thCls}>Status</th>
                      <th className={thCls}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sizes.filter((s) => match(s.name)).map((s) => (
                      <tr key={s.id} className={trCls}>
                        <td className={tdCls}>{s.name}</td>
                        <td className={tdNumCls}>{s.weightKg} kg</td>
                        <td className={tdNumCls}>{s.servings}</td>
                        <td className={tdNumCls}>{rs(s.basePricePaisa)}</td>
                        <td className={tdCls}>
                          <Pill tone={s.isActive ? "green" : "neutral"}>
                            {s.isActive ? "Active" : "Off"}
                          </Pill>
                        </td>
                        <td className={tdCls}>
                          <span className="flex gap-2">
                            <button
                              type="button"
                              className={btnGhostCls}
                              onClick={() => {
                                setEditingSize(s.id);
                                setEditName(s.name);
                                setEditPrice(String(s.basePricePaisa / 100));
                                setPopupError(null);
                                setPopup("editSize");
                              }}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className={btnGhostCls}
                              onClick={() => setActive("size", s.id, !s.isActive)}
                            >
                              {s.isActive ? "Switch off" : "Switch on"}
                            </button>
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="mt-3">
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  setPopupError(null);
                  setPopup("addSize");
                }}
              >
                + Add size
              </button>
            </div>

            {(["tier", "filling", "decoration"] as const).map((kind) => {
              const list = options.filter((o) => o.kind === kind && match(o.name));
              return (
                <div key={kind} className="mt-6">
                  <h3 className="mb-2 font-medium">{kindLabel[kind]}</h3>
                  {list.length === 0 ? (
                    <EmptyNote>No {kindLabel[kind].toLowerCase()} yet.</EmptyNote>
                  ) : (
                    <div className={tableWrapCls}>
                      <table className="w-full text-sm">
                        <thead className={theadCls}>
                          <tr>
                            <th className={thCls}>Name</th>
                            <th className={thNumCls}>Price</th>
                            <th className={thCls}>Status</th>
                            <th className={thCls}>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {list.map((o) => (
                            <tr key={o.id} className={trCls}>
                              <td className={tdCls}>{o.name}</td>
                              <td className={tdNumCls}>
                                {o.priceMode === "per_kg"
                                  ? `${rs(o.pricePaisa)} / kg`
                                  : rs(o.pricePaisa)}
                              </td>
                              <td className={tdCls}>
                                <Pill tone={o.isActive ? "green" : "neutral"}>
                                  {o.isActive ? "Active" : "Off"}
                                </Pill>
                              </td>
                              <td className={tdCls}>
                                <span className="flex gap-2">
                                  <button
                                    type="button"
                                    className={btnGhostCls}
                                    onClick={() => {
                                      setEditingOption(o.id);
                                      setEditName(o.name);
                                      setEditPrice(String(o.pricePaisa / 100));
                                      setPopupError(null);
                                      setPopup("editOption");
                                    }}
                                  >
                                    Edit
                                  </button>
                                  <button type="button" className={btnGhostCls} onClick={() => setActive("option", o.id, !o.isActive)}>
                                    {o.isActive ? "Switch off" : "Switch on"}
                                  </button>
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
            <div className="mt-3">
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  setPopupError(null);
                  setPopup("addOption");
                }}
              >
                + Add option
              </button>
            </div>

            <h3 className="mb-2 mt-6 font-medium">Pickup slots</h3>
            {slots.filter((s) => match(s.label)).length === 0 ? (
              <EmptyNote>No pickup slots yet — add the first one below.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Slot</th>
                      <th className={thCls}>Time</th>
                      <th className={thNumCls}>Max cakes</th>
                      <th className={thCls}>Status</th>
                      <th className={thCls}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {slots.filter((s) => match(s.label)).map((s) => (
                      <tr key={s.id} className={trCls}>
                        <td className={tdCls}>{s.label}</td>
                        <td className={tdCls}>
                          {s.startTime}–{s.endTime}
                        </td>
                        <td className={tdNumCls}>{s.maxOrders}</td>
                        <td className={tdCls}>
                          <Pill tone={s.isActive ? "green" : "neutral"}>
                            {s.isActive ? "Active" : "Off"}
                          </Pill>
                        </td>
                        <td className={tdCls}>
                            <span className="flex gap-2">
                              <button
                                type="button"
                                className={btnGhostCls}
                                onClick={() => {
                                  setEditingSlot(s.id);
                                  setEditName(s.label);
                                  setPopupError(null);
                                  setPopup("editSlot");
                                }}
                              >
                                Edit
                              </button>
                              <button type="button" className={btnGhostCls} onClick={() => setActive("slot", s.id, !s.isActive)}>
                                {s.isActive ? "Switch off" : "Switch on"}
                              </button>
                            </span>
                          </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="mt-3">
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  setPopupError(null);
                  setPopup("addSlot");
                }}
              >
                + Add slot
              </button>
            </div>
            <p className="mt-4 text-sm text-ink2">
              Daily cake limit and price-per-kg / price-per-serving are in{" "}
              <a className="underline" href="/bakery/settings">Bakery Settings</a>.
            </p>
          </Card>
        </>
      )}

      {popup === "price" ? (
        <BakeryPopup
          title="Price a cake"
          subtitle="The same price an order would get — pick a size and the extras."
          onClose={() => setPopup(null)}
          onSubmit={() => void getPrice()}
          submitLabel="Get price"
          busy={busy}
          submitDisabled={!calcSizeId}
          error={popupError}
          size="lg"
        >
          <p className="mb-4 text-sm text-ink2">
            The same price an order would get. Quoting {pricingBasis === "per_kg" ? "per kg" : "per serving"}
            {dailyCakeLimit > 0 ? ` · at most ${dailyCakeLimit} custom cakes a day` : " · no daily limit"}.
          </p>
            <div className="mb-3 grid gap-3 md:grid-cols-2">
              <Field label="Cake size">
                <select
                  className={selectCls}
                  value={calcSizeId}
                  onChange={(e) => setCalcSizeId(e.target.value)}
                >
                  {activeSizes.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} — {s.weightKg} kg · {s.servings} servings · {rs(s.basePricePaisa)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Delivery date (optional — checks the daily limit)">
                <input
                  type="date"
                  className={inputCls}
                  value={calcDate}
                  onChange={(e) => setCalcDate(e.target.value)}
                />
              </Field>
            </div>
            <div className="mb-3 grid gap-4 md:grid-cols-3">
              {(["tier", "filling", "decoration"] as const).map((kind) => {
                const list = options.filter((o) => o.kind === kind && o.isActive);
                const selected =
                  kind === "tier" ? calcTiers : kind === "filling" ? calcFillings : calcDecorations;
                const set =
                  kind === "tier" ? setCalcTiers : kind === "filling" ? setCalcFillings : setCalcDecorations;
                return (
                  <div key={kind}>
                    <div className="mb-1 text-sm font-medium">{kindLabel[kind]}</div>
                    {list.length === 0 ? (
                      <p className="text-sm text-ink2">None yet — add one from the matrix on this page.</p>
                    ) : (
                      list.map((o) => (
                        <label key={o.id} className="mb-1 flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={selected.includes(o.id)}
                            onChange={() => toggle(selected, o.id, set)}
                          />
                          {o.name} · {o.priceMode === "per_kg" ? `${rs(o.pricePaisa)} / kg` : rs(o.pricePaisa)}
                        </label>
                      ))
                    )}
                  </div>
                );
              })}
            </div>
            {calcDate && (
              <div className="mb-3">
                <Field label="Pickup slot (optional — checks the slot is free)">
                  <select
                    className={selectCls}
                    value={calcSlotId}
                    onChange={(e) => setCalcSlotId(e.target.value)}
                  >
                    <option value="">No slot — delivery, or pick up any time</option>
                    {slots
                      .filter((s) => s.isActive)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label} ({s.startTime}–{s.endTime}, max {s.maxOrders})
                        </option>
                      ))}
                  </select>
                </Field>
              </div>
            )}
          {quote && (
            <div className="mt-4 rounded-xl border border-line bg-inset/40 p-4">
              <div className="mb-2 flex items-baseline justify-between">
                <span className="text-lg font-semibold">{quote.sizeName} cake</span>
                <span className="text-xl font-bold">{rs(quote.totalPaisa)}</span>
              </div>
              <div className="text-sm text-ink2">
                <div>Base price: {rs(quote.basePricePaisa)}</div>
                {quote.tierPricePaisa > 0 && <div>Tiers: +{rs(quote.tierPricePaisa)}</div>}
                {quote.fillingPricePaisa > 0 && <div>Filling: +{rs(quote.fillingPricePaisa)}</div>}
                {quote.decorationPricePaisa > 0 && <div>Decoration: +{rs(quote.decorationPricePaisa)}</div>}
                <div>
                  {rs2(quote.perUnitPaisa)} {quote.perUnitLabel} · {quote.weightKg} kg ·{" "}
                  {quote.servings} servings
                </div>
                {quoteInfo?.customCakesBooked !== undefined && (
                  <div>
                    {quoteInfo.customCakesBooked} custom cake
                    {quoteInfo.customCakesBooked === 1 ? "" : "s"} already booked for{" "}
                    {calcDate}
                    {dailyCakeLimit > 0
                      ? ` (limit ${dailyCakeLimit})`
                      : ""}
                  </div>
                )}
                {quoteInfo?.pickupSlot && (
                  <div>
                    Slot {quoteInfo.pickupSlot.label}: {quoteInfo.pickupSlot.booked} of{" "}
                    {quoteInfo.pickupSlot.maxOrders} booked
                  </div>
                )}
              </div>
              <p className="mt-2 text-sm text-ink2">
                To book this cake, take an advance order and pick these same
                choices — the order is priced from this same matrix.
              </p>
            </div>
          )}
        </BakeryPopup>
      ) : null}

      {popup === "addSize" ? (
        <BakeryPopup
          title="Add a cake size"
          subtitle="The new size appears in the matrix and in Price a cake right away."
          onClose={() => setPopup(null)}
          onSubmit={() => void addSize()}
          submitLabel="Add size"
          busy={busy}
          error={popupError}
        >
          <div className="grid gap-3">
            <Field label="New size name">
              <input className={inputCls} placeholder="e.g. 2 kg" value={sizeForm.name} onChange={(e) => setSizeForm((f) => ({ ...f, name: e.target.value }))} required />
            </Field>
            <Field label="Weight (kg)">
              <input type="number" min={0.001} step="0.001" className={inputCls} value={sizeForm.weightKg} onChange={(e) => setSizeForm((f) => ({ ...f, weightKg: e.target.value }))} required />
            </Field>
            <Field label="Servings">
              <input type="number" min={1} step={1} className={inputCls} value={sizeForm.servings} onChange={(e) => setSizeForm((f) => ({ ...f, servings: e.target.value }))} required />
            </Field>
            <Field label="Base price (Rs)">
              <input type="number" min={0} step="0.01" className={inputCls} value={sizeForm.basePrice} onChange={(e) => setSizeForm((f) => ({ ...f, basePrice: e.target.value }))} required />
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {popup === "addOption" ? (
        <BakeryPopup
          title="Add a cake option"
          subtitle="A tier, a filling or a decoration, with its price."
          onClose={() => setPopup(null)}
          onSubmit={() => void addOption()}
          submitLabel="Add option"
          busy={busy}
          error={popupError}
        >
          <div className="grid gap-3">
            <Field label="Kind">
              <select className={selectCls} value={optionForm.kind} onChange={(e) => setOptionForm((f) => ({ ...f, kind: e.target.value }))}>
                <option value="tier">Tier</option>
                <option value="filling">Filling</option>
                <option value="decoration">Decoration</option>
              </select>
            </Field>
            <Field label="Name">
              <input className={inputCls} placeholder="e.g. Chocolate filling" value={optionForm.name} onChange={(e) => setOptionForm((f) => ({ ...f, name: e.target.value }))} required />
            </Field>
            <Field label="Price (Rs)">
              <input type="number" min={0} step="0.01" className={inputCls} value={optionForm.price} onChange={(e) => setOptionForm((f) => ({ ...f, price: e.target.value }))} required />
            </Field>
            <Field label="Price per">
              <select className={selectCls} value={optionForm.priceMode} onChange={(e) => setOptionForm((f) => ({ ...f, priceMode: e.target.value }))}>
                <option value="flat">Whole cake</option>
                <option value="per_kg">Per kg</option>
              </select>
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {popup === "addSlot" ? (
        <BakeryPopup
          title="Add a pickup slot"
          subtitle="Customers pick a slot when they book a cake for pickup."
          onClose={() => setPopup(null)}
          onSubmit={() => void addSlot()}
          submitLabel="Add slot"
          busy={busy}
          error={popupError}
        >
          <div className="grid gap-3">
            <Field label="Slot label">
              <input className={inputCls} placeholder="e.g. 4–5 pm" value={slotForm.label} onChange={(e) => setSlotForm((f) => ({ ...f, label: e.target.value }))} required />
            </Field>
            <Field label="From">
              <input type="time" className={inputCls} value={slotForm.startTime} onChange={(e) => setSlotForm((f) => ({ ...f, startTime: e.target.value }))} required />
            </Field>
            <Field label="To">
              <input type="time" className={inputCls} value={slotForm.endTime} onChange={(e) => setSlotForm((f) => ({ ...f, endTime: e.target.value }))} required />
            </Field>
            <Field label="Max cakes">
              <input type="number" min={1} step={1} className={inputCls} value={slotForm.maxOrders} onChange={(e) => setSlotForm((f) => ({ ...f, maxOrders: e.target.value }))} required />
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {popup === "editSize" && editingSize ? (
        <BakeryPopup
          title="Edit cake size"
          subtitle="Change the name or the base price. Old orders keep their saved price."
          onClose={() => setPopup(null)}
          onSubmit={() => void saveEdit("size", editingSize)}
          submitLabel="Save"
          busy={busy}
          error={popupError}
        >
          <div className="grid gap-3">
            <Field label="Size name">
              <input className={inputCls} value={editName} onChange={(e) => setEditName(e.target.value)} aria-label="Size name" />
            </Field>
            <Field label="Base price (Rs)">
              <input type="number" min={0} step="0.01" className={inputCls} value={editPrice} onChange={(e) => setEditPrice(e.target.value)} aria-label="Base price in rupees" />
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {popup === "editOption" && editingOption ? (
        <BakeryPopup
          title="Edit cake option"
          subtitle="Change the name or the price. Old orders keep their saved price."
          onClose={() => setPopup(null)}
          onSubmit={() => void saveEdit("option", editingOption)}
          submitLabel="Save"
          busy={busy}
          error={popupError}
        >
          <div className="grid gap-3">
            <Field label="Option name">
              <input className={inputCls} value={editName} onChange={(e) => setEditName(e.target.value)} aria-label="Option name" />
            </Field>
            <Field label="Price (Rs)">
              <input type="number" min={0} step="0.01" className={inputCls} value={editPrice} onChange={(e) => setEditPrice(e.target.value)} aria-label="Price in rupees" />
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {popup === "editSlot" && editingSlot ? (
        <BakeryPopup
          title="Edit pickup slot"
          subtitle="Change the slot label customers see."
          onClose={() => setPopup(null)}
          onSubmit={() => void saveEdit("slot", editingSlot)}
          submitLabel="Save"
          busy={busy}
          error={popupError}
        >
          <Field label="Slot label">
            <input className={inputCls} value={editName} onChange={(e) => setEditName(e.target.value)} aria-label="Slot label" />
          </Field>
        </BakeryPopup>
      ) : null}
      </div>
    </div>
  );
}
