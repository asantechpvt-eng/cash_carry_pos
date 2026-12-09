"use client";

// Add customer popup (185, Candela completion T2) — ONE popup for
// both counter views (Classic's F4 second-press + "+ Add customer",
// Cards' "+ Add customer" beside the search). Before T2 only
// Classic had this popup; Cards could search but never create —
// the owner's Classic = Cards parity rule (Nov 28) closes that gap
// here.
//
// Fields mirror the Customers page form (name + phone required,
// the rest optional) plus the Candela credit profile: Customer
// Type (discount class), Group, Member Card No., and — owner /
// supervisor only — Allow Credit + Credit Limit (Rs) + Opening
// Balance (Rs). A cashier never sees the credit section (the
// credit APIs refuse cashiers server-side too).
//
// Submit is one POST /api/customers (type/group/card ride along);
// the credit limit and opening balance are follow-up calls made
// only after the customer exists. If a follow-up fails, the
// customer is still created and attached, and the caller is told
// plainly what did not save (the note). A duplicate phone (409)
// attaches the EXISTING customer — credit fields are never
// silently written over an existing record.

import { useEffect, useState } from "react";
import {
  canCreateCustomer,
  customerCreatePayload,
  planCustomerCreditSteps,
  resolveCustomerCreate,
  type CustomerCreateForm,
} from "@/lib/retail-customer-create";
import type { RetailCustomerType } from "@/lib/retail-customer-types";
import { rupeesToPaisa } from "@/lib/money";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { DialogCloseButton } from "../../components/ui";
import type { CustomerRow } from "./CounterApp";

const fieldCls =
  "w-full rounded-[5px] border border-line bg-inset px-2 text-xs text-ink placeholder:text-faint outline-none transition hover:border-line2 field-focus focus:ring-2";
const fieldStyle = { height: 28, minHeight: 28, paddingTop: 0, paddingBottom: 0 } as const;
const panelPrimaryBtn =
  "rounded-[5px] bg-grad-primary px-3 py-1.5 text-xs font-semibold text-white shadow ring-1 ring-inset ring-white/15 transition active:scale-[0.98] disabled:opacity-50";
const panelGhostBtn =
  "rounded-[5px] border border-line bg-panel px-3 py-1.5 text-xs font-semibold text-ink2 shadow-sm transition hover:bg-raised hover:text-ink active:scale-[0.98] disabled:opacity-40";

function emptyForm(initialName: string, customerTypes: RetailCustomerType[]): CustomerCreateForm {
  return {
    name: initialName,
    phone: "",
    phone2: "",
    whatsapp: "",
    email: "",
    address: "",
    city: "",
    dateOfBirth: "",
    notes: "",
    // The tenant's default type is pre-picked so the cashier sees
    // what the new customer will get (the server applies the same
    // default when nothing is picked).
    customerTypeId: customerTypes.find((t) => t.is_default)?.id ?? "",
    groupName: "",
    cardNo: "",
    allowCredit: false,
    creditLimitRupees: "",
    openingBalanceRupees: "",
  };
}

