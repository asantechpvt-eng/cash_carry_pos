"use client";

// System Configuration — Tax & FBR card (Retail POS C3) — /retail/settings.
//
// Configuration/readiness ONLY: this screen stores the tenant's
// retail tax settings and its FBR registration details for a future
// activation (GET/PATCH /api/retail/settings/tax, migration 040).
// There is no live FBR integration in this build — nothing saved here
// is sent to FBR, and the status line says so plainly in every state:
//   * FBR off            → "FBR integration is not active. Your
//                          invoices are not being sent to FBR."
//   * On, no POS ID      → "FBR POS ID is required before activation
//                          can complete."
//   * On, POS ID present → details saved and ready for activation;
//                          live submission is still not enabled.
// The status line follows the form's current FBR values so the owner
// sees the warning as they configure, before they save.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { api, apiDelete, apiGet, apiPatch, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import HoursEditor from "../../components/HoursEditor";
import ColorSchemeCard from "./ColorSchemeCard";
import { SettingsCard, SettingsOpenContext } from "./SettingsCard";
import { canChangeBranch } from "@/lib/retail-permissions-core";
import {
  readStoredRetailBranch,
  resolveRetailBranchSelection,
  writeRetailBranchSelection,
} from "@/lib/retail-branch-selection";
import {
  emptyOpeningHours,
  isOpenNow,
  summarizeOpeningHours,
  validateOpeningHours,
  type WeekdayHours,
} from "@/lib/branch-hours";
import {
  connectSerialScale,
  isWebSerialAvailable,
  type ScaleConnection,
} from "@/lib/retail-scale-serial";
import { parseScaleBarcode } from "@/lib/retail-scale-barcode";
import {
  fbrReadiness,
  fbrStatusMessage,
  type RetailTaxSettings,
} from "@/lib/retail-tax-settings";
import {
  ErrorBox,
  Field,
  PageHeader,
  btnCls,
  btnGhostCls,
  inputCls,
} from "../../components/ui";
import type { RetailWave1Settings } from "@/lib/retail-wave1-settings";
import type { RetailPhase1Settings } from "@/lib/retail-phase1-settings";
import type { RetailWave2Settings } from "@/lib/retail-wave2-settings";
import type {
  NegativeStockMode,
  RetailCounterSettings,
} from "@/lib/retail-counter-settings";
import {
  MAX_COUNTER_NO,
  parseDeviceCounterNo,
  readDeviceCounterNo,
  writeDeviceCounterNo,
} from "@/lib/retail-device-counter";
import type { RetailCashSettings } from "@/lib/retail-cash-settings";
import type { BakeryDeptSettings } from "@/lib/bakery-dept-settings";
import {
  DEFAULT_QR_TITLE,
  DEFAULT_THANK_YOU_NOTE,
  MAX_QR_TITLE_LENGTH,
  MAX_SHOP_NAME_LENGTH,
  MAX_THANK_YOU_NOTE_LENGTH,
  type RetailReceiptSettings,
} from "@/lib/retail-receipt-settings";
import {
  TAX_AUTHORITIES,
  type RetailWave3Settings,
} from "@/lib/retail-wave3-settings";
import type { RetailPaymentSettings } from "@/lib/retail-payment-settings";
import type { RetailBusinessProfile } from "@/lib/retail-business-profile";
import type { RetailPhase4Settings } from "@/lib/retail-phase4-settings";
import { FBR_NOT_ACTIVE_MESSAGE } from "@/lib/retail-fbr";
import {
  TAX_NOT_CONNECTED_PILL,
  TAX_OWNER_OWED,
  taxReadinessChecklist,
} from "@/lib/retail-tax-report";
import { formatPaisa } from "@/lib/money";
import {
  RESET_CATEGORIES,
  RESET_DEPENDENCIES,
  expandResetCategories,
} from "@/lib/retail-data-reset";
import {
  asanPrintPrinters,
  clearAsanPrintCache,
  isAsanPrintRunning,
} from "@/lib/asanprint-client";
import { qzAvailable } from "@/lib/qz-client";
import { sendPrinterTestPrint } from "@/lib/retail-direct-print";
import type { MonthSummary } from "@/lib/retail-month-close";

/** Counter payment toggles (088, Xona parity Phase 2) — Card,
 *  JazzCash and EasyPaisa on the Retail Counter. Its own card and
 *  save path (GET/PATCH /api/retail/settings/payments). Card
 *  defaults ON (it pre-existed on the counter); JazzCash and
 *  EasyPaisa default OFF. Cash + udhaar (credit) are never gated,
 *  so a shop that never opens this card sells exactly as before. */

/** Banks (175, Candela C6) — the bank master the counter's card /
 *  bank-transfer pickers and the bank-deposit form draw from.
 *  Add, rename and deactivate here; a deactivated bank disappears
 *  from the pickers but stays on the sales and deposits that
 *  already named it, so old reports never lose their bank. */
interface BankRow {
  id: string;
  name: string;
  account_no: string | null;
  is_active: boolean;
  is_card_bank?: boolean;
  balance_paisa?: number;
}

function BanksCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [banks, setBanks] = useState<BankRow[]>([]);
  const [newName, setNewName] = useState("");
  const [newAccountNo, setNewAccountNo] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editAccountNo, setEditAccountNo] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ banks: BankRow[] }>("/api/retail/banks");
      setBanks(data.banks ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load banks");
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch this section in place.
  useRetailRefresh(() => load());

  async function onAdd(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (newName.trim() === "") {
      setError("Enter a bank name.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<{ bank: BankRow }>("/api/retail/banks", {
        name: newName.trim(),
        ...(newAccountNo.trim() ? { account_no: newAccountNo.trim() } : {}),
      });
      setBanks((prev) =>
        [...prev, res.bank].sort((a, b) => a.name.localeCompare(b.name)),
      );
      setNewName("");
      setNewAccountNo("");
      setNotice(`Bank "${res.bank.name}" added.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The bank could not be added.");
    } finally {
      setBusy(false);
    }
  }

  async function onSaveEdit(id: string) {
    setError(null);
    setNotice(null);
    if (editName.trim() === "") {
      setError("Enter a bank name.");
      return;
    }
    try {
      const res = await apiPatch<{ bank: BankRow }>("/api/retail/banks", {
        id,
        name: editName.trim(),
        account_no: editAccountNo.trim() || null,
      });
      setBanks((prev) => prev.map((b) => (b.id === id ? res.bank : b)));
      setEditingId(null);
      setNotice(`Bank "${res.bank.name}" saved.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The bank could not be saved.");
    }
  }

  async function onSetCardBank(bank: BankRow) {
    setError(null);
    setNotice(null);
    try {
      const res = await apiPatch<{ bank: BankRow }>("/api/retail/banks", {
        id: bank.id,
        is_card_bank: true,
      });
      setBanks((prev) =>
        prev.map((b) => ({ ...b, is_card_bank: b.id === res.bank.id })),
      );
      setNotice(
        `"${res.bank.name}" is now the Card Bank — every card payment will land in this account, separate from the bank account.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "The Card Bank could not be set.");
    }
  }

  async function onToggleActive(bank: BankRow) {
    setError(null);
    setNotice(null);
    try {
      const res = await apiPatch<{ bank: BankRow }>("/api/retail/banks", {
        id: bank.id,
        is_active: !bank.is_active,
      });
      setBanks((prev) => prev.map((b) => (b.id === bank.id ? res.bank : b)));
      setNotice(
        res.bank.is_active
          ? `Bank "${res.bank.name}" is active again.`
          : `Bank "${res.bank.name}" deactivated — it no longer shows in the counter pickers.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "The bank could not be updated.");
    }
  }

  return (
    <SettingsCard id="banks" title="Banks — Card & Bank-Transfer Accounts" summary="Card Bank and bank accounts">
      <p className="text-sm leading-relaxed text-muted">
        Card money and bank money are separate accounts. The bank marked
        <strong> Card Bank</strong> receives every card payment; bank transfers and deposits
        land in the other bank account. Reports always show Card and Bank separately —
        never merged. With no banks here, sales complete without a bank and show under
        &ldquo;Unassigned&rdquo;.
      </p>
      {!loaded ? (
        <p className="mt-3 text-sm text-muted">Loading banks…</p>
      ) : (
        <>
          <form onKeyDown={handleEnterToNextField} onSubmit={onAdd} className="mt-4 flex flex-wrap items-end gap-3">
            <label className="text-sm text-muted">
              Bank name
              <input
                className={inputCls}
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. HBL"
                maxLength={120}
              />
            </label>
            <label className="text-sm text-muted">
              Account no. (optional)
              <input
                className={inputCls}
                type="text"
                value={newAccountNo}
                onChange={(e) => setNewAccountNo(e.target.value)}
                placeholder="e.g. 0123-4567890"
                maxLength={60}
              />
            </label>
            <button type="submit" className={btnCls} disabled={busy}>
              {busy ? "Adding…" : "Add bank"}
            </button>
          </form>
          {banks.length === 0 ? (
            <p className="mt-4 text-sm text-muted">
              No banks yet — add the accounts this shop takes card and bank-transfer payments into.
            </p>
          ) : (
            <ul className="mt-4 space-y-2">
              {banks.map((b) => (
                <li
                  key={b.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line px-3 py-2.5"
                >
                  {editingId === b.id ? (
                    <span className="flex flex-wrap items-center gap-2">
                      <input
                        className={inputCls}
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        aria-label="Bank name"
                        maxLength={120}
                      />
                      <input
                        className={inputCls}
                        type="text"
                        value={editAccountNo}
                        onChange={(e) => setEditAccountNo(e.target.value)}
                        placeholder="Account no."
                        aria-label="Bank account number"
                        maxLength={60}
                      />
                      <button
                        type="button"
                        className={btnCls}
                        onClick={() => void onSaveEdit(b.id)}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className={btnGhostCls}
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold text-ink">
                        {b.name}
                        {b.account_no ? ` (${b.account_no})` : ""}
                        {b.is_card_bank && (
                          <span className="ml-2 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-bold text-emerald-600">
                            Card Bank
                          </span>
                        )}
                      </span>
                      <span className="text-xs text-muted">
                        {b.is_card_bank ? "Card" : "Bank"} balance:{" "}
                        {typeof b.balance_paisa === "number" ? `Rs ${(b.balance_paisa / 100).toLocaleString("en-PK")}` : "—"}
                      </span>
                      {!b.is_active && (
                        <span className="text-xs text-muted">Deactivated — hidden from pickers</span>
                      )}
                    </span>
                  )}
                  {editingId !== b.id && (
                    <span className="flex gap-2">
                      <button
                        type="button"
                        className={btnGhostCls}
                        onClick={() => {
                          setEditingId(b.id);
                          setEditName(b.name);
                          setEditAccountNo(b.account_no ?? "");
                        }}
                      >
                        Rename
                      </button>
                      {!b.is_card_bank && b.is_active && (
                        <button
                          type="button"
                          className={btnGhostCls}
                          onClick={() => void onSetCardBank(b)}
                        >
                          Set as Card Bank
                        </button>
                      )}
                      <button
                        type="button"
                        className={btnGhostCls}
                        onClick={() => void onToggleActive(b)}
                      >
                        {b.is_active ? "Deactivate" : "Activate"}
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {notice && (
            <p className="mt-3 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
        </>
      )}
    </SettingsCard>
  );
}
function CounterPaymentsCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cardEnabled, setCardEnabled] = useState(false);
  const [jazzcashEnabled, setJazzcashEnabled] = useState(false);
  const [easypaisaEnabled, setEasypaisaEnabled] = useState(false);

  const apply = useCallback((s: RetailPaymentSettings) => {
    setCardEnabled(s.retail_card_payments_enabled);
    setJazzcashEnabled(s.retail_jazzcash_enabled);
    setEasypaisaEnabled(s.retail_easypaisa_enabled);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ settings: RetailPaymentSettings }>("/api/retail/settings/payments");
        apply(data.settings);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load counter payment settings");
      } finally {
        setLoaded(true);
      }
    })();
  }, [apply]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/retail/settings/payments", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          retailCardPaymentsEnabled: cardEnabled,
          retailJazzcashEnabled: jazzcashEnabled,
          retailEasypaisaEnabled: easypaisaEnabled,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { settings?: RetailPaymentSettings; error?: string };
      if (!res.ok || !data.settings) throw new Error(data.error ?? "The settings could not be saved.");
      apply(data.settings);
      setNotice("Counter payment settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="counter-payments" title="Counter Payments — Card, JazzCash & EasyPaisa" summary="Payment methods on the counter">
      {!loaded ? (
        <p className="text-sm text-muted">Loading settings…</p>
      ) : (
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
          <div className="space-y-3">
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={cardEnabled} onChange={(e) => setCardEnabled(e.target.checked)} />
              <span>
                Card payments on the counter
                <span className="block text-xs text-muted">Show the Card tender on the Retail Counter. Card sales are charged exactly the bill total and recorded as card on the sale.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={jazzcashEnabled} onChange={(e) => setJazzcashEnabled(e.target.checked)} />
              <span>
                JazzCash on the counter
                <span className="block text-xs text-muted">Show the JazzCash tender on the Retail Counter. JazzCash sales are charged exactly the bill total and recorded as JazzCash on the sale, so the day-close can tell wallets apart from cards.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={easypaisaEnabled} onChange={(e) => setEasypaisaEnabled(e.target.checked)} />
              <span>
                EasyPaisa on the counter
                <span className="block text-xs text-muted">Show the EasyPaisa tender on the Retail Counter. EasyPaisa sales are charged exactly the bill total and recorded as EasyPaisa on the sale.</span>
              </span>
            </label>
          </div>
          <p className="rounded-xl border border-line bg-inset/50 px-3.5 py-2.5 text-sm text-muted">
            Cash and Credit are always available on the counter and are never switched off here. A tender switched off while a bill is held falls back to Cash when that bill is resumed.
          </p>
          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          <button type="submit" className={btnCls} disabled={busy}>
            {busy ? "Saving…" : "Save these settings"}
          </button>
        </form>
      )}
    </SettingsCard>
  );
}

/** Wave 3 settings (065) — scale barcodes, GST on bills, tax
 *  authority. Its own card and save path
 *  (GET/PATCH /api/retail/settings/wave3). The FBR status line is
 *  the exact honest wording from lib/retail-fbr.ts: the machinery
 *  is built but inactive — no credentials are configured, so
 *  nothing can be sent to FBR. */
function Wave3Card() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scaleEnabled, setScaleEnabled] = useState(false);
  const [scalePrefix, setScalePrefix] = useState("22");
  const [gstOnBills, setGstOnBills] = useState(false);
  const [authority, setAuthority] = useState<string>("FBR");
  const [fbrStatus, setFbrStatus] = useState<string>(FBR_NOT_ACTIVE_MESSAGE);

  const apply = useCallback((s: RetailWave3Settings) => {
    setScaleEnabled(s.retail_scale_barcode_enabled);
    setScalePrefix(s.retail_scale_barcode_prefix);
    setGstOnBills(s.retail_gst_on_bills_enabled);
    setAuthority(s.retail_tax_authority);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ settings: RetailWave3Settings; fbr_status?: string }>("/api/retail/settings/wave3");
        apply(data.settings);
        if (data.fbr_status) setFbrStatus(data.fbr_status);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load Wave 3 settings");
      } finally {
        setLoaded(true);
      }
    })();
  }, [apply]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!/^\d{2}$/.test(scalePrefix.trim())) {
      setError("Scale barcode prefix must be exactly 2 digits.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/retail/settings/wave3", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          retailScaleBarcodeEnabled: scaleEnabled,
          retailScaleBarcodePrefix: scalePrefix.trim(),
          retailGstOnBillsEnabled: gstOnBills,
          retailTaxAuthority: authority,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { settings?: RetailWave3Settings; error?: string };
      if (!res.ok || !data.settings) throw new Error(data.error ?? "The settings could not be saved.");
      apply(data.settings);
      setNotice("Scale, GST and tax authority settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="wave3" title="Weighing Scales, GST on Bills & Tax Authority" summary="Scale, GST and tax authority">
      {!loaded ? (
        <p className="text-sm text-muted">Loading settings…</p>
      ) : (
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
          <div className="space-y-3">
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={scaleEnabled} onChange={(e) => setScaleEnabled(e.target.checked)} />
              <span>
                Weight-embedded scale barcodes
                <span className="block text-xs text-muted">Barcodes printed by a weighing scale (13 digits: 2-digit prefix, 5-digit item code, 5-digit weight in grams, 1 check digit) add the product at the printed weight. The item code must match the product&apos;s barcode or SKU. A connected USB/serial scale can also be read live from the Counter in Chromium browsers (Connect scale).</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={gstOnBills} onChange={(e) => setGstOnBills(e.target.checked)} />
              <span>
                GST on retail bills
                <span className="block text-xs text-muted">Compute GST on every bill using the GST rate and inclusive/exclusive setting in the Tax &amp; FBR card above, store it on the bill, and show it on the receipt and in the Sales Tax report. While this is off, bills do not change.</span>
              </span>
            </label>
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Scale barcode prefix" hint="The 2 digits your scale prints at the start of its barcodes. Default 22.">
              <input inputMode="numeric" value={scalePrefix} onChange={(e) => setScalePrefix(e.target.value)} className={inputCls} placeholder="22" />
            </Field>
            <Field label="Tax authority" hint="The authority this shop files sales tax with. Used as the label on receipts and the Sales Tax report.">
              <select value={authority} onChange={(e) => setAuthority(e.target.value)} className={inputCls}>
                {TAX_AUTHORITIES.map((a) => (
                  <option key={a} value={a}>{a}</option>
                ))}
              </select>
            </Field>
          </div>
          <p role="status" className="rounded-xl border border-line bg-inset/50 px-3.5 py-2.5 text-sm text-muted">
            {fbrStatus}. Invoices are not being sent to any authority by this system.
          </p>
          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          <button type="submit" className={btnCls} disabled={busy}>
            {busy ? "Saving…" : "Save these settings"}
          </button>
        </form>
      )}
    </SettingsCard>
  );
}

/** Wave 2 settings (061–064) — schemes, blind close, loyalty and
 *  salesman recovery. Its own card and save path
 *  (GET/PATCH /api/retail/settings/wave2). */
function Wave2Card() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [schemesEnabled, setSchemesEnabled] = useState(true);
  const [blindCloseEnabled, setBlindCloseEnabled] = useState(false);
  const [loyaltyEnabled, setLoyaltyEnabled] = useState(false);
  const [pointsPer100, setPointsPer100] = useState("1");
  const [paisaPerPoint, setPaisaPerPoint] = useState("100");
  const [recoveryEnabled, setRecoveryEnabled] = useState(true);
  // (185, Candela completion T2) Security On — hide customer
  // names in the counter's customer search (card no. + phone
  // tail only).
  const [customerSecurityOn, setCustomerSecurityOn] = useState(false);

  const apply = useCallback((s: RetailWave2Settings) => {
    setSchemesEnabled(s.retail_schemes_enabled);
    setBlindCloseEnabled(s.retail_blind_close_enabled);
    setLoyaltyEnabled(s.retail_loyalty_enabled);
    setPointsPer100(String(s.retail_loyalty_points_per_100rs));
    setPaisaPerPoint(String(s.retail_loyalty_paisa_per_point));
    setRecoveryEnabled(s.retail_salesman_recovery_enabled);
    setCustomerSecurityOn(s.retail_customer_security_on);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ settings: RetailWave2Settings }>("/api/retail/settings/wave2");
        apply(data.settings);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load Wave 2 settings");
      } finally {
        setLoaded(true);
      }
    })();
  }, [apply]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const per100 = Number(pointsPer100);
    const perPoint = Number(paisaPerPoint);
    if (!Number.isInteger(per100) || per100 < 0 || per100 > 10000) {
      setError("Points per Rs 100 must be a whole number between 0 and 10000.");
      return;
    }
    if (!Number.isInteger(perPoint) || perPoint < 0 || perPoint > 1000000) {
      setError("Paisa per point must be a whole number between 0 and 1000000 (100 paisa = Rs 1).");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/retail/settings/wave2", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          retailSchemesEnabled: schemesEnabled,
          retailBlindCloseEnabled: blindCloseEnabled,
          retailLoyaltyEnabled: loyaltyEnabled,
          retailLoyaltyPointsPer100Rs: per100,
          retailLoyaltyPaisaPerPoint: perPoint,
          retailSalesmanRecoveryEnabled: recoveryEnabled,
          retailCustomerSecurityOn: customerSecurityOn,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { settings?: RetailWave2Settings; error?: string };
      if (!res.ok || !data.settings) throw new Error(data.error ?? "The settings could not be saved.");
      apply(data.settings);
      setNotice("Schemes, cash, loyalty and recovery settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="wave2" title="Schemes, Blind Close, Loyalty & Recovery" summary="Schemes, loyalty and recovery">
      {!loaded ? (
        <p className="text-sm text-muted">Loading settings…</p>
      ) : (
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
          <div className="space-y-3">
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={schemesEnabled} onChange={(e) => setSchemesEnabled(e.target.checked)} />
              <span>
                Schemes &amp; promotions
                <span className="block text-xs text-muted">Tenant schemes (buy X get Y, bundles, percent / flat off) apply automatically at the counter while active. With no schemes defined, nothing changes.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={blindCloseEnabled} onChange={(e) => setBlindCloseEnabled(e.target.checked)} />
              <span>
                Blind cash close
                <span className="block text-xs text-muted">On the Shift Close screen, the cashier enters the counted cash without seeing the expected figures; expected cash and variance are revealed only after the count is submitted.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={loyaltyEnabled} onChange={(e) => setLoyaltyEnabled(e.target.checked)} />
              <span>
                Loyalty points
                <span className="block text-xs text-muted">Customers attached to a bill earn points on the amount paid and can redeem points against later bills at the counter.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={recoveryEnabled} onChange={(e) => setRecoveryEnabled(e.target.checked)} />
              <span>
                Salesman recovery follow-up
                <span className="block text-xs text-muted">Shows the Recovery Follow-up view on the Customer screen: outstanding balances grouped by the salesman assigned to each customer.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={customerSecurityOn} onChange={(e) => setCustomerSecurityOn(e.target.checked)} aria-label="Customer Security On" />
              <span>
                Customer Security On
                <span className="block text-xs text-muted">Hides customer names in the counter&apos;s customer search — only the member card number and the last digits of the phone are shown until a customer is attached.</span>
              </span>
            </label>
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Loyalty points earned per Rs 100" hint="Points a customer earns for each full Rs 100 paid on a bill.">
              <input inputMode="numeric" value={pointsPer100} onChange={(e) => setPointsPer100(e.target.value)} className={inputCls} placeholder="1" />
            </Field>
            <Field label="Value of one loyalty point (paisa)" hint="100 paisa = Rs 1 per point. Redemption never takes a bill below zero.">
              <input inputMode="numeric" value={paisaPerPoint} onChange={(e) => setPaisaPerPoint(e.target.value)} className={inputCls} placeholder="100" />
            </Field>
          </div>
          <p className="text-xs text-muted">
            The customer display (Counter → Customer Display) works on a second screen of the
            same device as the till — open it on the second monitor and it follows the bill
            being built on this device.
          </p>
          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          <button type="submit" className={btnCls} disabled={busy}>
            {busy ? "Saving…" : "Save these settings"}
          </button>
        </form>
      )}
    </SettingsCard>
  );
}

