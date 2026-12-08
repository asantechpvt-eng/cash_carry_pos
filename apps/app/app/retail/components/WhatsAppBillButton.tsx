// WhatsApp bill (owner Dec 8, via WhatsApp): one-click bill share —
// the cashier taps, WhatsApp opens with the bill ready, the cashier
// sends it himself. Same one-click rule as the khata reminder
// (owner Nov 30): wa.me only, no API, no automatic sending.
//
// Used on every screen that shows a bill: Recent Bills detail and
// Bill Search detail (both read GET /api/retail/sales/[id]).
// The message is built by lib/retail-whatsapp.ts from the stored
// sale, so it can never disagree with the screen it was tapped from.
//
// Phone handling: the customer's saved phone when there is one
// (direct link). When there is none, the button opens a small
// inline form — type the number for this bill only, and optionally
// save it to the customer (PUT /api/customers/[id], owner /
// supervisor only — a cashier's save attempt reports the 403
// instead of failing silently). The button is never rendered for
// a void bill (callers hide it) — a void bill has no bill to send.
"use client";

import { useMemo, useState } from "react";
import {
  buildBillMessage,
  waLink,
  type BillMessageLine,
  type BillPaymentLine,
} from "@/lib/retail-whatsapp";

export interface WhatsAppBillButtonProps {
  shopName: string | null;
  billRef: string;
  dateLabel: string;
  customerName: string | null;
  customerId: string | null;
  customerPhone: string | null;
  lines: BillMessageLine[];
  totalPaisa: number;
  paymentLines: BillPaymentLine[];
  /** The caller's button class (rowBtn / btnGhostCompactCls). */
  className?: string;
}

const inputCls =
  "w-full rounded-[5px] border border-line bg-inset px-2 text-xs text-ink placeholder:text-faint outline-none transition hover:border-line2 field-focus focus:ring-2";

export function WhatsAppBillButton(props: WhatsAppBillButtonProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [typedPhone, setTypedPhone] = useState("");
  const [savePhone, setSavePhone] = useState(false);
  const [savedPhone, setSavedPhone] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const phone = savedPhone ?? props.customerPhone;
  const message = useMemo(
    () =>
      buildBillMessage({
        shopName: props.shopName ?? "Shop",
        billRef: props.billRef,
        dateLabel: props.dateLabel,
        customerName: props.customerName,
        lines: props.lines,
        totalPaisa: props.totalPaisa,
        paymentLines: props.paymentLines,
      }),
    [
      props.shopName,
      props.billRef,
      props.dateLabel,
      props.customerName,
      props.lines,
      props.totalPaisa,
      props.paymentLines,
    ],
  );
  const directLink = phone ? waLink(phone, message) : null;
  const typedLink = waLink(typedPhone, message);

  if (directLink) {
    return (
      <a
        className={props.className}
        href={directLink}
        target="_blank"
        rel="noreferrer"
        title="Open WhatsApp with this bill ready to send"
      >
        WhatsApp
      </a>
    );
  }

  const onSendClick = async (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!typedLink) {
      e.preventDefault();
      return;
    }
    if (!savePhone || !props.customerId) return;
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch(`/api/customers/${props.customerId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: typedPhone }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSaveError(
          data.error ??
            (res.status === 403
              ? "Only owner or supervisor can save a number."
              : "Could not save this number."),
        );
        return;
      }
      setSavedPhone(typedPhone);
      setFormOpen(false);
      window.open(typedLink, "_blank", "noreferrer");
    } catch {
      setSaveError("Could not save this number. Check the connection.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        className={props.className}
        onClick={() => setFormOpen((v) => !v)}
        title="Send this bill on WhatsApp — enter the customer's number first"
        aria-expanded={formOpen}
      >
        WhatsApp
      </button>
      {formOpen && (
        <span className="flex w-56 flex-col gap-1.5 rounded-[5px] border border-line bg-inset p-2">
          <label className="text-[11px] font-semibold text-faint">
            Customer phone
            <input
              className={inputCls}
              style={{ height: 28, minHeight: 28 }}
              type="tel"
              inputMode="tel"
              placeholder="e.g. 0300-1234567"
              value={typedPhone}
              onChange={(e) => setTypedPhone(e.target.value)}
              aria-label="Customer phone number for WhatsApp"
            />
          </label>
          {props.customerId && (
            <label className="flex items-center gap-1.5 text-[11px] text-ink2">
              <input
                type="checkbox"
                checked={savePhone}
                onChange={(e) => setSavePhone(e.target.checked)}
              />
              Save this number to the customer
            </label>
          )}
          {typedPhone.trim() !== "" && !typedLink && (
            <span className="text-[11px] text-muted">
              Enter a valid phone number.
            </span>
          )}
          {saveError && (
            <span className="text-[11px] text-red-300" role="alert">
              {saveError}
            </span>
          )}
          <a
            className={props.className}
            href={typedLink ?? undefined}
            target="_blank"
            rel="noreferrer"
            aria-disabled={!typedLink || saving}
            onClick={(e) => void onSendClick(e)}
            style={
              !typedLink || saving
                ? { opacity: 0.4, pointerEvents: typedLink ? undefined : "none" }
                : undefined
            }
          >
            {saving ? "Saving…" : "Send on WhatsApp"}
          </a>
        </span>
      )}
    </span>
  );
}