export default function AddCustomerPopup({
  open,
  initialName,
  canSetCredit,
  customerTypes,
  onClose,
  onCreated,
}: {
  open: boolean;
  initialName: string;
  canSetCredit: boolean;
  customerTypes: RetailCustomerType[];
  onClose: () => void;
  /** The customer to attach, plus a plain note when a credit
   *  follow-up did not save (null when everything saved). */
  onCreated: (customer: CustomerRow, note: string | null) => void;
}) {
  const [form, setForm] = useState<CustomerCreateForm>(() =>
    emptyForm(initialName, customerTypes),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Fresh form on every open (the typed search name rides in).
  useEffect(() => {
    if (!open) return;
    setForm(emptyForm(initialName, customerTypes));
    setError(null);
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const submit = async () => {
    if (!canCreateCustomer(form) || busy) return;
    const steps = planCustomerCreditSteps(form, canSetCredit, rupeesToPaisa);
    if (steps.error) {
      setError(steps.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/customers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(customerCreatePayload(form)),
      });
      const data = await res.json().catch(() => null);
      const outcome = resolveCustomerCreate<CustomerRow>({
        status: res.status,
        body: data,
      });
      if (outcome.action === "error") {
        setError(outcome.message);
        return;
      }
      let customer = outcome.customer;
      let note: string | null = null;
      if (outcome.action === "attach-existing") {
        if (steps.creditLimitPaisa !== null || steps.openingPaisa !== null) {
          note =
            "This customer already existed — attached as-is. Credit fields were not changed; set them on the Credit page if needed.";
        }
      } else if (steps.creditLimitPaisa !== null || steps.openingPaisa !== null) {
        const failed: string[] = [];
        if (steps.creditLimitPaisa !== null) {
          const r = await fetch(`/api/retail/credit/${customer.id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ creditLimitPaisa: steps.creditLimitPaisa }),
          }).catch(() => null);
          if (!r || !r.ok) failed.push("credit limit");
        }
        if (steps.openingPaisa !== null) {
          const r = await fetch(`/api/retail/credit/${customer.id}/opening`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ amountPaisa: steps.openingPaisa }),
          }).catch(() => null);
          if (!r || !r.ok) failed.push("opening balance");
        }
        if (failed.length > 0) {
          note = `Customer added. The ${failed.join(" and ")} could not be saved — set it on the Credit page.`;
        }
        // Re-read the record so the header shows the new limit and
        // Receivable (opening balance) at once.
        const fresh = await fetch(`/api/customers/${customer.id}`)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);
        if (fresh?.customer) customer = fresh.customer as CustomerRow;
      }
      onCreated(customer, note);
    } catch {
      setError(
        "That customer could not be added. Please check the connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  const set = (patch: Partial<CustomerCreateForm>) =>
    setForm((f) => ({ ...f, ...patch }));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Add customer"
    >
      <div
        className="my-6 w-[min(640px,94vw)] rounded-[5px] border border-line bg-panel p-4 shadow-2xl"
        onKeyDown={(e) => handleEnterToNextField(e, () => void submit())}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-ink">Add customer</h2>
            <p className="mt-0.5 text-xs text-muted">
              The new customer is attached to this bill at once — a
              credit sale needs a customer.
            </p>
          </div>
          <DialogCloseButton
            onClose={() => {
              if (!busy) onClose();
            }}
            label="Close add customer"
          />
        </div>

        {error && (
          <p className="mt-3 flex items-start justify-between gap-2 rounded-[5px] border border-red-500/30 bg-red-500/[0.06] px-2 py-1.5 text-xs text-red-200">
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss message"
              title="Dismiss"
              className="shrink-0 rounded-md px-1 text-sm leading-none text-red-200/70 transition hover:bg-red-500/10 hover:text-red-200"
            >
              ×
            </button>
          </p>
        )}

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-muted">
            Name *
            <input
              type="text"
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={form.name}
              maxLength={120}
              autoFocus
              onChange={(e) => set({ name: e.target.value })}
              placeholder="Customer name"
              aria-label="Customer name"
            />
          </label>
          <label className="text-xs text-muted">
            Phone (optional)
            <input
              type="text"
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={form.phone}
              maxLength={40}
              onChange={(e) => set({ phone: e.target.value })}
              placeholder="0300 1234567"
              aria-label="Customer phone"
            />
          </label>
          <label className="text-xs text-muted">
            Second phone (optional)
            <input
              type="text"
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={form.phone2}
              maxLength={40}
              onChange={(e) => set({ phone2: e.target.value })}
              placeholder="Optional"
              aria-label="Second phone"
            />
          </label>
          <label className="text-xs text-muted">
            WhatsApp (optional)
            <input
              type="text"
              inputMode="tel"
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={form.whatsapp}
              maxLength={40}
              onChange={(e) => set({ whatsapp: e.target.value })}
              placeholder="Optional"
              aria-label="Customer WhatsApp"
            />
          </label>
          <label className="text-xs text-muted">
            Email (optional)
            <input
              type="email"
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={form.email}
              maxLength={160}
              onChange={(e) => set({ email: e.target.value })}
              placeholder="Optional"
              aria-label="Customer email"
            />
          </label>
          <label className="text-xs text-muted">
            Address (optional)
            <input
              type="text"
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={form.address}
              maxLength={500}
              onChange={(e) => set({ address: e.target.value })}
              placeholder="Optional"
              aria-label="Customer address"
            />
          </label>
          <label className="text-xs text-muted">
            City (optional)
            <input
              type="text"
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={form.city}
              maxLength={80}
              onChange={(e) => set({ city: e.target.value })}
              placeholder="Optional"
              aria-label="Customer city"
            />
          </label>
          <label className="text-xs text-muted">
            Date of birth (optional)
            <input
              type="date"
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={form.dateOfBirth}
              onChange={(e) => set({ dateOfBirth: e.target.value })}
              aria-label="Customer date of birth"
            />
          </label>
          <label className="text-xs text-muted">
            Customer Type (optional)
            <select
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={form.customerTypeId}
              onChange={(e) => set({ customerTypeId: e.target.value })}
              aria-label="Customer type"
            >
              <option value="">None</option>
              {customerTypes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({Number(t.discount_percent)}% discount)
                  {t.is_default ? " — default" : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs text-muted">
            Group (optional)
            <input
              type="text"
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={form.groupName}
              maxLength={80}
              onChange={(e) => set({ groupName: e.target.value })}
              placeholder="Optional"
              aria-label="Customer group"
            />
          </label>
          <label className="text-xs text-muted">
            Card No. (optional)
            <input
              type="text"
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={form.cardNo}
              maxLength={40}
              onChange={(e) => set({ cardNo: e.target.value })}
              placeholder="Optional member card number"
              aria-label="Member card number"
            />
          </label>
          <label className="text-xs text-muted">
            Note (optional)
            <input
              type="text"
              className={`${fieldCls} mt-1`}
              style={fieldStyle}
              value={form.notes}
              maxLength={1000}
              onChange={(e) => set({ notes: e.target.value })}
              placeholder="Optional"
              aria-label="Customer notes"
            />
          </label>
        </div>

        {canSetCredit && (
          <div className="mt-3 rounded-[5px] border border-line bg-inset/40 p-3">
            <label className="flex items-center gap-2 text-xs font-semibold text-ink">
              <input
                type="checkbox"
                checked={form.allowCredit}
                onChange={(e) => set({ allowCredit: e.target.checked })}
                aria-label="Allow Credit"
              />
              Allow Credit
            </label>
            {form.allowCredit && (
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <label className="text-xs text-muted">
                  Credit Limit (Rs)
                  <input
                    type="text"
                    inputMode="decimal"
                    className={`${fieldCls} mt-1`}
                    style={fieldStyle}
                    value={form.creditLimitRupees}
                    onChange={(e) => set({ creditLimitRupees: e.target.value })}
                    placeholder="e.g. 50000"
                    aria-label="Credit Limit (Rs)"
                  />
                </label>
                <label className="text-xs text-muted">
                  Opening Balance (Rs)
                  <input
                    type="text"
                    inputMode="decimal"
                    className={`${fieldCls} mt-1`}
                    style={fieldStyle}
                    value={form.openingBalanceRupees}
                    onChange={(e) => set({ openingBalanceRupees: e.target.value })}
                    placeholder="Existing balance, e.g. 12540"
                    aria-label="Opening Balance (Rs)"
                  />
                </label>
              </div>
            )}
          </div>
        )}

        {/* Footer (owner report Nov 22): buttons on their own row,
            the hint as its own full-width line below. */}
        <div className="mt-3 flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              className={`${panelPrimaryBtn} shrink-0 whitespace-nowrap`}
              disabled={busy || !canCreateCustomer(form)}
              onClick={() => void submit()}
            >
              {busy ? "Saving…" : "Add customer"}
            </button>
            <button
              type="button"
              className={`${panelGhostBtn} shrink-0 whitespace-nowrap`}
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </button>
          </div>
          <p className="text-xs leading-relaxed text-muted">
            A phone that already exists belongs to an existing
            customer — that customer is attached instead of
            creating a duplicate.
          </p>
        </div>
      </div>
    </div>
  );
}