/** Counter Behaviour (187, Candela completion T4; 188, T5) — the
 *  cashier price-edit right (Candela D5), the negative-stock
 *  mode (O5), auto invoice holding on New (O1), the default
 *  salesperson (I2) and item-wise salesperson / SP Code (D3/I3)
 *  (GET/PATCH /api/retail/settings/counter).
 *  Defaults keep today's behaviour: cashiers may edit rates,
 *  short stock blocks the sale, Clear discards, no default
 *  salesperson, no SP Code column. */
function CounterBehaviourCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cashierPriceEdit, setCashierPriceEdit] = useState(true);
  const [negativeStockMode, setNegativeStockMode] = useState<NegativeStockMode>("block");
  const [autoHoldOnNew, setAutoHoldOnNew] = useState(false);
  const [defaultSalespersonId, setDefaultSalespersonId] = useState<string>("");
  const [itemWiseSalesperson, setItemWiseSalesperson] = useState(false);
  const [separateLinePerScan, setSeparateLinePerScan] = useState(false);
  const [cashierBackdate, setCashierBackdate] = useState(true);
  // (253, owner Dec 20) F8 profit scope is the owner's switch
  // alone — only send it when the owner actually changed it, so
  // a supervisor saving the other counter settings is never
  // blocked by it.
  const [f8AllItemsProfit, setF8AllItemsProfit] = useState(true);
  const [savedF8AllItemsProfit, setSavedF8AllItemsProfit] = useState(true);
  // This system's counter number (per-device, localStorage — NOT a
  // tenant setting): system 1 shows Counter 1, system 2 Counter 2.
  const [deviceCounterNo, setDeviceCounterNo] = useState(1);
  const [salespersons, setSalespersons] = useState<{ id: string; name: string }[]>([]);

  const apply = useCallback((s: RetailCounterSettings) => {
    setCashierPriceEdit(s.retail_cashier_price_edit_enabled);
    setNegativeStockMode(s.retail_negative_stock_mode);
    setAutoHoldOnNew(s.retail_auto_hold_on_new_enabled);
    setDefaultSalespersonId(s.retail_default_salesperson_id ?? "");
    setItemWiseSalesperson(s.retail_item_wise_salesperson_enabled);
    setSeparateLinePerScan(s.retail_separate_line_per_scan);
    setCashierBackdate(s.retail_cashier_backdate_enabled);
    setF8AllItemsProfit(s.retail_f8_all_items_profit_enabled);
    setSavedF8AllItemsProfit(s.retail_f8_all_items_profit_enabled);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ settings: RetailCounterSettings }>("/api/retail/settings/counter");
        apply(data.settings);
        setDeviceCounterNo(readDeviceCounterNo());
        const sp = await apiGet<{ salespersons?: { id: string; name: string; is_active?: boolean }[] }>(
          "/api/retail/salespersons",
        ).catch(() => ({ salespersons: [] }));
        setSalespersons((sp.salespersons ?? []).filter((s) => s.is_active !== false));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load counter settings");
      } finally {
        setLoaded(true);
      }
    })();
  }, [apply]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/retail/settings/counter", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          retailCashierPriceEditEnabled: cashierPriceEdit,
          retailNegativeStockMode: negativeStockMode,
          retailAutoHoldOnNewEnabled: autoHoldOnNew,
          retailDefaultSalespersonId: defaultSalespersonId === "" ? null : defaultSalespersonId,
          retailItemWiseSalespersonEnabled: itemWiseSalesperson,
          retailSeparateLinePerScan: separateLinePerScan,
          retailCashierBackdateEnabled: cashierBackdate,
          ...(f8AllItemsProfit !== savedF8AllItemsProfit
            ? { retailF8AllItemsProfitEnabled: f8AllItemsProfit }
            : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { settings?: RetailCounterSettings; error?: string };
      if (!res.ok || !data.settings) throw new Error(data.error ?? "The settings could not be saved.");
      apply(data.settings);
      setNotice("Counter behaviour settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="counter-behaviour" title="Counter Behaviour" summary="How the counter behaves">
      {!loaded ? (
        <p className="text-sm text-muted">Loading settings…</p>
      ) : (
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
          <div className="space-y-3">
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={cashierPriceEdit} onChange={(e) => setCashierPriceEdit(e.target.checked)} aria-label="Cashier can edit prices" />
              <span>
                Cashier can edit prices
                <span className="block text-xs text-muted">When on, a cashier may type a different rate on a bill line (products that allow price change only). When off, only the owner and supervisor can change a rate — the cashier&apos;s rate boxes are locked and the server refuses a changed rate.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={autoHoldOnNew} onChange={(e) => setAutoHoldOnNew(e.target.checked)} aria-label="Hold the bill on New Bill" />
              <span>
                Hold the bill on New Bill
                <span className="block text-xs text-muted">Starting a new bill (Clear / Ctrl+D) with items on it holds the current bill first instead of discarding it. If all 5 holding places are full, the bill stays open.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={itemWiseSalesperson} onChange={(e) => setItemWiseSalesperson(e.target.checked)} aria-label="Item-wise salesperson" />
              <span>
                Item-wise salesperson (SP Code column)
                <span className="block text-xs text-muted">Shows an SP Code column on the counter so each line can carry its own salesperson — useful when different counters serve one bill. Lines left blank follow the bill salesperson. The Sales by Salesperson report splits sales the same way.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={separateLinePerScan} onChange={(e) => setSeparateLinePerScan(e.target.checked)} aria-label="Separate line per scan" />
              <span>
                Separate line per scan
                <span className="block text-xs text-muted">Every scan or add gets its own bill line instead of adding to the quantity of the same item already on the bill. When off, scanning the same item again increases its quantity on one line (the usual way).</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={f8AllItemsProfit} onChange={(e) => setF8AllItemsProfit(e.target.checked)} aria-label="F8 shows profit of all bill items" />
              <span>
                F8 shows profit of all bill items (owner only)
                <span className="block text-xs text-muted">When on (the default), pressing F8 on the counter shows the profit of all items on the bill together. When off, F8 shows only the selected item&apos;s profit. Only the owner can change this setting.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={cashierBackdate} onChange={(e) => setCashierBackdate(e.target.checked)} aria-label="Cashier can back-date sales" />
              <span>
                Cashier can back-date sales
                <span className="block text-xs text-muted">When on, a cashier may pick an earlier sale date at checkout (for example, a bill punched the next morning). When off, only the owner and supervisor can back-date — the cashier&apos;s date is locked to today and the server refuses an earlier date.</span>
              </span>
            </label>
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="When stock is short" hint="Block refuses the item at the counter. Warn and Allow ask Yes/No when the item is punched — Yes adds it and the stock goes negative until the next goods arrive; Warn also records the warning on the sale.">
              <select value={negativeStockMode} onChange={(e) => setNegativeStockMode(e.target.value as NegativeStockMode)} className={inputCls} aria-label="Negative stock mode">
                <option value="block">Block the sale</option>
                <option value="warn">Warn and ask</option>
                <option value="allow">Allow — ask Yes/No</option>
              </select>
            </Field>
            <Field label="Default salesperson" hint="The salesperson every new bill starts with. The cashier can still change it on the bill.">
              <select value={defaultSalespersonId} onChange={(e) => setDefaultSalespersonId(e.target.value)} className={inputCls} aria-label="Default salesperson">
                <option value="">None</option>
                {salespersons.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Counter number on this system" hint="This system's own counter number — set 1 on the first system, 2 on the second, 3 on the third, and so on. Every system must have a different number: two systems on the same number are the same counter. Counter numbers go up to 79 (80 to 89 are Supervisor tills and 90 to 99 are Owner tills). Saved on this system only, not for the whole shop.">
              <input
                type="number"
                min={1}
                max={MAX_COUNTER_NO}
                step={1}
                value={deviceCounterNo}
                onChange={(e) => {
                  const v = parseDeviceCounterNo(
                    Math.trunc(Number(e.target.value) || 1),
                  );
                  setDeviceCounterNo(v);
                  writeDeviceCounterNo(v);
                }}
                className={inputCls}
                aria-label="Counter number on this system"
              />
            </Field>
          </div>
          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          <button type="submit" className={btnCls} disabled={busy}>
            {busy ? "Saving…" : "Save these settings"}
          </button>
        </form>
      )}
    </SettingsCard>
  );
}

/** Cash Handling (165, Phase 2) — the cash-truth settings:
 *  (GET/PATCH /api/retail/settings/cash). Money fields are shown
 *  in rupees and stored in paisa; the idle lock is in minutes
 *  (0 = never locks). */
function CashCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drawerEnabled, setDrawerEnabled] = useState(false);
  const [idleMinutes, setIdleMinutes] = useState("0");
  const [thresholdRs, setThresholdRs] = useState("1000");
  const [defaultFloatRs, setDefaultFloatRs] = useState("0");
  const [floatFromLastClose, setFloatFromLastClose] = useState(true);
  // (235) The last-close float switch is the owner's alone — only
  // send it when the owner actually changed it, so a supervisor
  // saving the other cash settings is never blocked by it.
  const [savedFloatFromLastClose, setSavedFloatFromLastClose] = useState(true);
  // (252) Same owner-only rule for the held-bill close block:
  // only send it when the owner actually changed it.
  const [blockCloseHeldBills, setBlockCloseHeldBills] = useState(true);
  const [savedBlockCloseHeldBills, setSavedBlockCloseHeldBills] = useState(true);

  const apply = useCallback((s: RetailCashSettings) => {
    setDrawerEnabled(s.retail_cash_drawer_enabled);
    setIdleMinutes(String(s.retail_idle_lock_minutes));
    setThresholdRs(String(Math.round(s.retail_count_variance_threshold_paisa / 100)));
    setDefaultFloatRs(String(Math.round(s.retail_default_float_paisa / 100)));
    setFloatFromLastClose(s.retail_opening_float_from_last_close);
    setSavedFloatFromLastClose(s.retail_opening_float_from_last_close);
    setBlockCloseHeldBills(s.retail_block_close_with_held_bills);
    setSavedBlockCloseHeldBills(s.retail_block_close_with_held_bills);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ settings: RetailCashSettings }>("/api/retail/settings/cash");
        apply(data.settings);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load cash settings");
      } finally {
        setLoaded(true);
      }
    })();
  }, [apply]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const idle = Number(idleMinutes);
    const threshold = Number(thresholdRs);
    const floatRs = Number(defaultFloatRs);
    if (!Number.isInteger(idle) || idle < 0 || idle > 480) {
      setError("Idle lock minutes must be a whole number between 0 and 480 (0 = never locks).");
      return;
    }
    if (!Number.isInteger(threshold) || threshold < 0 || threshold > 1000000) {
      setError("The approval limit must be a whole number of rupees between 0 and 1,000,000.");
      return;
    }
    if (!Number.isInteger(floatRs) || floatRs < 0 || floatRs > 1000000) {
      setError("The default float must be a whole number of rupees between 0 and 1,000,000.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/retail/settings/cash", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          retailCashDrawerEnabled: drawerEnabled,
          retailIdleLockMinutes: idle,
          retailCountVarianceThresholdPaisa: threshold * 100,
          retailDefaultFloatPaisa: floatRs * 100,
          ...(floatFromLastClose !== savedFloatFromLastClose
            ? { retailOpeningFloatFromLastClose: floatFromLastClose }
            : {}),
          ...(blockCloseHeldBills !== savedBlockCloseHeldBills
            ? { retailBlockCloseWithHeldBills: blockCloseHeldBills }
            : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { settings?: RetailCashSettings; error?: string };
      if (!res.ok || !data.settings) throw new Error(data.error ?? "The settings could not be saved.");
      apply(data.settings);
      setNotice("Cash handling settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="cash" title="Cash Handling" summary="Opening float, drawer and held bills">
      {!loaded ? (
        <p className="text-sm text-muted">Loading settings…</p>
      ) : (
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
          <div className="space-y-3">
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={drawerEnabled} onChange={(e) => setDrawerEnabled(e.target.checked)} />
              <span>
                Open the cash drawer on a cash sale
                <span className="block text-xs text-muted">
                  When a cash bill completes at the counter, the drawer attached to the cashier
                  printer opens automatically. With no drawer attached nothing happens — the sale
                  is never blocked or delayed by it. Set the Bill printer in the Printers card below first.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={floatFromLastClose} onChange={(e) => setFloatFromLastClose(e.target.checked)} />
              <span>
                Opening float from last close (owner only)
                <span className="block text-xs text-muted">
                  On: the next session opens only with the cash kept from the last close
                  (counted cash minus bank deposit) — the opening float field is locked to
                  that amount. Off: the cashier can write any opening float. Only the owner
                  can change this.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={blockCloseHeldBills} onChange={(e) => setBlockCloseHeldBills(e.target.checked)} />
              <span>
                Block Shift/Day Close with pending held bills (owner only)
                <span className="block text-xs text-muted">
                  On: if any held bill is still pending, Shift Close and Day Close
                  will not close — clear the held bills first with Alt+T (resume or
                  discard). Off: the shift can close even with held bills pending;
                  the held bills stay safe and can be opened in the next session
                  with Alt+T. Only the owner can change this.
                </span>
              </span>
            </label>
          </div>
          <div className="grid gap-5 sm:grid-cols-3">
            <Field label="Lock the till after (minutes)" hint="0 = the till never locks itself. After this many minutes without use, the till asks for the sign-in PIN again. The bill stays exactly as it was.">
              <input inputMode="numeric" value={idleMinutes} onChange={(e) => setIdleMinutes(e.target.value)} className={inputCls} placeholder="0" />
            </Field>
            <Field label="Supervisor approval for stock counts (Rs)" hint="A stock count whose largest line difference is worth more than this needs a supervisor PIN before it can be finalized.">
              <input inputMode="numeric" value={thresholdRs} onChange={(e) => setThresholdRs(e.target.value)} className={inputCls} placeholder="1000" />
            </Field>
            <Field label="Default opening float (Rs)" hint="The float prefilled on the Shift Close count form each day. The cashier can still change it.">
              <input inputMode="numeric" value={defaultFloatRs} onChange={(e) => setDefaultFloatRs(e.target.value)} className={inputCls} placeholder="0" />
            </Field>
          </div>
          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          <button type="submit" className={btnCls} disabled={busy}>
            {busy ? "Saving…" : "Save these settings"}
          </button>
        </form>
      )}
    </SettingsCard>
  );
}



/** Printers (237, owner Dec 14, 2026: direct printer
 *  integration) — the three Windows printer names direct
 *  printing routes to: Bill (thermal slip), Label (barcode
 *  labels) and A4 / Report. Names must match Windows exactly.
 *  Bill slips print silently through AsanPrint first, then QZ
 *  Tray; labels and report sheets go through QZ Tray; anything
 *  unavailable falls back to the browser print dialog and a
 *  sale is never blocked. Saved via /api/settings/printers
 *  (owner, PIN-verified session). */
function PrintersCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [billPrinter, setBillPrinter] = useState("");
  const [labelPrinter, setLabelPrinter] = useState("");
  const [reportPrinter, setReportPrinter] = useState("");
  const [asanPrint, setAsanPrint] = useState<boolean | null>(null);
  const [qz, setQz] = useState<boolean | null>(null);
  const [pcPrinters, setPcPrinters] = useState<string[] | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const checkStatus = useCallback(async () => {
    clearAsanPrintCache();
    const [running, printers, qzUp] = await Promise.all([
      isAsanPrintRunning().catch(() => false),
      asanPrintPrinters().catch(() => null),
      qzAvailable().catch(() => false),
    ]);
    setAsanPrint(running);
    setPcPrinters(printers);
    setQz(qzUp);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{
          printers: {
            invoice_printer: string | null;
            label_printer: string | null;
            report_printer: string | null;
          };
        }>("/api/settings/printers");
        setBillPrinter(data.printers.invoice_printer ?? "");
        setLabelPrinter(data.printers.label_printer ?? "");
        setReportPrinter(data.printers.report_printer ?? "");
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load printer settings");
      } finally {
        setLoaded(true);
      }
      void checkStatus();
    })();
  }, [checkStatus]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/settings/printers", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          invoicePrinter: billPrinter.trim(),
          labelPrinter: labelPrinter.trim(),
          reportPrinter: reportPrinter.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        printers?: {
          invoice_printer: string | null;
          label_printer: string | null;
          report_printer: string | null;
        };
        error?: string;
      };
      if (!res.ok || !data.printers) {
        throw new Error(data.error ?? "The printer settings could not be saved.");
      }
      setBillPrinter(data.printers.invoice_printer ?? "");
      setLabelPrinter(data.printers.label_printer ?? "");
      setReportPrinter(data.printers.report_printer ?? "");
      setNotice("Printer settings saved. Bills will print directly to the Bill printer.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The printer settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function onTest(roleLabel: string, printer: string) {
    setError(null);
    setNotice(null);
    if (!printer.trim()) {
      setError(`Write the ${roleLabel} printer name first, then test.`);
      return;
    }
    setTesting(roleLabel);
    try {
      const outcome = await sendPrinterTestPrint({ printer, roleLabel });
      if (outcome === "sent") {
        setNotice(`Test print sent to ${printer.trim()}. Check the printer.`);
      } else if (outcome === "not-connected") {
        setError(
          "Printer not connected on this PC — AsanPrint is not running and QZ Tray was not found. Start AsanPrint on this PC, then test again. Printing still works through the browser dialog meanwhile.",
        );
      } else {
        setError(
          `Test print failed for ${printer.trim()}. Check the printer is on, has paper, and the name matches Windows exactly.`,
        );
      }
      void checkStatus();
    } finally {
      setTesting(null);
    }
  }

  const statusLine = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return "Not set — browser print dialog will open.";
    if (pcPrinters && pcPrinters.length > 0) {
      return pcPrinters.includes(trimmed)
        ? "Found on this PC."
        : "Not found on this PC — check the name matches Windows exactly.";
    }
    return asanPrint
      ? "AsanPrint is running on this PC."
      : "AsanPrint is not running on this PC.";
  };

  const fields: {
    label: string;
    hint: string;
    value: string;
    set: (v: string) => void;
    placeholder: string;
  }[] = [
    {
      label: "Bill printer",
      hint: "Thermal slip printer at the counter. Paid bills print here directly, no dialog.",
      value: billPrinter,
      set: setBillPrinter,
      placeholder: "e.g. BlackCopper 80mm Series(1)",
    },
    {
      label: "Label printer",
      hint: "Barcode label printer. Barcode labels and stickers print here directly.",
      value: labelPrinter,
      set: setLabelPrinter,
      placeholder: "e.g. Label Printer",
    },
    {
      label: "A4 / Report printer",
      hint: "Office printer for report sheets. Report Print goes here directly.",
      value: reportPrinter,
      set: setReportPrinter,
      placeholder: "e.g. HP LaserJet",
    },
  ];

  return (
    <SettingsCard id="printers" title="Printers" summary="Bill, label and report printers">
      {!loaded ? (
        <p className="text-sm text-muted">Loading printer settings…</p>
      ) : (
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
          <p className="text-sm leading-relaxed text-muted">
            Write each printer name exactly as Windows shows it on the counter PC.
            Bills print directly with no dialog when AsanPrint is running on that PC
            (QZ Tray is the second path); if neither is available, the browser print
            dialog opens instead and the sale is never blocked.
          </p>
          <p
            role="status"
            className={`rounded-xl border px-3.5 py-2.5 text-sm shadow-sm ${
              asanPrint
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border-amber-500/30 bg-amber-500/10 text-amber-300"
            }`}
          >
            {asanPrint === null
              ? "Checking this PC for AsanPrint…"
              : asanPrint
                ? `AsanPrint is running on this PC${pcPrinters && pcPrinters.length > 0 ? ` — printers found: ${pcPrinters.join(", ")}` : ""}.`
                : `AsanPrint is not running on this PC${qz ? " — QZ Tray was found and will be used" : " and QZ Tray was not found"}. Start AsanPrint on the counter PC for direct bill printing.`}
          </p>
          <div className="grid gap-5 lg:grid-cols-3">
            {fields.map((f) => (
              <div key={f.label} className="space-y-2">
                <Field label={f.label} hint={f.hint}>
                  <input
                    value={f.value}
                    onChange={(e) => f.set(e.target.value)}
                    className={inputCls}
                    placeholder={f.placeholder}
                    aria-label={f.label}
                    list="retail-pc-printers"
                  />
                </Field>
                <p className="text-xs text-muted">{statusLine(f.value)}</p>
                <button
                  type="button"
                  className={btnGhostCls}
                  disabled={testing !== null}
                  onClick={() => void onTest(f.label, f.value)}
                >
                  {testing === f.label ? "Sending test…" : `Test ${f.label.toLowerCase()}`}
                </button>
              </div>
            ))}
          </div>
          {pcPrinters && pcPrinters.length > 0 && (
            <datalist id="retail-pc-printers">
              {pcPrinters.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          )}
          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnCls} disabled={busy}>
              {busy ? "Saving…" : "Save printer settings"}
            </button>
            <button type="button" className={btnGhostCls} onClick={() => void checkStatus()}>
              Check this PC again
            </button>
          </div>
        </form>
      )}
    </SettingsCard>
  );
}

/** Shift Time (231, owner Dec 10, 2026: 07:00 AM to 03:00 AM) —
 *  GET/PATCH /api/retail/settings/shift. Sales after midnight up
 *  to the shift end time stay in the same shift everywhere:
 *  My Today, Shift Close, Day Close, dashboard, reports. */
function ShiftTimeCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [startTime, setStartTime] = useState("07:00");
  const [endTime, setEndTime] = useState("03:00");

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ settings: { shift_start_time: string; shift_end_time: string } }>(
          "/api/retail/settings/shift",
        );
        setStartTime(data.settings.shift_start_time);
        setEndTime(data.settings.shift_end_time);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load shift time");
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (startTime === endTime) {
      setError("Shift start time and shift end time cannot be the same.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/retail/settings/shift", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ shiftStartTime: startTime, shiftEndTime: endTime }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        settings?: { shift_start_time: string; shift_end_time: string };
        error?: string;
      };
      if (!res.ok || !data.settings) throw new Error(data.error ?? "The settings could not be saved.");
      setStartTime(data.settings.shift_start_time);
      setEndTime(data.settings.shift_end_time);
      setNotice("Shift time saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="shift-time" title="Shift Time" summary="Shift start and end time">
      {!loaded ? (
        <p className="text-sm text-muted">Loading settings…</p>
      ) : (
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
          <p className="text-sm text-muted">
            One shift runs from the start time to the end time next morning. Sales after
            midnight up to the end time stay in the same shift in My Today, Shift Close and
            reports.
          </p>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Shift start time" hint="The shift starts at this time in the morning.">
              <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className={inputCls} />
            </Field>
            <Field label="Shift end time" hint="The shift ends at this time next morning.">
              <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className={inputCls} />
            </Field>
          </div>
          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          <button type="submit" className={btnCls} disabled={busy}>
            {busy ? "Saving…" : "Save these settings"}
          </button>
        </form>
      )}
    </SettingsCard>
  );
}

interface TaxResponse {
  settings: RetailTaxSettings;
}

/** Business Profile (Xona full-parity, Nov 2026) — the Business
 *  Settings fields Xona has that the retail suite was missing:
 *  Business Name, Address and Phone (GET/PATCH
 *  /api/retail/settings/business). Stored on columns that already
 *  exist — Business Name is tenants.name (the receipt's shopName;
 *  the slug is never touched), Address/Phone are the first active
 *  branch's address/phone. Logo, Thank You Note and the Scan-to-
 *  Pay QR live on the Receipt card below (143) and are not
 *  duplicated here. A default Sales Person name is deliberately
 *  NOT stored: the checkout already captures Sales Person per
 *  sale (145), and a stored default would need a new column. */
function BusinessProfileCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [saved, setSaved] = useState<RetailBusinessProfile | null>(null);
  const [businessName, setBusinessName] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");

  const apply = useCallback((p: RetailBusinessProfile) => {
    setSaved(p);
    setBusinessName(p.business_name);
    setAddress(p.address ?? "");
    setPhone(p.phone ?? "");
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ profile: RetailBusinessProfile }>("/api/retail/settings/business");
        apply(data.profile);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load the business profile");
      } finally {
        setLoaded(true);
      }
    })();
  }, [apply]);

  const dirty =
    saved !== null &&
    (businessName.trim() !== saved.business_name ||
      address.trim() !== (saved.address ?? "") ||
      phone.trim() !== (saved.phone ?? ""));

  function onCancel() {
    if (!saved) return;
    setError(null);
    setNotice(null);
    setWarning(null);
    apply(saved);
    setNotice("Business profile changes discarded.");
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    if (!saved) return;
    setError(null);
    setNotice(null);
    setWarning(null);
    if (businessName.trim() === "") {
      setError("Business name is required — it prints on every receipt.");
      return;
    }
    if (!dirty) {
      setNotice("No business profile changes to save.");
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, string> = {};
      if (businessName.trim() !== saved.business_name) body.businessName = businessName.trim();
      if (address.trim() !== (saved.address ?? "")) body.address = address.trim();
      if (phone.trim() !== (saved.phone ?? "")) body.phone = phone.trim();
      const res = await fetch("/api/retail/settings/business", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as {
        profile?: RetailBusinessProfile;
        warning?: string;
        error?: string;
      };
      if (!res.ok || !data.profile) throw new Error(data.error ?? "The business profile could not be saved.");
      apply(data.profile);
      if (data.warning) setWarning(data.warning);
      setNotice("Business profile saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The business profile could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="business-profile" title="Business Profile" summary="Shop name, address and phone">
      {!loaded ? (
        <p className="text-sm text-muted">Loading business profile…</p>
      ) : (
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
          <p className="max-w-2xl text-sm leading-relaxed text-muted">
            The shop&apos;s name, address and phone. The business name prints at the top of every
            receipt and in the sidebar — it is the shop profile name, not a receipt line.
            The address and phone belong to the first active branch
            {saved?.branch_name ? ` (“${saved.branch_name}”)` : ""}.
          </p>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Business Name" hint="Printed on every receipt.">
              <input
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                className={inputCls}
                maxLength={120}
                placeholder="Shop name"
              />
            </Field>
            <Field label="Phone" hint="The shop's phone number. Leave empty to clear it.">
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className={inputCls}
                maxLength={40}
                placeholder="e.g. 0300 1234567"
              />
            </Field>
            <Field label="Address" hint="The shop's address. Leave empty to clear it.">
              <input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className={inputCls}
                maxLength={500}
                placeholder="e.g. Main Bazaar, Hasilpur"
              />
            </Field>
            <div className="flex items-end pb-1">
              <p className="text-sm text-muted">
                Sales Person is entered on each sale at checkout — there is no stored default
                for it yet.
              </p>
            </div>
          </div>
          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          {warning && (
            <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{warning}</span>
              <button type="button" onClick={() => setWarning(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          <div className="flex items-center gap-2">
            <button type="submit" className={btnCls} disabled={busy || !dirty}>
              {busy ? "Saving…" : "Save business profile"}
            </button>
            <button type="button" className={btnGhostCls} disabled={busy || !dirty} onClick={onCancel}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </SettingsCard>
  );
}

/** Receipt customisation (092, Xona parity Phase 6) — logo, Thank
 *  You Note and a "Scan to Pay" QR section for the printed receipt,
 *  with Save/Cancel (GET/PATCH /api/retail/settings/receipt).
 *
 *  Files are STAGED, not uploaded on pick: choosing a logo or QR
 *  image only previews it until Save, and Cancel drops the staged
 *  file and restores the saved values. Removing an image is staged
 *  the same way. The logo is the tenant's existing receipt_logo_url
 *  (027) — the shared /api/settings/receipt/logo route writes it,
 *  so there is no second logo store; the QR image has its own
 *  retail route (/api/retail/settings/receipt/qr).
 *
 *  The QR is an IMAGE ONLY: it is printed on receipts for customers
 *  to scan. It connects to no payment service and no payment
 *  credential is collected here — the card says so plainly. */
function ReceiptCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [saved, setSaved] = useState<RetailReceiptSettings | null>(null);
  const [shopName, setShopName] = useState("");
  const [note, setNote] = useState(DEFAULT_THANK_YOU_NOTE);
  const [qrTitle, setQrTitle] = useState(DEFAULT_QR_TITLE);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [qrImageUrl, setQrImageUrl] = useState<string | null>(null);
  const [pendingLogo, setPendingLogo] = useState<File | null>(null);
  const [pendingLogoPreview, setPendingLogoPreview] = useState<string | null>(null);
  const [pendingQr, setPendingQr] = useState<File | null>(null);
  const [pendingQrPreview, setPendingQrPreview] = useState<string | null>(null);
  const [logoRemoved, setLogoRemoved] = useState(false);
  const [qrRemoved, setQrRemoved] = useState(false);

  const apply = useCallback((s: RetailReceiptSettings) => {
    setSaved(s);
    setShopName(s.shopName ?? "");
    setNote(s.thankYouNote);
    setQrTitle(s.qrTitle);
    setLogoUrl(s.logoUrl);
    setQrImageUrl(s.qrImageUrl);
    setPendingLogo(null);
    setPendingLogoPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setPendingQr(null);
    setPendingQrPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setLogoRemoved(false);
    setQrRemoved(false);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ settings: RetailReceiptSettings }>("/api/retail/settings/receipt");
        apply(data.settings);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load receipt settings");
      } finally {
        setLoaded(true);
      }
    })();
  }, [apply]);

  const dirty =
    saved !== null &&
    (shopName.trim() !== (saved.shopName ?? "") ||
      note.trim() !== saved.thankYouNote ||
      qrTitle.trim() !== saved.qrTitle ||
      pendingLogo !== null ||
      pendingQr !== null ||
      logoRemoved ||
      qrRemoved);

  function onCancel() {
    if (!saved) return;
    setError(null);
    setNotice(null);
    apply(saved);
    setNotice("Receipt changes discarded.");
  }

  function pickFile(
    file: File | null,
    setPending: React.Dispatch<React.SetStateAction<File | null>>,
    setPreview: React.Dispatch<React.SetStateAction<string | null>>,
    clearRemoved: () => void,
  ): string | null {
    if (!file) return null;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      return "That file is not a JPG, PNG or WebP image.";
    }
    if (file.size > 2 * 1024 * 1024) {
      return "That image is too large — maximum 2 MB.";
    }
    setPending(file);
    setPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(file);
    });
    clearRemoved();
    return null;
  }

  async function uploadImage(
    path: string,
    file: File,
  ): Promise<{ ok: boolean; error?: string }> {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(path, { method: "POST", body: form });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) return { ok: false, error: data.error ?? "The image could not be uploaded." };
    return { ok: true };
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    if (!saved) return;
    setError(null);
    setNotice(null);
    if (shopName.trim().length > MAX_SHOP_NAME_LENGTH) {
      setError(`Shop name on slip must be at most ${MAX_SHOP_NAME_LENGTH} characters.`);
      return;
    }
    if (note.trim().length > MAX_THANK_YOU_NOTE_LENGTH) {
      setError(`Thank You Note must be at most ${MAX_THANK_YOU_NOTE_LENGTH} characters.`);
      return;
    }
    if (qrTitle.trim().length > MAX_QR_TITLE_LENGTH) {
      setError(`QR title must be at most ${MAX_QR_TITLE_LENGTH} characters.`);
      return;
    }
    if (!dirty) {
      setNotice("No receipt changes to save.");
      return;
    }
    setBusy(true);
    try {
      // Text fields first: only send what changed (an empty note or
      // title clears back to its default).
      const body: Record<string, string> = {};
      if (shopName.trim() !== (saved.shopName ?? "")) body.retailReceiptShopName = shopName.trim();
      if (note.trim() !== saved.thankYouNote) body.retailReceiptThankYouNote = note.trim();
      if (qrTitle.trim() !== saved.qrTitle) body.retailReceiptQrTitle = qrTitle.trim();
      let settings = saved;
      if (Object.keys(body).length > 0) {
        const res = await fetch("/api/retail/settings/receipt", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = (await res.json().catch(() => ({}))) as { settings?: RetailReceiptSettings; error?: string };
        if (!res.ok || !data.settings) throw new Error(data.error ?? "The receipt settings could not be saved.");
        settings = data.settings;
      }
      // Staged images: upload replaces, staged removal deletes.
      if (pendingLogo) {
        const up = await uploadImage("/api/settings/receipt/logo", pendingLogo);
        if (!up.ok) throw new Error(up.error);
      } else if (logoRemoved) {
        const res = await fetch("/api/settings/receipt/logo", { method: "DELETE" });
        if (!res.ok) throw new Error("The logo could not be removed.");
      }
      if (pendingQr) {
        const up = await uploadImage("/api/retail/settings/receipt/qr", pendingQr);
        if (!up.ok) throw new Error(up.error);
      } else if (qrRemoved) {
        const res = await fetch("/api/retail/settings/receipt/qr", { method: "DELETE" });
        if (!res.ok) throw new Error("The QR image could not be removed.");
      }
      // Re-read so the card shows exactly what is stored now.
      const fresh = await apiGet<{ settings: RetailReceiptSettings }>("/api/retail/settings/receipt");
      settings = fresh.settings;
      apply(settings);
      setNotice("Receipt settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The receipt settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  const logoPreview = pendingLogoPreview ?? (logoRemoved ? null : logoUrl);
  const qrPreview = pendingQrPreview ?? (qrRemoved ? null : qrImageUrl);

  return (
    <SettingsCard id="receipt" title="Receipt — Logo, Thank You Note & Scan to Pay" summary="Receipt logo, note and QR">
      {!loaded ? (
        <p className="text-sm text-muted">Loading receipt settings…</p>
      ) : (
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
          <p className="max-w-2xl text-sm leading-relaxed text-muted">
            What prints on every retail receipt. The logo appears at the top, the Thank You
            Note at the foot, and the QR code below it when one is set. Leaving the note or
            the QR title empty restores its default.
          </p>

          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Shop logo" hint="Printed at the top of the receipt. This is the same logo used on this business's other receipts — there is only one logo. JPG, PNG or WebP, max 2 MB.">
              {logoPreview ? (
                <div className="flex items-start gap-3">
                  <img src={logoPreview} alt="Shop logo preview" className="max-h-16 max-w-[160px] rounded-lg border border-line bg-white object-contain p-1" />
                  <button
                    type="button"
                    className="text-sm text-red-400 underline underline-offset-2"
                    onClick={() => {
                      setPendingLogo(null);
                      setPendingLogoPreview((prev) => {
                        if (prev) URL.revokeObjectURL(prev);
                        return null;
                      });
                      setLogoRemoved(true);
                    }}
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <p className="text-sm text-muted">No logo set — receipts print without one.</p>
              )}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="mt-2 block w-full text-sm text-ink2"
                onChange={(e) => {
                  const err = pickFile(
                    e.target.files?.[0] ?? null,
                    setPendingLogo,
                    setPendingLogoPreview,
                    () => setLogoRemoved(false),
                  );
                  if (err) setError(err);
                  e.target.value = "";
                }}
              />
            </Field>

            <Field label="Thank You Note" hint={`Printed at the foot of every receipt. Default: “${DEFAULT_THANK_YOU_NOTE}”`}>
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className={inputCls}
                placeholder={DEFAULT_THANK_YOU_NOTE}
                maxLength={MAX_THANK_YOU_NOTE_LENGTH}
              />
            </Field>

            <Field label="Shop name on slip" hint="Printed small at the top of every slip, instead of the Business Name. Leave empty to print the Business Name. This changes the slip only — the Business Name everywhere else stays the same.">
              <input
                value={shopName}
                onChange={(e) => setShopName(e.target.value)}
                className={inputCls}
                placeholder="e.g. Alkareem Cash and Carry"
                maxLength={MAX_SHOP_NAME_LENGTH}
              />
            </Field>
          </div>

          <div className="border-t border-line pt-5">
            <p className="text-sm font-medium text-ink2">Scan to Pay QR code</p>
            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted">
              Upload a QR code image (for example your JazzCash or EasyPaisa payment QR) and it
              prints on the receipt under this title. This is an image only — it does not
              connect to any payment service, and no payment details are stored here.
            </p>
            <div className="mt-4 grid gap-5 sm:grid-cols-2">
              <Field label="QR title" hint={`Shown above the QR code on the receipt. Default: “${DEFAULT_QR_TITLE}”.`}>
                <input
                  value={qrTitle}
                  onChange={(e) => setQrTitle(e.target.value)}
                  className={inputCls}
                  placeholder={DEFAULT_QR_TITLE}
                  maxLength={MAX_QR_TITLE_LENGTH}
                />
              </Field>
              <Field label="QR image" hint="JPG, PNG or WebP, max 2 MB. No QR section prints until an image is set.">
                {qrPreview ? (
                  <div className="flex items-start gap-3">
                    <img src={qrPreview} alt="QR code preview" className="h-20 w-20 rounded-lg border border-line bg-white object-contain p-1" />
                    <button
                      type="button"
                      className="text-sm text-red-400 underline underline-offset-2"
                      onClick={() => {
                        setPendingQr(null);
                        setPendingQrPreview((prev) => {
                          if (prev) URL.revokeObjectURL(prev);
                          return null;
                        });
                        setQrRemoved(true);
                      }}
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <p className="text-sm text-muted">No QR image set — no QR section prints.</p>
                )}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="mt-2 block w-full text-sm text-ink2"
                  onChange={(e) => {
                    const err = pickFile(
                      e.target.files?.[0] ?? null,
                      setPendingQr,
                      setPendingQrPreview,
                      () => setQrRemoved(false),
                    );
                    if (err) setError(err);
                    e.target.value = "";
                  }}
                />
              </Field>
            </div>
          </div>

          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          <div className="flex items-center gap-2">
            <button type="submit" className={btnCls} disabled={busy || !dirty}>
              {busy ? "Saving…" : "Save receipt settings"}
            </button>
            <button type="button" className="rounded-xl border border-line px-3.5 py-2 text-sm text-ink2" disabled={busy || !dirty} onClick={onCancel}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </SettingsCard>
  );
}

/** Wave 1 operations settings (056/057/060) — its own card and its
 *  own save path (GET/PATCH /api/retail/settings/operations). */
function OperationsCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tierEnabled, setTierEnabled] = useState(true);
  const [blindEnabled, setBlindEnabled] = useState(false);
  const [deadDays, setDeadDays] = useState("90");
  const [leadDays, setLeadDays] = useState("7");
  const [lowStockThreshold, setLowStockThreshold] = useState("5");
  // (Dec 8 2026, sell without stock) The same negative-stock mode
  // the Counter Behaviour card owns as a 3-way choice, shown here
  // as a plain on/off: on = sell even when stock is short (allow),
  // off = refuse (block). `loaded` remembers what the server sent
  // so a save that never touched the toggle never rewrites a
  // "warn" the owner set in Counter Behaviour.
  const [negativeStockMode, setNegativeStockMode] = useState<NegativeStockMode>("block");
  const [loadedNegativeStockMode, setLoadedNegativeStockMode] = useState<NegativeStockMode>("block");

  const apply = useCallback((s: RetailWave1Settings) => {
    setTierEnabled(s.retail_tier_pricing_enabled);
    setBlindEnabled(s.retail_blind_counts_enabled);
    setDeadDays(String(s.retail_dead_stock_days));
    setLeadDays(String(s.retail_forecast_lead_days));
    setLowStockThreshold(String(s.retail_low_stock_threshold));
    setNegativeStockMode(s.retail_negative_stock_mode);
    setLoadedNegativeStockMode(s.retail_negative_stock_mode);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ settings: RetailWave1Settings }>("/api/retail/settings/operations");
        apply(data.settings);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load operations settings");
      } finally {
        setLoaded(true);
      }
    })();
  }, [apply]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const dead = Number(deadDays);
    const lead = Number(leadDays);
    const lowStock = Number(lowStockThreshold);
    if (!Number.isInteger(dead) || dead < 1 || dead > 3650) {
      setError("Dead stock window must be a whole number of days between 1 and 3650.");
      return;
    }
    if (!Number.isInteger(lead) || lead < 0 || lead > 365) {
      setError("Lead days must be a whole number between 0 and 365.");
      return;
    }
    if (!Number.isInteger(lowStock) || lowStock < 0 || lowStock > 100000) {
      setError("Low stock alert level must be a whole number of base units between 0 and 100,000.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/retail/settings/operations", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          retailTierPricingEnabled: tierEnabled,
          retailBlindCountsEnabled: blindEnabled,
          retailDeadStockDays: dead,
          retailForecastLeadDays: lead,
          retailLowStockThreshold: lowStock,
          // Only rewrite the mode when this card's toggle moved it
          // — otherwise a "warn" set in Counter Behaviour survives
          // an unrelated operations save untouched.
          ...(negativeStockMode !== loadedNegativeStockMode
            ? { retailNegativeStockMode: negativeStockMode }
            : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { settings?: RetailWave1Settings; error?: string };
      if (!res.ok || !data.settings) throw new Error(data.error ?? "The settings could not be saved.");
      apply(data.settings);
      setNotice("Operations settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="operations" title="Stock & Pricing Operations" summary="Stock and pricing switches">
      {!loaded ? (
        <p className="text-sm text-muted">Loading operations settings…</p>
      ) : (
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
          <div className="space-y-3">
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={tierEnabled} onChange={(e) => setTierEnabled(e.target.checked)} />
              <span>
                Quantity price tiers
                <span className="block text-xs text-muted">When a bill line reaches a product&apos;s tier quantity, the tier price applies automatically at the counter. Products without tiers are unaffected.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={blindEnabled} onChange={(e) => setBlindEnabled(e.target.checked)} />
              <span>
                Blind stock counts
                <span className="block text-xs text-muted">New stock counts hide the expected quantities during counting; expected quantities and variances appear only after the count is finalized.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={negativeStockMode !== "block"} onChange={(e) => setNegativeStockMode(e.target.checked ? "allow" : "block")} aria-label="Sell without stock" />
              <span>
                Sell without stock
                <span className="block text-xs text-muted">
                  {negativeStockMode === "block"
                    ? "When off, an item that needs more stock than is on hand cannot be added at the counter."
                    : negativeStockMode === "warn"
                      ? "On — the cashier is asked Yes/No when a short-stock item is punched. Yes adds it, stock goes negative."
                      : "When on, punching a short-stock item asks Yes/No first — Yes adds it and stock goes below zero (minus) until new goods arrive."}
                </span>
              </span>
            </label>
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Dead stock window (days)" hint="A stocked product with no sale for this many days is listed as dead stock in Reports.">
              <input inputMode="numeric" value={deadDays} onChange={(e) => setDeadDays(e.target.value)} className={inputCls} placeholder="90" />
            </Field>
            <Field label="Reorder lead time (days)" hint="Supplier lead time used by the suggested reorder calculation in Reports, which is based on recent sales.">
              <input inputMode="numeric" value={leadDays} onChange={(e) => setLeadDays(e.target.value)} className={inputCls} placeholder="7" />
            </Field>
            <Field label="Low stock alert level (base units)" hint="A product at or below this quantity counts as low stock on the Stock screen and in stock alerts. Default 5.">
              <input inputMode="numeric" value={lowStockThreshold} onChange={(e) => setLowStockThreshold(e.target.value)} className={inputCls} placeholder="5" />
            </Field>
          </div>
          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          <button type="submit" className={btnCls} disabled={busy}>
            {busy ? "Saving…" : "Save operations settings"}
          </button>
        </form>
      )}
    </SettingsCard>
  );
}

/** Stock-truth settings (167, Phase 1) — purchase-order approval
 *  on/off, reorder suggestions on/off + lead days, and the
 *  near-expiry markdown rule (OFF by default — manual markdown
 *  only until the owner turns the rule on). Its own card and save
 *  path (GET/PATCH /api/retail/settings/stock). */
function StockTruthCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [poApproval, setPoApproval] = useState(true);
  const [reorderEnabled, setReorderEnabled] = useState(true);
  const [reorderLeadDays, setReorderLeadDays] = useState("7");
  const [markdownEnabled, setMarkdownEnabled] = useState(false);
  const [markdownPercent, setMarkdownPercent] = useState("20");
  const [markdownHours, setMarkdownHours] = useState("24");
  const [expiryWarningDays, setExpiryWarningDays] = useState("30");

  const apply = useCallback((s: RetailPhase1Settings) => {
    setPoApproval(s.retail_po_approval_required);
    setReorderEnabled(s.retail_reorder_enabled);
    setReorderLeadDays(String(s.retail_reorder_lead_days));
    setMarkdownEnabled(s.retail_markdown_enabled);
    setMarkdownPercent(String(s.retail_markdown_percent));
    setMarkdownHours(String(s.retail_markdown_hours_before_expiry));
    setExpiryWarningDays(String(s.retail_expiry_warning_days));
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ settings: RetailPhase1Settings }>("/api/retail/settings/stock");
        apply(data.settings);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load stock settings");
      } finally {
        setLoaded(true);
      }
    })();
  }, [apply]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const lead = Number(reorderLeadDays);
    const pct = Number(markdownPercent);
    const hours = Number(markdownHours);
    const expiryDays = Number(expiryWarningDays);
    if (!Number.isInteger(lead) || lead < 0 || lead > 365) {
      setError("Reorder lead days must be a whole number between 0 and 365.");
      return;
    }
    if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
      setError("Markdown percent must be a whole number between 0 and 100.");
      return;
    }
    if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
      setError("Markdown window must be a whole number of hours between 1 and 720.");
      return;
    }
    if (!Number.isInteger(expiryDays) || expiryDays < 1 || expiryDays > 90) {
      setError("Expiry warning must be a whole number of days between 1 and 90.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/retail/settings/stock", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          retailPoApprovalRequired: poApproval,
          retailReorderEnabled: reorderEnabled,
          retailReorderLeadDays: lead,
          retailMarkdownEnabled: markdownEnabled,
          retailMarkdownPercent: pct,
          retailMarkdownHoursBeforeExpiry: hours,
          retailExpiryWarningDays: expiryDays,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { settings?: RetailPhase1Settings; error?: string };
      if (!res.ok || !data.settings) throw new Error(data.error ?? "The settings could not be saved.");
      apply(data.settings);
      setNotice("Stock settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="stock-truth" title="Purchase Orders, Reorder & Markdown" summary="Reorder and markdown rules">
      {!loaded ? (
        <p className="text-sm text-muted">Loading stock settings…</p>
      ) : (
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
          <div className="space-y-3">
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={poApproval} onChange={(e) => setPoApproval(e.target.checked)} />
              <span>
                Purchase orders need approval
                <span className="block text-xs text-muted">When on, a draft order must be approved before it can be placed with the supplier. When off, approving sends it straight to “Ordered”.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={reorderEnabled} onChange={(e) => setReorderEnabled(e.target.checked)} />
              <span>
                Reorder suggestions (“What to buy”)
                <span className="block text-xs text-muted">When on, the buy list suggests what to order from recent sales and stock. When off, the list is empty.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={markdownEnabled} onChange={(e) => setMarkdownEnabled(e.target.checked)} />
              <span>
                Automatic near-expiry markdown
                <span className="block text-xs text-muted">When on, batches near expiry are marked down at the counter automatically. When off, only markdowns you set by hand apply. A manual markdown always wins over the rule.</span>
              </span>
            </label>
          </div>
          <div className="grid gap-5 sm:grid-cols-3">
            <Field label="Reorder lead time (days)" hint="How many days of sales the buy list covers — average daily sales × this many days, minus stock on hand.">
              <input inputMode="numeric" value={reorderLeadDays} onChange={(e) => setReorderLeadDays(e.target.value)} className={inputCls} placeholder="7" />
            </Field>
            <Field label="Markdown percent (%)" hint="The discount the automatic rule applies to batches near expiry.">
              <input inputMode="numeric" value={markdownPercent} onChange={(e) => setMarkdownPercent(e.target.value)} className={inputCls} placeholder="20" />
            </Field>
            <Field label="Markdown window (hours)" hint="Batches expiring within this many hours are marked down by the rule.">
              <input inputMode="numeric" value={markdownHours} onChange={(e) => setMarkdownHours(e.target.value)} className={inputCls} placeholder="24" />
            </Field>
            <Field label="Expiry warning (days)" hint="Batches expiring within this many days show an alert that pops up and lands in Notifications.">
              <input inputMode="numeric" value={expiryWarningDays} onChange={(e) => setExpiryWarningDays(e.target.value)} className={inputCls} placeholder="30" />
            </Field>
          </div>
          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          <button type="submit" className={btnCls} disabled={busy}>
            {busy ? "Saving…" : "Save stock settings"}
          </button>
        </form>
      )}
    </SettingsCard>
  );
}

/** Phase 4 master switches (168) — per-branch pricing, department
 *  tills, roles system. Its own card and save path
 *  (GET/PATCH /api/retail/settings/phase4). All three default OFF,
 *  and every one is safe to switch on alone: branch pricing with no
 *  overrides changes no price, department tills with no counter
 *  assigned change no till, and roles with no restrictions change
 *  no one's access. The detail pages (Branch Prices, Roles &
 *  Access, Departments) are linked from the hints. */
function Phase4Card() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [branchPricing, setBranchPricing] = useState(false);
  const [deptTills, setDeptTills] = useState(false);
  const [roles, setRoles] = useState(false);
  // No-bakery sweep (Dec 7 2026): per-branch pricing and department
  // tills are chain / department-store features — a plain retail
  // tenant has no branches and no departments, so the card shows
  // only Roles & access for one. Unresolved → retail (fail closed).
  // The save still sends all three values, so hiding the rows
  // never changes a stored setting.
  const [businessType, setBusinessType] = useState<string | null>(null);
  const showChainRows =
    businessType === "bakery" || businessType === "department_store";

  const apply = useCallback((s: RetailPhase4Settings) => {
    setBranchPricing(s.retail_branch_pricing_enabled);
    setDeptTills(s.retail_department_tills_enabled);
    setRoles(s.retail_roles_enabled);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ settings: RetailPhase4Settings }>("/api/retail/settings/phase4");
        apply(data.settings);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load Phase 4 settings");
      } finally {
        setLoaded(true);
      }
    })();
    apiGet<{ businessType?: string }>("/api/me")
      .then((d) => {
        if (d?.businessType) setBusinessType(d.businessType);
      })
      .catch(() => {});
  }, [apply]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/retail/settings/phase4", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          retailBranchPricingEnabled: branchPricing,
          retailDepartmentTillsEnabled: deptTills,
          retailRolesEnabled: roles,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { settings?: RetailPhase4Settings; error?: string };
      if (!res.ok || !data.settings) throw new Error(data.error ?? "The settings could not be saved.");
      apply(data.settings);
      setNotice(showChainRows ? "Branch, till & roles settings saved." : "Roles settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="phase4" title={showChainRows ? "Branches, Department Tills & Roles" : "Roles & Access"} summary="Branches, tills and access">
      {!loaded ? (
        <p className="text-sm text-muted">{showChainRows ? "Loading branch, till & roles settings…" : "Loading roles settings…"}</p>
      ) : (
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
          <div className="space-y-3">
            {showChainRows && (
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={branchPricing} onChange={(e) => setBranchPricing(e.target.checked)} />
              <span>
                Per-branch pricing
                <span className="block text-xs text-muted">
                  When on, a branch may set its own price for a product in{" "}
                  <Link href="/retail/branch-prices" className="font-semibold underline">
                    Branch Prices
                  </Link>
                  . The central price stays the fallback, and a branch with no overrides sells at the central price. When off, every branch sells at the central price.
                </span>
              </span>
            </label>
            )}
            {showChainRows && (
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={deptTills} onChange={(e) => setDeptTills(e.target.checked)} />
              <span>
                Department tills
                <span className="block text-xs text-muted">
                  When on, a department may own a counter — set its counter number in{" "}
                  <Link href="/retail/departments" className="font-semibold underline">
                    Departments
                  </Link>
                  . That counter then sells only that department&apos;s products. When off, departments are reporting groups only and every counter sells everything.
                </span>
              </span>
            </label>
            )}
            <label className="flex items-start gap-2 text-sm text-ink2">
              <input type="checkbox" className="mt-0.5" checked={roles} onChange={(e) => setRoles(e.target.checked)} />
              <span>
                Roles &amp; access control
                <span className="block text-xs text-muted">
                  When on, the access matrix in{" "}
                  <Link href="/retail/users" className="font-semibold underline">
                    Users
                  </Link>{" "}
                  decides who can open each screen (enforced by the server, not just hidden). When off, everyone keeps the access they have today. The owner always has full access, on or off.
                </span>
              </span>
            </label>
          </div>
          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          <button type="submit" className={btnCls} disabled={busy}>
            {busy ? "Saving…" : showChainRows ? "Save branch, till & roles settings" : "Save roles settings"}
          </button>
        </form>
      )}
    </SettingsCard>
  );
}


/** Bakery / department-store settings (151, Phase B/D5) — auto-
 *  transfer on completion (a SETTING ONLY in D5: explicit transfer
 *  stays the default, no auto-transfer behaviour is wired), scheme
 *  scope and loyalty scope (chain|branch, default chain). Its own
 *  card and save path (GET/PATCH /api/retail/settings/bakery-dept).
 *  The card hides itself for tenants the API refuses (plain retail
 *  gets a 403 — these settings are bakery / department-store
 *  only). */
function BakeryDeptCard() {
  const [visible, setVisible] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [autoTransfer, setAutoTransfer] = useState(false);
  const [schemeScope, setSchemeScope] = useState("chain");
  const [loyaltyScope, setLoyaltyScope] = useState("chain");

  const apply = useCallback((s: BakeryDeptSettings) => {
    setAutoTransfer(s.bakery_auto_transfer_on_complete);
    setSchemeScope(s.dept_scheme_scope);
    setLoyaltyScope(s.dept_loyalty_scope);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ settings: BakeryDeptSettings }>("/api/retail/settings/bakery-dept");
        apply(data.settings);
        setVisible(true);
      } catch {
        setVisible(false);
      } finally {
        setLoaded(true);
      }
    })();
  }, [apply]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/retail/settings/bakery-dept", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bakeryAutoTransferOnComplete: autoTransfer,
          deptSchemeScope: schemeScope,
          deptLoyaltyScope: loyaltyScope,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { settings?: BakeryDeptSettings; error?: string };
      if (!res.ok || !data.settings) throw new Error(data.error ?? "The settings could not be saved.");
      apply(data.settings);
      setNotice("Bakery / department-store settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  if (!loaded || !visible) return null;
  return (
    <SettingsCard id="bakery-dept" title="Bakery & Department Store — Transfers, Schemes & Loyalty" summary="Transfers, schemes and loyalty">
      <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
        <div className="space-y-3">
          <label className="flex items-start gap-2 text-sm text-ink2">
            <input type="checkbox" className="mt-0.5" checked={autoTransfer} onChange={(e) => setAutoTransfer(e.target.checked)} />
            <span>
              Move finished goods to the shop automatically when production completes
              <span className="block text-xs text-muted">Off by default — finished goods move through an explicit transfer the staff confirm. Turning this on records the preference only; automatic movement is not wired yet.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-ink2">
            <span className="w-40 shrink-0 pt-1">Schemes apply</span>
            <select className={inputCls} value={schemeScope} onChange={(e) => setSchemeScope(e.target.value)}>
              <option value="chain">Chain-wide (all branches)</option>
              <option value="branch">Per branch</option>
            </select>
          </label>
          <label className="flex items-start gap-2 text-sm text-ink2">
            <span className="w-40 shrink-0 pt-1">Loyalty applies</span>
            <select className={inputCls} value={loyaltyScope} onChange={(e) => setLoyaltyScope(e.target.value)}>
              <option value="chain">Chain-wide (all branches)</option>
              <option value="branch">Per branch</option>
            </select>
          </label>
          <p className="text-xs text-muted">Department-scoped schemes (e.g. “Garments 10% off”) are not in scope — schemes key off products, as today.</p>
        </div>
        <div className="flex items-center gap-3">
          <button type="submit" className={btnCls} disabled={busy}>
            {busy ? "Saving…" : "Save settings"}
          </button>
          {notice && (
            <span className="inline-flex items-center gap-2 text-sm text-emerald-300">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </span>
          )}
        </div>
        <ErrorBox error={error} onDismiss={() => setError(null)} />
      </form>
    </SettingsCard>
  );
}

/** Store hours (166, Phase 3 People/Shop) — opening and closing
 *  times for this shop. A bakery is a single shop, so this card
 *  edits its Main Branch; a department store edits every branch on
 *  the Branches page and uses this card for the main one. The saved
 *  hours are the same branches.opening_hours the Branches page
 *  shows — one source, two doors. */
function StoreHoursCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [branchId, setBranchId] = useState("");
  const [branchName, setBranchName] = useState("");
  const [hours, setHours] = useState<WeekdayHours>(emptyOpeningHours());

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ branches: { id: string; name: string; opening_hours: WeekdayHours | null }[] }>("/api/branches");
        const branches = data.branches ?? [];
        const main = branches.find((b) => b.name === "Main Branch") ?? branches[0];
        if (!main) {
          setError("No branch found — the shop needs a branch before hours can be set.");
          return;
        }
        setBranchId(main.id);
        setBranchName(main.name);
        const validated = validateOpeningHours(main.opening_hours ?? null);
        setHours(validated.ok ? validated.hours : emptyOpeningHours());
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load store hours");
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const data = await api<{ branch?: { opening_hours: WeekdayHours | null } }>(`/api/branches/${branchId}`, {
        method: "PUT",
        body: JSON.stringify({ openingHours: hours }),
      });
      const validated = validateOpeningHours(data.branch?.opening_hours ?? null);
      if (validated.ok) setHours(validated.hours);
      setNotice(`Opening hours saved for ${branchName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The hours could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return null;
  return (
    <SettingsCard id="store-hours" title="Store Hours" summary="Opening hours">
      <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-5">
        <p className="text-sm text-muted">
          When this shop opens and closes each day — {branchName || "the main branch"}
          {branchId ? ` (${isOpenNow(hours) ? "open now" : "closed now"})` : ""}.{" "}
          {summarizeOpeningHours(hours) === "No hours set"
            ? "No hours are set yet."
            : `Now: ${summarizeOpeningHours(hours)}.`}
        </p>
        <HoursEditor hours={hours} onChange={setHours} />
        <div className="flex items-center gap-3">
          <button type="submit" className={btnCls} disabled={busy || !branchId}>
            {busy ? "Saving…" : "Save hours"}
          </button>
          {notice && (
            <span className="inline-flex items-center gap-2 text-sm text-emerald-300">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </span>
          )}
        </div>
        <ErrorBox error={error} onDismiss={() => setError(null)} />
      </form>
    </SettingsCard>
  );
}

/** Weighing-scale test (166, Phase 3 People/Shop) — the software
 *  side of the scale check. Two checks in one card:
 *  (1) Connect a real scale over Web Serial and watch live weights
 *  arrive; (2) type or scan a 13-digit weight barcode and see what
 *  it decodes to under the shop's own scale settings (prefix from
 *  the Weighing Scales card above). Honest limit, stated on the
 *  card: this proves the software, not a physical scale — no scale
 *  has been plugged into this software and tested yet, so the first
 *  real-scale test is still owed and this card is how it is done. */
function ScaleTestCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scaleEnabled, setScaleEnabled] = useState(false);
  const [scalePrefix, setScalePrefix] = useState("22");
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [lastWeight, setLastWeight] = useState<number | null>(null);
  const [readings, setReadings] = useState<number[]>([]);
  const [barcode, setBarcode] = useState("");
  const [barcodeResult, setBarcodeResult] = useState<string | null>(null);
  const connectionRef = useRef<ScaleConnection | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{ settings: RetailWave3Settings }>("/api/retail/settings/wave3");
        setScaleEnabled(data.settings.retail_scale_barcode_enabled);
        setScalePrefix(data.settings.retail_scale_barcode_prefix);
      } catch {
        // Scale settings stay at their defaults; the barcode check
        // below says so plainly instead of failing the card.
      } finally {
        setLoaded(true);
      }
    })();
    return () => {
      void connectionRef.current?.disconnect().catch(() => undefined);
    };
  }, []);

  async function onConnect() {
    setError(null);
    setConnecting(true);
    try {
      const conn = await connectSerialScale((weightKg) => {
        setLastWeight(weightKg);
        setReadings((r) => [weightKg, ...r].slice(0, 5));
      });
      connectionRef.current = conn;
      setConnected(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The scale could not be connected");
    } finally {
      setConnecting(false);
    }
  }

  async function onDisconnect() {
    await connectionRef.current?.disconnect().catch(() => undefined);
    connectionRef.current = null;
    setConnected(false);
  }

  function onCheckBarcode(e: FormEvent) {
    e.preventDefault();
    const code = barcode.trim();
    if (!/^\d{13}$/.test(code)) {
      setBarcodeResult("That is not a 13-digit weight barcode — a scale barcode is 13 digits.");
      return;
    }
    if (!scaleEnabled) {
      setBarcodeResult(
        `This code starts with the right shape, but weight barcodes are OFF in the Weighing Scales card above — turn them on there first (prefix is currently "${scalePrefix}").`,
      );
      return;
    }
    const parsed = parseScaleBarcode(code, { enabled: scaleEnabled, prefix: scalePrefix });
    if (!parsed) {
      setBarcodeResult(
        `This code does not match the shop's scale layout (prefix "${scalePrefix}"). Check the code or the prefix in the Weighing Scales card.`,
      );
      return;
    }
    setBarcodeResult(
      `Item code ${parsed.itemCode} — ${parsed.weightGrams} g (${parsed.weightKg.toFixed(3)} kg). This is what the counter would weigh.`,
    );
  }

  if (!loaded) return null;
  const serialAvailable = isWebSerialAvailable();
  return (
    <SettingsCard id="scale-test" title="Weighing Scale Test" summary="Test the weighing scale">
      <div className="space-y-5">
        <p className="text-sm text-muted">
          Two checks: connect a real scale and watch live weights, and test a weight barcode against the
          shop&apos;s scale settings (weight barcodes {scaleEnabled ? "ON" : "OFF"}, prefix &ldquo;{scalePrefix}&rdquo;).
          A real scale has not been tested with this software yet — plug one in and press Connect scale to
          do the first real test.
        </p>
        <div>
          <p className="text-sm font-medium text-ink2">Live scale</p>
          {!serialAvailable ? (
            <p className="mt-1 text-sm text-muted">
              This browser cannot talk to a scale directly. Use Chrome or Edge on a computer with the scale
              plugged in by USB — the counter&apos;s scale support needs Web Serial.
            </p>
          ) : connected ? (
            <div className="mt-2 space-y-2">
              <p className="text-sm">
                Connected — last weight:{" "}
                <span className="text-xl font-bold">{lastWeight === null ? "—" : `${lastWeight.toFixed(3)} kg`}</span>
              </p>
              {readings.length > 0 && (
                <p className="text-xs text-muted">Recent readings: {readings.map((r) => `${r.toFixed(3)} kg`).join(" · ")}</p>
              )}
              <button type="button" className={btnGhostCls} onClick={() => void onDisconnect()}>
                Disconnect scale
              </button>
            </div>
          ) : (
            <div className="mt-2">
              <button type="button" className={btnCls} disabled={connecting} onClick={() => void onConnect()}>
                {connecting ? "Connecting…" : "Connect scale"}
              </button>
              <p className="mt-1 text-xs text-muted">
                Your browser will ask which USB port the scale is on. Scales speak at 9600 baud by default.
              </p>
            </div>
          )}
        </div>
        <form onKeyDown={handleEnterToNextField} onSubmit={onCheckBarcode} className="space-y-2 border-t border-line pt-4">
          <p className="text-sm font-medium text-ink2">Weight barcode check</p>
          <div className="flex flex-wrap gap-2">
            <input
              className={inputCls}
              value={barcode}
              onChange={(e) => setBarcode(e.target.value)}
              placeholder="Type or scan a 13-digit weight barcode…"
              inputMode="numeric"
              aria-label="Weight barcode to check"
            />
            <button type="submit" className={btnGhostCls}>
              Check barcode
            </button>
          </div>
          {barcodeResult && <p className="text-sm text-ink2">{barcodeResult}</p>}
        </form>
        <ErrorBox error={error} onDismiss={() => setError(null)} />
      </div>
    </SettingsCard>
  );
}

/** Data Reset (183, owner order Nov 29; tick options Dec 14) —
 *  tick what to reset, unticked data stays (Settings → Data
 *  Reset). Owner only + owner PIN, type-RESET confirmation; the
 *  server snapshots everything first (automatic backup) and the
 *  last reset can be restored from this card. Categories, counts
 *  and dependencies come from lib/retail-data-reset.ts. The card
 *  hides itself when the API refuses the caller (403). */
interface LastResetInfo {
  id: string;
  categories: string[];
  scope: { type: "all" } | { type: "range"; from: string; to: string };
  counts: Record<string, number>;
  created_at: string;
  restored_at: string | null;
  restorable: boolean;
}

function DataResetCard() {
  const [visible, setVisible] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [scopeType, setScopeType] = useState<"all" | "range">("range");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [pin, setPin] = useState("");
  const [restorePin, setRestorePin] = useState("");
  const [lastReset, setLastReset] = useState<LastResetInfo | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [branchId, setBranchId] = useState("");

  const load = useCallback(async () => {
    try {
      // Raw fetch (not apiGet) so a 403 — the API refusing this
      // role — hides the card instead of showing an error in it.
      const preview = new URLSearchParams({
        preview: "1",
        scope: scopeType === "range" && from && to ? "range" : "all",
      });
      if (scopeType === "range" && from && to) {
        preview.set("from", from);
        preview.set("to", to);
      }
      if (branchId) preview.set("branchId", branchId);
      const res = await fetch(`/api/retail/data-reset?${preview.toString()}`);
      if (res.status === 403) {
        setVisible(false);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        lastReset?: LastResetInfo | null;
        counts?: Record<string, number>;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? "Failed to load data reset info");
      setLastReset(data.lastReset ?? null);
      if (data.counts) setCounts(data.counts);
      setVisible(true);
    } catch (e) {
      // A non-403 failure (offline, server error) keeps the card
      // visible with the error shown — only a refusal hides it.
      setVisible(true);
      setError(e instanceof Error ? e.message : "Failed to load data reset info");
    } finally {
      setLoaded(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeType, from, to, branchId]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    apiGet<{ branches: { id: string; name: string }[] }>("/api/branches")
      .then((d) => setBranches(d.branches ?? []))
      .catch(() => setBranches([]));
  }, []);

  // Header refresh button: re-fetch this section in place.
  useRetailRefresh(() => load());

  function toggleCategory(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
        // Unticking a dependency also unticks what needs it.
        for (const [ownerKey, deps] of Object.entries(RESET_DEPENDENCIES)) {
          if ((deps as string[]).includes(key)) next.delete(ownerKey);
        }
      } else {
        next.add(key);
        for (const dep of expandResetCategories([key as never])) next.add(dep);
        // Master ticks are all-time, all-branches only.
        if (RESET_CATEGORIES.find((c) => c.key === key)?.master) {
          setBranchId("");
          setScopeType("all");
        }
      }
      return next;
    });
  }

  const previewTotal = [...selected].reduce(
    (sum, key) => sum + (counts[key] ?? 0),
    0,
  );

  async function onReset(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (selected.size === 0) {
      setError("Select at least one data category to reset.");
      return;
    }
    if (scopeType === "range" && (!from || !to)) {
      setError("Choose the From and To dates, or switch to All data.");
      return;
    }
    if (confirmText !== "RESET") {
      setError("Type RESET to confirm the data reset.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<{
        categoryCounts: Record<string, number>;
        stockShortfall: number;
      }>("/api/retail/data-reset", {
        categories: [...selected],
        scope: scopeType === "all" ? { type: "all" } : { type: "range", from, to },
        branchId: branchId || null,
        confirm: confirmText,
        pin,
      });
      const total = Object.values(res.categoryCounts).reduce((a, b) => a + b, 0);
      setNotice(
        `Data reset complete — ${total} record(s) deleted. A backup snapshot was saved; the last reset can be restored below.` +
          (res.stockShortfall > 0
            ? ` Note: ${res.stockShortfall} unit(s) of GRN stock had already been sold and could not be taken back.`
            : ""),
      );
      setConfirmText("");
      setPin("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The data reset could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  async function onRestore(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await apiPost<{ restoredCounts: Record<string, number> }>(
        "/api/retail/data-reset/restore",
        { pin: restorePin },
      );
      const total = Object.values(res.restoredCounts).reduce((a, b) => a + b, 0);
      setNotice(`Restore complete — ${total} record(s) brought back.`);
      setRestorePin("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The restore could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  const scopeLabel = (s: LastResetInfo["scope"]) =>
    s.type === "all" ? "all data" : `${s.from} to ${s.to}`;

  // Hidden until the API accepts this caller (owner only);
  // every other role gets a 403 and never sees the card.
  if (!loaded || !visible) return null;
  return (
    <SettingsCard id="data-reset" title="Data Reset" summary="Owner only — choose what to clear">
        <div className="space-y-6">
          <p className="max-w-2xl text-sm leading-relaxed text-muted">
            Tick what to reset — anything unticked stays, including products
            and stock. Owner only. Before anything is deleted, an automatic
            backup snapshot is saved, and the last reset can be restored from
            this card. Users and settings are never deleted.
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={btnGhostCls}
              onClick={() => setSelected(new Set(["sales"]))}
            >
              Sales only
            </button>
            <button
              type="button"
              className={btnGhostCls}
              onClick={() => {
                setSelected(new Set(RESET_CATEGORIES.map((c) => c.key)));
                setBranchId("");
                setScopeType("all");
              }}
            >
              Fresh start (everything)
            </button>
            <button
              type="button"
              className={btnGhostCls}
              onClick={() => setSelected(new Set())}
            >
              Clear ticks
            </button>
            {selected.size > 0 && (
              <span className="text-sm font-medium text-ink2">
                {previewTotal.toLocaleString()} record(s) will be deleted
              </span>
            )}
          </div>

          <form onKeyDown={handleEnterToNextField} onSubmit={onReset} className="space-y-5">
            <div className="grid gap-2.5 sm:grid-cols-2">
              {RESET_CATEGORIES.map((cat) => (
                <label
                  key={cat.key}
                  className="flex items-start gap-2.5 rounded-xl border border-line bg-inset/40 px-3 py-2.5"
                >
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={selected.has(cat.key)}
                    onChange={() => toggleCategory(cat.key)}
                  />
                  <span>
                    <span className="block text-sm font-medium text-ink2">
                      {cat.label}
                      {counts[cat.key] !== undefined && (
                        <span className="ml-2 rounded-full bg-inset px-2 py-0.5 text-xs text-muted">
                          {counts[cat.key].toLocaleString()}
                        </span>
                      )}
                    </span>
                    <span className="block text-xs leading-relaxed text-muted">{cat.hint}</span>
                  </span>
                </label>
              ))}
            </div>

            <div className="flex flex-wrap items-end gap-4">
              <div className="flex items-center gap-4 pb-1">
                <label className="flex items-center gap-2 text-sm text-ink2">
                  <input
                    type="radio"
                    name="reset-scope"
                    checked={scopeType === "range"}
                    onChange={() => setScopeType("range")}
                  />
                  Date range
                </label>
                <label className="flex items-center gap-2 text-sm text-ink2">
                  <input
                    type="radio"
                    name="reset-scope"
                    checked={scopeType === "all"}
                    onChange={() => setScopeType("all")}
                  />
                  All data
                </label>
              </div>
              <Field label="Branch">
                <select
                  value={branchId}
                  onChange={(e) => setBranchId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All branches</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </Field>
              {scopeType === "range" && (
                <>
                  <Field label="From">
                    <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
                  </Field>
                  <Field label="To">
                    <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} />
                  </Field>
                </>
              )}
            </div>

            <div className="grid gap-5 sm:grid-cols-2">
              <Field label='Type RESET to confirm' hint="This cannot be undone except by restoring the snapshot below.">
                <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} className={inputCls} placeholder="RESET" autoComplete="off" />
              </Field>
              <Field label="Your PIN">
                <input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} className={inputCls} placeholder="PIN" autoComplete="off" />
              </Field>
            </div>

            <div className="flex items-center gap-2">
              <button type="submit" className={btnCls} disabled={busy}>
                {busy ? "Resetting…" : "Reset selected data"}
              </button>
            </div>
          </form>

          {lastReset && (
            <div className="border-t border-line pt-5">
              <p className="text-sm font-medium text-ink2">Last reset</p>
              <p className="mt-1 text-sm text-muted">
                {new Date(lastReset.created_at).toLocaleString()} —{" "}
                {lastReset.categories
                  .map((k) => RESET_CATEGORIES.find((c) => c.key === k)?.label ?? k)
                  .join(", ")}{" "}
                ({scopeLabel(lastReset.scope)})
                {lastReset.restored_at
                  ? ` — restored ${new Date(lastReset.restored_at).toLocaleString()}`
                  : ""}
              </p>
              {lastReset.restorable && (
                <form onKeyDown={handleEnterToNextField} onSubmit={onRestore} className="mt-3 flex flex-wrap items-end gap-3">
                  <Field label="Your PIN">
                    <input type="password" inputMode="numeric" value={restorePin} onChange={(e) => setRestorePin(e.target.value)} className={inputCls} placeholder="PIN" autoComplete="off" />
                  </Field>
                  <button type="submit" className={btnGhostCls} disabled={busy}>
                    Restore last reset
                  </button>
                </form>
              )}
            </div>
          )}

          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 shadow-sm flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
        </div>
    </SettingsCard>
  );
}

/** Month Closing (183, owner order Nov 29) — close a month so no
 *  sale, GRN, expense or return can be created inside it. The
 *  close freezes a summary (sales, profit, expenses, cash counts,
 *  receivables, payables); reopening needs the PIN and is
 *  audit-logged. */
interface ClosedMonthRow {
  id: string;
  month: string;
  summary: MonthSummary;
  closed_at: string;
  reopened_at: string | null;
}

function MonthClosingCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [months, setMonths] = useState<ClosedMonthRow[]>([]);
  const [month, setMonth] = useState("");
  const [pin, setPin] = useState("");
  const [reopenPins, setReopenPins] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ months: ClosedMonthRow[] }>("/api/retail/month-close");
      setMonths(data.months ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load closed months");
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch this section in place.
  useRetailRefresh(() => load());

  async function onClose(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!month) {
      setError("Choose the month to close.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<{ closed: ClosedMonthRow }>("/api/retail/month-close", {
        month,
        pin,
      });
      setMonths((prev) => [res.closed, ...prev]);
      setNotice(
        `Month ${res.closed.month} closed — sales ${formatPaisa(res.closed.summary.sales_total_paisa)}, profit ${formatPaisa(res.closed.summary.profit_paisa)}. No new records can be created in this month.`,
      );
      setMonth("");
      setPin("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The month could not be closed.");
    } finally {
      setBusy(false);
    }
  }

  async function onReopen(row: ClosedMonthRow) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await apiPost<{ closed: ClosedMonthRow }>("/api/retail/month-close/reopen", {
        month: row.month,
        pin: reopenPins[row.id] ?? "",
      });
      setMonths((prev) => prev.map((m) => (m.id === row.id ? res.closed : m)));
      setNotice(`Month ${row.month} reopened — records can be created in it again.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The month could not be reopened.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="month-closing" title="Month Closing" summary="Close the month">
      {!loaded ? (
        <p className="text-sm text-muted">Loading month closing…</p>
      ) : (
        <div className="space-y-6">
          <p className="max-w-2xl text-sm leading-relaxed text-muted">
            Close a month to freeze it: no sale, GRN, expense or return dated
            inside a closed month can be created. The close saves a summary of
            the month. A closed month can be reopened with your PIN.
          </p>

          <form onKeyDown={handleEnterToNextField} onSubmit={onClose} className="flex flex-wrap items-end gap-3">
            <Field label="Month to close">
              <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls} />
            </Field>
            <Field label="Your PIN">
              <input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} className={inputCls} placeholder="PIN" autoComplete="off" />
            </Field>
            <button type="submit" className={btnCls} disabled={busy}>
              {busy ? "Closing…" : "Close month"}
            </button>
          </form>

          {months.length === 0 ? (
            <p className="text-sm text-muted">No months closed yet.</p>
          ) : (
            <div className="space-y-3">
              {months.map((row) => (
                <div key={row.id} className="rounded-xl border border-line bg-inset/40 px-3.5 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-ink2">
                      {row.month}{" "}
                      <span className={row.reopened_at ? "text-muted" : "text-emerald-300"}>
                        {row.reopened_at ? "(reopened)" : "(closed)"}
                      </span>
                    </p>
                    {!row.reopened_at && (
                      <span className="flex items-center gap-2">
                        <input
                          type="password"
                          inputMode="numeric"
                          value={reopenPins[row.id] ?? ""}
                          onChange={(e) =>
                            setReopenPins((prev) => ({ ...prev, [row.id]: e.target.value }))
                          }
                          className={inputCls}
                          placeholder="PIN"
                          autoComplete="off"
                        />
                        <button type="button" className={btnGhostCls} disabled={busy} onClick={() => void onReopen(row)}>
                          Reopen
                        </button>
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-muted">
                    Sales {formatPaisa(row.summary.sales_total_paisa)} ({row.summary.sales_count} bills) ·
                    Profit {formatPaisa(row.summary.profit_paisa)} ·
                    Expenses {formatPaisa(row.summary.expenses_paisa)} ·
                    Other income {formatPaisa(row.summary.other_income_paisa ?? 0)} ·
                    Cash counts {row.summary.cash_counts} (variance {formatPaisa(row.summary.cash_variance_paisa)}) ·
                    Receivable {formatPaisa(row.summary.receivables_paisa)} ·
                    Payable {formatPaisa(row.summary.payables_paisa)}
                  </p>
                </div>
              ))}
            </div>
          )}

          {notice && (
            <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 shadow-sm flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
            </p>
          )}
          <ErrorBox error={error} onDismiss={() => setError(null)} />
        </div>
      )}
    </SettingsCard>
  );
}

/** Offline backup folders (owner Dec 15, 2026) — offline app only.
 *  Daily backup per system on the main computer, each system in its
 *  own clear folder: Backup/Main Computer, Backup/Counter 1, ... and
 *  Counters/<system> for status + backup records. Hidden on live. */
interface OfflineBackupStatus {
  enabled: boolean;
  backupFolder?: string | null;
  countersFolder?: string | null;
  retentionDays?: number;
  lastBackupAt?: string | null;
  lastBackupPath?: string | null;
  systems?: Record<string, {
    lastBackupAt?: string; lastBackupPath?: string; ok?: boolean; error?: string;
  }>;
}

function OfflineBackupCard() {
  const [status, setStatus] = useState<OfflineBackupStatus | null>(null);
  const load = useCallback(async () => {
    try {
      setStatus(await apiGet<OfflineBackupStatus>("/api/retail/settings/offline-backup"));
    } catch {
      setStatus({ enabled: false });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useRetailRefresh(() => load());
  if (!status?.enabled) return null;
  const systems = Object.entries(status.systems ?? {}).sort(([a], [b]) =>
    a.localeCompare(b, undefined, { numeric: true }));
  return (
    <SettingsCard id="offline-backup" title="Offline Backup" summary="Daily backup folder and last backup">
      <div className="space-y-3 text-sm">
        <p>
          A daily backup is saved automatically on the main computer.
          Every system has its own folder — Main Computer, Counter 1,
          Counter 2 — so no backup is mixed with another system.
          Daily backups are kept for {status.retentionDays ?? 14} days.
        </p>
        <div>
          <div className="font-semibold">Backup folder</div>
          <div className="break-all opacity-80">{status.backupFolder ?? "—"}</div>
        </div>
        <div>
          <div className="font-semibold">Counters folder</div>
          <div className="break-all opacity-80">{status.countersFolder ?? "—"}</div>
        </div>
        <div>
          <div className="font-semibold">Last backup</div>
          <div className="opacity-80">
            {status.lastBackupAt
              ? new Date(status.lastBackupAt).toLocaleString()
              : "No backup yet — it runs automatically when the POS starts."}
          </div>
          {status.lastBackupPath ? (
            <div className="break-all opacity-60">{status.lastBackupPath}</div>
          ) : null}
        </div>
        {systems.length ? (
          <div className="space-y-1">
            {systems.map(([name, row]) => (
              <div key={name} className="flex flex-wrap gap-x-3">
                <span className="font-semibold">{name}</span>
                <span className={row.ok === false ? "text-red-600" : "text-green-700"}>
                  {row.ok === false
                    ? `Backup failed${row.error ? `: ${row.error}` : ""}`
                    : row.lastBackupAt
                      ? `Last backup ${new Date(row.lastBackupAt).toLocaleString()}`
                      : "Waiting for first backup"}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </SettingsCard>
  );
}

/** Offline Sync connection (owner Dec 16, 2026) — token-free.
 *  The owner signs in once in the offline app's header Sync popup;
 *  this card only shows the connected main computer. */
interface OfflineSyncStatus {
  configured: boolean;
  deviceName?: string | null;
  lastSeenAt?: string | null;
  createdAt?: string | null;
}

function OfflineSyncCard() {
  const [status, setStatus] = useState<OfflineSyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setStatus(await apiGet<OfflineSyncStatus>("/api/retail/settings/offline-sync-token"));
    } catch {
      setStatus(null);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (!status) return null;
  const disconnect = async () => {
    setBusy(true);
    try {
      await apiDelete("/api/retail/settings/offline-sync-token");
      await load();
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsCard id="offline-sync" title="Offline Sync" summary="Main computer connection for live data sync">
      <div className="space-y-3 text-sm">
        <p>
          On the main computer, open the offline app and press{" "}
          <strong>Sync</strong> in the top header. Sign in once with the
          live owner account — live shop data will import automatically.
          No token is needed.
        </p>
        <div>
          <span className="font-semibold">Status: </span>
          {status.configured
            ? status.lastSeenAt
              ? `Connected${status.deviceName ? ` — ${status.deviceName}` : ""}, last sync check ${new Date(status.lastSeenAt).toLocaleString()}`
              : "Connected — waiting for the first sync"
            : "Not connected yet"}
        </div>
        {status.configured ? (
          <button
            type="button"
            disabled={busy}
            className="rounded-md border border-red-300 px-3 py-1.5 font-bold text-red-700 hover:bg-red-50 disabled:opacity-60"
            onClick={() => void disconnect()}
          >{busy ? "Working…" : "Disconnect main computer"}</button>
        ) : null}
      </div>
    </SettingsCard>
  );
}


/** Branch change (owner FINAL Dec 16, 2026): branch change sirf
 *  Settings se, owner by default (Change branch tick grants a
 *  role). Header/till branch is display only, one place. */
function BranchChangeCard() {
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [selection, setSelection] = useState<string | null>(null);
  const [allowed, setAllowed] = useState(false);
  const [loadedCard, setLoadedCard] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [meRes, brRes, permRes] = await Promise.all([
          fetch("/api/me", { credentials: "same-origin" }),
          fetch("/api/branches", { credentials: "same-origin" }),
          fetch("/api/retail/roles/my-permissions", { credentials: "same-origin" }).catch(() => null),
        ]);
        if (!meRes.ok || !brRes.ok || cancelled) return;
        const me = (await meRes.json()) as { role?: string | null; user?: { branch_id?: string | null } | null };
        const br = (await brRes.json()) as { branches?: { id: string; name: string; is_active?: boolean }[] };
        const perm = permRes?.ok ? await permRes.json().catch(() => null) : null;
        const list = (br.branches ?? [])
          .filter((b) => b.is_active !== false)
          .map((b) => ({ id: b.id, name: b.name }));
        if (cancelled) return;
        setBranches(list);
        setAllowed(canChangeBranch(me.role, Array.isArray(perm?.permissions) ? perm.permissions : null));
        setSelection(resolveRetailBranchSelection({
          branches: list,
          userBranchId: me.user?.branch_id ?? null,
          role: me.role ?? null,
          stored: readStoredRetailBranch(),
          permissions: Array.isArray(perm?.permissions) ? perm.permissions : null,
        }));
      } catch { /* card stays quiet */ }
      if (!cancelled) setLoadedCard(true);
    })();
    return () => { cancelled = true; };
  }, []);
  if (!loadedCard || branches.length === 0) return null;
  const pick = (next: string) => {
    setSelection(next);
    writeRetailBranchSelection(next);
  };
  return (
    <SettingsCard id="branch-change" title="Branch" summary="Current branch — change here only">
      <div className="space-y-3">
        <p className="text-sm text-muted">
          Current branch shows in the header. Branch change is here in
          Settings only — owner by default. Counter cannot change branch.
        </p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Change branch">
          {branches.map((b) => (
            <button
              key={b.id}
              type="button"
              disabled={!allowed}
              onClick={() => pick(b.id)}
              aria-pressed={selection === b.id}
              className={selection === b.id
                ? "rounded-full bg-gradient-to-r from-[#641414] via-[#8f1d22] to-[#b42318] px-4 py-2 text-sm font-extrabold text-white shadow ring-1 ring-[#d4a017]/80 disabled:opacity-70"
                : "rounded-full border border-line bg-panel px-4 py-2 text-sm font-bold text-ink transition hover:bg-raised disabled:opacity-50"}
            >
              {b.name}
            </button>
          ))}
          <button
            type="button"
            disabled={!allowed}
            onClick={() => pick("all")}
            aria-pressed={selection === "all"}
            className={selection === "all"
              ? "rounded-full bg-gradient-to-r from-[#641414] via-[#8f1d22] to-[#b42318] px-4 py-2 text-sm font-extrabold text-white shadow ring-1 ring-[#d4a017]/80 disabled:opacity-70"
              : "rounded-full border border-line bg-panel px-4 py-2 text-sm font-bold text-ink transition hover:bg-raised disabled:opacity-50"}
          >
            All branches
          </button>
        </div>
        {!allowed && (
          <p className="text-xs text-muted">Only the owner can change branch. Ask the owner to tick &ldquo;Change branch&rdquo; in Users.</p>
        )}
      </div>
    </SettingsCard>
  );
}

export default function RetailSettingsApp() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const searchParams = useSearchParams();
  // Settings collapse (owner Dec 14, 2026): sections start
  // closed; a ?section= deep link opens that one section.
  const [openSection, setOpenSection] = useState<string | null>(null);
  // Sidebar Find deep link (owner order, 7 Dec 2026: "is m andr
  // wali tabs b ayn search m") — ?section=<id> scrolls that
  // settings section into view. The wrapper divs exist from the
  // first render (each card shows its own loading state inside),
  // so one short-delayed scroll lands even while the settings
  // are still loading; an unknown id scrolls nowhere, and the
  // page is otherwise unchanged.
  useEffect(() => {
    const section = searchParams.get("section");
    if (!section) return;
    setOpenSection(section);
    // Cards grow as their data loads, so a single early scroll
    // gets clamped short of the section (staging drive Dec 9:
    // Banks stayed 2678px down). Retry briefly until the
    // section sits at the top of the scroll region.
    const timers = [150, 600, 1400, 2600].map((ms) =>
      window.setTimeout(() => {
        const el = document.getElementById(`settings-${section}`);
        if (!el) return;
        const top = el.getBoundingClientRect().top;
        if (top < 0 || top > 220) {
          el.scrollIntoView({ block: "start" });
        }
      }, ms),
    );
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [searchParams]);

  // Saved settings (source of the GST-rate origin note) + form state.
  const [saved, setSaved] = useState<RetailTaxSettings | null>(null);
  const [gstRate, setGstRate] = useState("");
  const [taxInclusive, setTaxInclusive] = useState(false);
  const [fbrEnabled, setFbrEnabled] = useState(false);
  const [fbrPosId, setFbrPosId] = useState("");
  const [fbrInvoicePrefix, setFbrInvoicePrefix] = useState("");
  // (217) FBR/PRA registration details — readiness only.
  const [ntn, setNtn] = useState("");
  const [strn, setStrn] = useState("");
  const [taxBusinessName, setTaxBusinessName] = useState("");
  const [taxBusinessAddress, setTaxBusinessAddress] = useState("");
  const [fbrEnvironment, setFbrEnvironment] = useState<"sandbox" | "production">("sandbox");
  const [praEnabled, setPraEnabled] = useState(false);
  const [praRegistrationNo, setPraRegistrationNo] = useState("");

  const applySettings = useCallback((s: RetailTaxSettings) => {
    setSaved(s);
    setGstRate(String(s.retail_gst_rate));
    setTaxInclusive(s.retail_tax_inclusive);
    setFbrEnabled(s.fbr_enabled);
    setFbrPosId(s.fbr_pos_id ?? "");
    setFbrInvoicePrefix(s.fbr_invoice_prefix ?? "");
    setNtn(s.ntn ?? "");
    setStrn(s.strn ?? "");
    setTaxBusinessName(s.tax_business_name ?? "");
    setTaxBusinessAddress(s.tax_business_address ?? "");
    setFbrEnvironment(s.fbr_environment);
    setPraEnabled(s.pra_enabled);
    setPraRegistrationNo(s.pra_registration_no ?? "");
  }, []);

  const load = useCallback(async () => {
    try {
      const data = await apiGet<TaxResponse>("/api/retail/settings/tax");
      applySettings(data.settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load tax settings");
    } finally {
      setLoaded(true);
    }
  }, [applySettings]);
  useEffect(() => { void load(); }, [load]);

  // Header refresh button: re-fetch this section in place.
  useRetailRefresh(() => load());

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const gstTrimmed = gstRate.trim();
    const gstValue = gstTrimmed === "" ? null : Number(gstTrimmed);
    if (
      gstValue !== null &&
      (!Number.isFinite(gstValue) || gstValue < 0 || gstValue > 100)
    ) {
      setError("GST rate must be a number between 0 and 100.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/retail/settings/tax", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          retailTaxInclusive: taxInclusive,
          retailGstRate: gstValue,
          fbrEnabled,
          fbrPosId: fbrPosId.trim(),
          fbrInvoicePrefix: fbrInvoicePrefix.trim(),
          ntn: ntn.trim(),
          strn: strn.trim(),
          taxBusinessName: taxBusinessName.trim(),
          taxBusinessAddress: taxBusinessAddress.trim(),
          fbrEnvironment,
          praEnabled,
          praRegistrationNo: praRegistrationNo.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as TaxResponse & {
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? "The settings could not be saved.");
      applySettings(data.settings);
      setNotice("Tax & FBR settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  const formFbr = {
    fbr_enabled: fbrEnabled,
    fbr_pos_id: fbrPosId.trim() || null,
  };
  const readiness = fbrReadiness(formFbr);
  const statusMessage = fbrStatusMessage(formFbr);
  const statusCls =
    readiness === "inactive"
      ? "border-line bg-inset/50 text-muted"
      : readiness === "missing_pos_id"
        ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
        : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";

  return (
    <SettingsOpenContext.Provider
      value={{ openId: openSection, setOpenId: setOpenSection }}
    >
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="System Configuration"
        subtitle="AsanTech Retail POS — tax treatment and FBR readiness, plus receipt customisation, for this shop."
        back="sidebar"
        tone="light"
      />

      <div className="retail-scroll space-y-4">
      {notice && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 shadow-sm flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      <div id="settings-branch-change" className="scroll-mt-24">
      <BranchChangeCard />
      </div>

      <div id="settings-business-profile" className="scroll-mt-24">
      <BusinessProfileCard />
      </div>

      <div id="settings-tax-fbr" className="scroll-mt-24">
      <SettingsCard id="tax-fbr" title="Tax, FBR & PRA" summary="GST rate and FBR readiness">
        {!loaded ? (
          <p className="text-sm text-muted">Loading tax settings…</p>
        ) : (
          <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="space-y-6">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field
                label="GST rate (%)"
                hint={
                  saved?.retail_gst_rate_source === "tax_profile"
                    ? "Currently taken from your default tax profile. Saving a value here sets a retail-specific rate; clear the field to go back to the tax profile rate."
                    : saved?.retail_gst_rate_source === "none"
                      ? "No default tax profile rate was found, so the rate is 0% until you set one here."
                      : "The GST rate applied to retail sales. Clear the field to fall back to your default tax profile rate."
                }
              >
                <input
                  inputMode="decimal"
                  value={gstRate}
                  onChange={(e) => setGstRate(e.target.value)}
                  className={inputCls}
                  placeholder="18"
                />
              </Field>
              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 text-sm text-ink2">
                  <input
                    type="checkbox"
                    checked={taxInclusive}
                    onChange={(e) => setTaxInclusive(e.target.checked)}
                  />
                  Retail prices include GST (tax-inclusive pricing)
                </label>
              </div>
            </div>

            <div className="border-t border-line pt-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm font-medium text-ink2">FBR &amp; PRA readiness</p>
                <span className="inline-block rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800">
                  {TAX_NOT_CONNECTED_PILL}
                </span>
              </div>
              <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted">
                Record this shop&apos;s tax registration details here so activation can
                be completed later. Saving these settings does not connect this shop
                to FBR or PRA, and does not send any invoice to either authority. No
                FBR invoice number or QR is produced until FBR is connected.
              </p>
              <div className="mt-4 grid gap-5 sm:grid-cols-2">
                <Field label="Business NTN" hint="National Tax Number of the business, exactly as registered.">
                  <input value={ntn} onChange={(e) => setNtn(e.target.value)} className={inputCls} placeholder="e.g. 1234567-8" />
                </Field>
                <Field label="STRN" hint="Sales Tax Registration Number, exactly as registered.">
                  <input value={strn} onChange={(e) => setStrn(e.target.value)} className={inputCls} placeholder="e.g. 12-34-5678-901-23" />
                </Field>
                <Field label="Registered business name" hint="The business name on the tax registration (may differ from the shop name on receipts).">
                  <input value={taxBusinessName} onChange={(e) => setTaxBusinessName(e.target.value)} className={inputCls} placeholder="Registered business name" />
                </Field>
                <Field label="Registered business address" hint="The address on the tax registration.">
                  <input value={taxBusinessAddress} onChange={(e) => setTaxBusinessAddress(e.target.value)} className={inputCls} placeholder="Registered address" />
                </Field>
                <Field label="FBR POS ID" hint="The POS ID issued by FBR for this shop. Leave blank until registration is complete.">
                  <input
                    value={fbrPosId}
                    onChange={(e) => setFbrPosId(e.target.value)}
                    className={inputCls}
                    placeholder="e.g. 123456"
                  />
                </Field>
                <Field label="FBR invoice prefix" hint="Optional prefix for invoice numbers once FBR is active. Nothing is printed from this yet.">
                  <input
                    value={fbrInvoicePrefix}
                    onChange={(e) => setFbrInvoicePrefix(e.target.value)}
                    className={inputCls}
                    placeholder="e.g. RT"
                  />
                </Field>
                <Field label="FBR environment" hint="Sandbox is for testing with FBR; production is live filing. This choice switches nothing until FBR credentials are connected.">
                  <select
                    value={fbrEnvironment}
                    onChange={(e) => setFbrEnvironment(e.target.value === "production" ? "production" : "sandbox")}
                    className={inputCls}
                  >
                    <option value="sandbox">Sandbox (testing)</option>
                    <option value="production">Production (live)</option>
                  </select>
                </Field>
                <Field label="PRA registration number" hint="Only if this shop must file with PRA (Punjab Revenue Authority — sales tax on services). Leave blank if PRA does not apply.">
                  <input value={praRegistrationNo} onChange={(e) => setPraRegistrationNo(e.target.value)} className={inputCls} placeholder="PRA registration number" />
                </Field>
              </div>
              <div className="mt-4 flex flex-wrap gap-x-8 gap-y-2">
                <label className="flex items-center gap-2 text-sm text-ink2">
                  <input
                    type="checkbox"
                    checked={fbrEnabled}
                    onChange={(e) => setFbrEnabled(e.target.checked)}
                  />
                  Enable FBR integration for this shop (takes effect only after credentials are connected)
                </label>
                <label className="flex items-center gap-2 text-sm text-ink2">
                  <input
                    type="checkbox"
                    checked={praEnabled}
                    onChange={(e) => setPraEnabled(e.target.checked)}
                  />
                  This shop files with PRA (takes effect only after credentials are connected)
                </label>
              </div>
              <p
                role="status"
                className={`mt-4 rounded-xl border px-3.5 py-2.5 text-sm shadow-sm ${statusCls}`}
              >
                {statusMessage}
              </p>
              <div className="mt-4 grid gap-5 lg:grid-cols-2">
                <div className="rounded-xl border border-line bg-inset/50 px-4 py-3">
                  <p className="text-sm font-medium text-ink2">Readiness checklist</p>
                  <ul className="mt-2 space-y-1.5 text-sm text-muted">
                    {taxReadinessChecklist({
                      ntn: ntn.trim() || null,
                      strn: strn.trim() || null,
                      tax_business_name: taxBusinessName.trim() || null,
                      tax_business_address: taxBusinessAddress.trim() || null,
                      fbr_pos_id: fbrPosId.trim() || null,
                      pra_registration_no: praRegistrationNo.trim() || null,
                    }).map((item) => (
                      <li key={item.key} className="flex items-start gap-2">
                        <span aria-hidden className={item.done ? "font-bold text-emerald-600" : "font-bold text-amber-600"}>
                          {item.done ? "✓" : "○"}
                        </span>
                        <span>{item.label}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="rounded-xl border border-line bg-inset/50 px-4 py-3">
                  <p className="text-sm font-medium text-ink2">What you need to provide to go live</p>
                  <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm text-muted">
                    {TAX_OWNER_OWED.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ol>
                  <p className="mt-2 text-xs leading-relaxed text-muted">
                    Until these are provided and connected, use the FBR Sales Tax
                    Report and PRA Sales Tax Report in Reports for your own filing.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button type="submit" className={btnCls} disabled={busy}>
                {busy ? "Saving…" : "Save settings"}
              </button>
            </div>
            <ErrorBox error={error} onDismiss={() => setError(null)} />
          </form>
        )}
      </SettingsCard>
      </div>

      <div id="settings-operations" className="scroll-mt-24">
      <OperationsCard />
      </div>

      <div id="settings-stock-truth" className="scroll-mt-24">
      <StockTruthCard />
      </div>

      <div id="settings-phase4" className="scroll-mt-24">
      <Phase4Card />
      </div>

      <div id="settings-receipt" className="scroll-mt-24">
      <ReceiptCard />
      </div>

      <div id="settings-color-scheme" className="scroll-mt-24">
      <ColorSchemeCard />
      </div>

      <div id="settings-wave2" className="scroll-mt-24">
      <Wave2Card />
      </div>
      <div id="settings-counter-behaviour" className="scroll-mt-24">
      <CounterBehaviourCard />
      </div>

      <div id="settings-cash" className="scroll-mt-24">
      <CashCard />
      </div>

      <div id="settings-printers" className="scroll-mt-24">
      <PrintersCard />
      </div>

      <div id="settings-shift-time" className="scroll-mt-24">
      <ShiftTimeCard />
      </div>

      <div id="settings-bakery-dept" className="scroll-mt-24">
      <BakeryDeptCard />
      </div>

      <div id="settings-store-hours" className="scroll-mt-24">
      <StoreHoursCard />
      </div>

      <div id="settings-scale-test" className="scroll-mt-24">
      <ScaleTestCard />
      </div>

      <div id="settings-wave3" className="scroll-mt-24">
      <Wave3Card />
      </div>

      <div id="settings-counter-payments" className="scroll-mt-24">
      <CounterPaymentsCard />
      </div>

      <div id="settings-banks" className="scroll-mt-24">
      <BanksCard />
      </div>

      <div id="settings-offline-backup" className="scroll-mt-24">
      <OfflineBackupCard />
      </div>

      <div id="settings-offline-sync" className="scroll-mt-24">
      <OfflineSyncCard />
      </div>

      <div id="settings-data-reset" className="scroll-mt-24">
      <DataResetCard />
      </div>

      <div id="settings-month-closing" className="scroll-mt-24">
      <MonthClosingCard />
      </div>
      </div>
    </div>
    </SettingsOpenContext.Provider>
  );
}
