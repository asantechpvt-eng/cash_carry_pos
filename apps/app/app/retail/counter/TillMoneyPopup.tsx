"use client";

// Till Expense / Receiving (owner Dec 10, 2026 ~01:22-01:24):
// "Expense m try kia tha add kr k but to effect ni krta" +
// "Counter sy jo mn pasy nikalu ya lu to uska record to hr jga
// hit hona chahye na report b bny my today acc today is trha".
//
// Both entries live ON the counter so the cashier never leaves
// the till:
//   Expense   — the same premium Add Expense popup as the
//               Expenses page (head + Cash/Card/Bank Transfer),
//               branch fixed to this counter's branch. A Cash
//               expense reduces the drawer's expected cash the
//               same day; Card/Bank deducts that bank instead.
//   Receiving — cash in without a bill or khata (owner cash in,
//               misc receiving). Raises expected cash, journals
//               Dr Cash / Cr Other Income, and shows in My
//               Today, Day Close, the A-06 report, Account
//               Transactions and Account Heads — same value.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  DialogCloseButton,
  ErrorBox,
  btnCls,
  btnGhostCls,
  useEscapeClose,
} from "../../components/ui";
import AddExpenseModal, {
  type ExpenseBankOption,
  type ExpenseHeadOption,
} from "../expenses/AddExpenseModal";
import { retailPaymentSlipHtml, type PaymentSlipInput } from "@/lib/retail-payment-slip";
import { sendRetailSlipHtmlDirect } from "@/lib/retail-direct-print";
import { useReceiptDesign } from "../components/ReceiptDesigner";
import { currentShiftDate } from "@/lib/retail-shift-time";
import { tillLabel } from "@/lib/retail-device-counter";
import { demoShopName } from "@/lib/demo-mode";


export type TillMoneyMode = "expense" | "receiving" | "owner_out" | "supplier_payment";

export default function TillMoneyPopup({
  mode,
  branchId,
  branchName,
  counterNo,
  canCustomerReceipt = true,
  canGeneralReceiving = true,
  onClose,
  onSaved,
}: {
  mode: TillMoneyMode;
  branchId: string;
  branchName: string;
  counterNo: number;
  canCustomerReceipt?: boolean;
  canGeneralReceiving?: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  if (mode === "supplier_payment") {
    return (
      <TillSupplierPaymentPopup
        branchId={branchId}
        branchName={branchName}
        counterNo={counterNo}
        onClose={onClose}
        onSaved={onSaved}
      />
    );
  }
  if (mode === "expense") {
    return (
      <TillExpensePopup
        branchId={branchId}
        branchName={branchName}
        onClose={onClose}
        onSaved={onSaved}
      />
    );
  }
  return (
    <ReceivingPopup
      canCustomerReceipt={canCustomerReceipt}
      canGeneralReceiving={canGeneralReceiving}
      direction={mode}
      branchId={branchId}
      branchName={branchName}
      counterNo={counterNo}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

function TillExpensePopup({
  branchId,
  branchName,
  onClose,
  onSaved,
}: {
  branchId: string;
  branchName: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [options, setOptions] = useState<{
    expense_heads: ExpenseHeadOption[];
    banks: ExpenseBankOption[];
    can_create_head?: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEscapeClose(true, onClose);

  useEffect(() => {
    let live = true;
    apiGet<{
      expense_heads: ExpenseHeadOption[];
      banks: ExpenseBankOption[];
      can_create_head?: boolean;
    }>("/api/retail/expenses?options=1")
      .then((d) => {
        if (live) setOptions(d);
      })
      .catch((e) => {
        if (live) setError((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, []);

  if (!options) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Add Expense"
        onClick={onClose}
      >
        <div
          className="w-full max-w-[540px] rounded-2xl border border-line bg-panel p-5 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mb-1 flex items-center justify-between">
            <h2 className="text-lg font-bold text-ink">Add Expense</h2>
            <DialogCloseButton onClose={onClose} />
          </div>
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          {!error && <p className="text-sm text-muted">Loading expense heads…</p>}
        </div>
      </div>
    );
  }

  return (
    <AddExpenseModal
      // Owner Dec 16: till popup mein Add Expense Category nahi —
      // cashier/counter select-only; category add sirf Expense
      // tab par owner/supervisor/admin (server 403 counter).
      canCreateCategory={false}
      heads={options.expense_heads ?? []}
      banks={options.banks ?? []}
      branches={[{ id: branchId, name: branchName }]}
      onClose={onClose}
      onSaved={() =>
        onSaved(
          "Expense saved — a Cash expense reduces today's expected cash in My Today and Shift Close.",
        )
      }
    />
  );
}

type ReceivingMethod = "cash" | "bank_transfer" | "card";

const METHOD_LABELS: Record<ReceivingMethod, string> = {
  cash: "Cash",
  bank_transfer: "Bank Transfer",
  card: "Card",
};

// Owner Dec 10 ~13:56: "general or customer wala button chota kro
// professional bnao … popup is trha adjust kro k ak e screen m ay
// scroll na krna pry" — compact premium fields so the whole
// popup fits one 1366×768 screen with no scroll.
const compactInputCls =
  "mt-1 w-full rounded-lg border border-line bg-inset px-3 py-2 text-sm text-ink field-inset placeholder:text-faint outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2";

function CompactField({
  label,
  children,
  className = "",
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={`block text-[13px] font-medium text-ink2 ${className}`}>
      {label}
      {children}
    </label>
  );
}

interface PopupCustomer {
  id: string;
  name: string;
  phone: string;
  address?: string;
  outstanding_paisa: number;
}

function ReceivingPopup({
  canCustomerReceipt = true,
  canGeneralReceiving = true,
  direction,
  branchId,
  branchName,
  counterNo,
  onClose,
  onSaved,
}: {
  canCustomerReceipt?: boolean;
  canGeneralReceiving?: boolean;
  direction: "receiving" | "owner_out";
  branchId: string;
  branchName: string;
  counterNo: number;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const isOut = direction === "owner_out";
  // (Owner Dec 23, 2026) The header's "all" (All branches) view
  // selection can reach this popup as branchId — it is not a
  // branch, and the movements parser refused it ("branchId must
  // be a valid id", Receive Cash Rs 50,000 failed). Only a real
  // branch id is ever posted; anything else posts no branch and
  // the server resolves this session's own branch.
  const safeBranchId =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(branchId)
      ? branchId
      : undefined;
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [party, setParty] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // (225, owner Dec 10 ~03:45) Receiving type — kis cheez ki
  // receiving hai, select karna lazmi hai (Expense head jaisi
  // sense). (Dec 11, owner) ACC Account type is gone — owner
  // cash-in goes through a named Head Office account in this list;
  // naya type yahin se banta hai aur agli dafa dropdown mein khud
  // aata hai.
  const [heads, setHeads] = useState<
    { id: string; code: string; name: string; label: string }[]
  >([]);
  const [headId, setHeadId] = useState("");
  const [newHead, setNewHead] = useState("");
  // (227, owner Dec 10 ~04:54) Payment method — paisa kahan gaya:
  // Cash drawer, Bank Transfer bank, Card Card Bank. (Dec 11)
  // ACC Account method is gone — owner money goes through a
  // named Head Office account instead.
  const [method, setMethod] = useState<ReceivingMethod>("cash");
  const [banks, setBanks] = useState<
    { id: string; name: string; is_card_bank: boolean }[]
  >([]);
  const [bankId, setBankId] = useState("");
  // (227, owner Dec 10 ~04:55) Customer ki receiving yahin se:
  // customer select karo, khata kam hoga, paisa method mein
  // jayega, slip bhi yahin se print hogi.
  const [source, setSource] = useState<"general" | "customer">(canGeneralReceiving ? "general" : "customer");
  const [customers, setCustomers] = useState<PopupCustomer[] | null>(null);
  const [custQuery, setCustQuery] = useState("");
  const [customer, setCustomer] = useState<PopupCustomer | null>(null);
  // Customer select flow (owner Dec 23: receiving mein customer
  // select nahi ho raha tha, duplicate naam) — supplier picker
  // jaisa: click, Enter, arrows teeno se select, phir Amount.
  const [custHighlight, setCustHighlight] = useState(0);
  const custSearchRef = useRef<HTMLInputElement>(null);
  const custListRef = useRef<HTMLDivElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  // (229, owner Dec 10) Head Office accounts — till Head Office paid
  // out selects one; Receiving type list carries them too.
  const [hAccounts, setHAccounts] = useState<{ id: string; name: string }[]>([]);
  const [hAccountId, setHAccountId] = useState("");
  // (Owner Dec 15, 2026) Head Office account till se create nahi
  // hoga — yahan sirf existing account select + pay. Create sirf
  // Head Office ledger page par, owner.
  const [slip, setSlip] = useState<PaymentSlipInput | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [receiptDesign] = useReceiptDesign("customer_receipt");
  useEscapeClose(true, onClose);

  useEffect(() => {
    let live = true;
    apiGet<{
      receiving_heads: { id: string; code: string; name: string; label: string }[];
      banks: { id: string; name: string; is_card_bank: boolean }[];
      h_office_accounts: { id: string; name: string }[];
    }>("/api/retail/cash/movements?options=receiving")
      .then((d) => {
        if (!live) return;
        const hList = d.h_office_accounts ?? [];
        setHAccounts(hList);
        if (isOut && hList.length === 1) setHAccountId(hList[0].id);
        const list = d.receiving_heads ?? [];
        setHeads(list);
        const other = list.find((h) => h.code === "4040");
        setHeadId((prev) => prev || other?.id || list[0]?.id || "");
        const bankList = d.banks ?? [];
        setBanks(bankList);
        const transfer = bankList.filter((b) => !b.is_card_bank);
        if (transfer.length === 1) setBankId(transfer[0].id);
      })
      .catch((e) => {
        if (live) setError((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, [isOut]);

  useEffect(() => {
    if (isOut || source !== "customer" || customers !== null) return;
    let live = true;
    apiGet<{ customers: PopupCustomer[] }>("/api/retail/credit")
      .then((d) => {
        if (live) setCustomers(d.customers ?? []);
      })
      .catch((e) => {
        if (live) setError((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, [isOut, source, customers]);

  const amountPaisa = rupeesToPaisa(amount);
  const hOfficeSelected = hAccountId !== "";
  const hOfficeName =
    hAccounts.find((a) => a.id === hAccountId)?.name || "";
  const typeName = hOfficeSelected
    ? `Head Office — ${hOfficeName}`
    : newHead.trim() ||
      heads.find((h) => h.id === headId)?.label ||
      "Other Income";
  const transferBanks = banks.filter((b) => !b.is_card_bank);
  const bankName = banks.find((b) => b.id === bankId)?.name ?? null;
  const complete =
    amountPaisa !== null &&
    amountPaisa > 0 &&
    (isOut
      ? hOfficeSelected
      : source === "customer"
        ? customer !== null &&
          (method !== "bank_transfer" || bankId !== "")
        : (hOfficeSelected || headId !== "" || newHead.trim() !== "") &&
          (method !== "bank_transfer" || bankId !== ""));

  const pickMethod = (m: ReceivingMethod) => {
    setMethod(m);
  };

  const saveCustomer = async () => {
    if (!customer || amountPaisa === null) return;
    const result = await apiPost<{
      tx_id?: string;
      allocations?: PaymentSlipInput["allocations"];
      bank_name?: string | null;
    }>(`/api/retail/credit/${customer.id}/payments`, {
      amountPaisa,
      method: METHOD_LABELS[method],
      bankId: method === "bank_transfer" ? bankId : undefined,
      branchId: safeBranchId,
      note: note.trim() || undefined,
      date: currentShiftDate(),
    });
    let shopName = demoShopName("AsanTech Retail POS");
    try {
      // (speed Dec 18) limit=1: only receipt.shopName is read;
      // without it this downloaded the whole catalog per slip.
      const d = await apiGet<{ receipt?: { shopName?: string } }>(
        "/api/retail/counter?limit=1",
      );
      if (d.receipt?.shopName) shopName = d.receipt.shopName;
    } catch {
      // Slip still prints with the default shop name.
    }
    const balanceAfter = Math.max(customer.outstanding_paisa - amountPaisa, 0);
    setSlip({
      kind: "customer_receipt",
      slipNo: result.tx_id ? `CR-${result.tx_id.slice(0, 8).toUpperCase()}` : null,
      shopName,
      partyName: customer.name,
      partyPhone: customer.phone || null,
      date: new Date().toISOString(),
      amountPaisa,
      methodLabel: METHOD_LABELS[method],
      bankName: result.bank_name ?? (method === "bank_transfer" ? bankName : null),
      balanceAfterPaisa: balanceAfter,
      note: note.trim() || null,
      allocations: result.allocations,
    });
    setSavedMsg(
      `Receiving saved — ${customer.name}'s credit balance was ${formatPaisa(customer.outstanding_paisa)}, now ${formatPaisa(balanceAfter)} remains (${METHOD_LABELS[method]}${method === "cash" ? " · Cash+" : ""}). Press Print Receipt for the slip.`,
    );
  };

  const save = async () => {
    if (!complete || busy || amountPaisa === null) return;
    setBusy(true);
    setError(null);
    try {
      if (!isOut && source === "customer") {
        await saveCustomer();
        setBusy(false);
        return;
      }
      const res = await apiPost<{ expectedDrawerPaisa: number }>(
        "/api/retail/cash/movements",
        {
          kind: isOut ? "owner_cash_out" : "receiving",
          businessDate: currentShiftDate(),
          counterNo,
          branchId: safeBranchId,
          amountPaisa,
          note: note.trim() || undefined,
          partyName: hOfficeSelected ? undefined : party.trim() || undefined,
          ...(hOfficeSelected ? { hOfficeAccountId: hAccountId } : {}),
          ...(isOut
            ? {}
            : {
                paymentMethod: method,
                bankId: method === "bank_transfer" ? bankId : undefined,
                ...(hOfficeSelected
                  ? {}
                  : newHead.trim()
                    ? { newHeadName: newHead.trim() }
                    : { accountHeadId: headId }),
              }),
        },
      );
      const landing = isOut
        ? ""
        : method === "cash"
          ? `added to the drawer. Expected cash is now ${formatPaisa(res.expectedDrawerPaisa)}`
          : method === "bank_transfer"
            ? `added to ${bankName ?? "the bank"}, drawer unchanged`
            : `added to the Card Bank, drawer unchanged`;
      onSaved(
        isOut
          ? `Head Office saved — ${formatPaisa(amountPaisa)} (Cash-) paid to ${hOfficeName} from the drawer. Expected cash is now ${formatPaisa(res.expectedDrawerPaisa)} (see My Today).`
          : `Receiving saved — ${typeName}${party.trim() ? ` from ${party.trim()}` : ""} ${formatPaisa(amountPaisa)} (${METHOD_LABELS[method]}${method === "cash" ? " · Cash+" : ""}) ${landing} (see My Today).`,
      );
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      // Loading state hamesha reset (owner Dec 23 mouse icon).
      setBusy(false);
    }
  };

  const visibleCustomers = (customers ?? []).filter((c) => {
    const q = custQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      (c.address ?? "").toLowerCase().includes(q) ||
      (q.replace(/\D/g, "") !== "" && c.phone.replace(/\D/g, "").includes(q.replace(/\D/g, "")))
    );
  });
  const shownCustomers = visibleCustomers.slice(0, 50);
  const selectCustomer = (c: PopupCustomer) => {
    setCustomer(c);
    setCustQuery("");
    setCustHighlight(0);
    // Select ke baad cursor seedha Amount par.
    requestAnimationFrame(() => amountRef.current?.focus());
  };

  const methodBtn = (value: ReceivingMethod, label: string) => (
    <button
      key={value}
      type="button"
      onClick={() => pickMethod(value)}
      aria-pressed={method === value}
      className={`h-9 flex-1 rounded-lg border px-2 text-[13px] font-semibold transition active:scale-[0.98] ${
        method === value
          ? "border-emerald-600 bg-emerald-600 text-white shadow-sm"
          : "border-line bg-inset text-muted hover:border-emerald-500 hover:text-ink"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={isOut ? "Head Office" : "Add Receiving"}
      onClick={onClose}
    >
      <div
        className="max-h-[94vh] w-full max-w-[540px] overflow-y-auto rounded-2xl border border-line bg-panel p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-0.5 flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink">{isOut ? "Head Office" : "Add Receiving"}</h2>
          <DialogCloseButton onClose={onClose} />
        </div>
        {/* Owner Dec 10 ~11:54: paragraph under the heading removed — popup saaf. */}
        <p className="mb-3 text-xs text-muted">
          Branch: {branchName} · {tillLabel(counterNo)}
        </p>
        <ErrorBox error={error} onDismiss={() => setError(null)} />
        {savedMsg ? (
          <div className="space-y-3">
            <p className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-sm font-medium text-emerald-900">
              {savedMsg}
            </p>
            <div className="flex gap-2">
              {slip && (
                <button
                  type="button"
                  className={`${btnCls} h-10 flex-1`}
                  onClick={() =>
                    void sendRetailSlipHtmlDirect({
                      printer: null,
                      html: retailPaymentSlipHtml({
                        ...slip,
                        design: receiptDesign,
                      }),
                    })
                  }
                >
                  Print Receipt
                </button>
              )}
              <button
                type="button"
                className={`${btnGhostCls} h-10 flex-1`}
                onClick={() => {
                  onSaved(savedMsg);
                  onClose();
                }}
              >
                Done
              </button>
            </div>
          </div>
        ) : (
        <form
          onKeyDown={handleEnterToNextField}
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {!isOut && (
            <>
              <CompactField label="Receiving from">
                <div className="mt-1 flex rounded-lg border border-line bg-inset p-1">
                  {canGeneralReceiving && (
                  <button
                    type="button"
                    onClick={() => setSource("general")}
                    aria-pressed={source === "general"}
                    className={`h-8 flex-1 rounded-md px-2 text-[13px] font-semibold transition active:scale-[0.98] ${
                      source === "general"
                        ? "bg-emerald-600 text-white shadow-sm"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    General
                  </button>
                  )}
                  {canCustomerReceipt && (
                  <button
                    type="button"
                    onClick={() => setSource("customer")}
                    aria-pressed={source === "customer"}
                    className={`h-8 flex-1 rounded-md px-2 text-[13px] font-semibold transition active:scale-[0.98] ${
                      source === "customer"
                        ? "bg-emerald-600 text-white shadow-sm"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    Customer
                  </button>
                  )}
                </div>
              </CompactField>
              {source === "customer" ? (
                <div className="block text-[13px] font-medium text-ink2">
                  Customer *
                  {customer ? (
                    <div className="mt-1 flex items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2">
                      <span className="text-sm font-semibold text-emerald-900">
                        {customer.name}
                        {customer.phone ? ` · ${customer.phone}` : " · No phone"}
                        {customer.address ? ` · ${customer.address}` : ""} · Credit{" "}
                        {formatPaisa(customer.outstanding_paisa)}
                      </span>
                      <button
                        type="button"
                        className="text-sm font-semibold text-emerald-800 underline"
                        onClick={() => {
                          setCustomer(null);
                          requestAnimationFrame(() => custSearchRef.current?.focus());
                        }}
                      >
                        Change
                      </button>
                    </div>
                  ) : (
                    <>
                      <input
                        ref={custSearchRef}
                        className={compactInputCls}
                        value={custQuery}
                        onChange={(e) => {
                          setCustQuery(e.target.value);
                          setCustHighlight(0);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                            e.preventDefault();
                            e.stopPropagation();
                            if (shownCustomers.length === 0) return;
                            setCustHighlight((h) => {
                              const next =
                                e.key === "ArrowDown"
                                  ? Math.min(h + 1, shownCustomers.length - 1)
                                  : Math.max(h - 1, 0);
                              custListRef.current
                                ?.querySelector(`[data-customer-idx="${next}"]`)
                                ?.scrollIntoView({ block: "nearest" });
                              return next;
                            });
                          } else if (e.key === "Enter") {
                            e.preventDefault();
                            e.stopPropagation();
                            const pick = shownCustomers[custHighlight] ?? shownCustomers[0];
                            if (pick) selectCustomer(pick);
                          }
                        }}
                        placeholder="Search customer name or phone"
                        aria-label="Search customer"
                        autoFocus
                      />
                      <div ref={custListRef} className="mt-2 max-h-36 overflow-y-auto rounded-xl border border-line">
                        {customers === null ? (
                          <p className="p-3 text-sm text-muted">Loading customers…</p>
                        ) : visibleCustomers.length === 0 ? (
                          <p className="p-3 text-sm text-muted">No customer found.</p>
                        ) : (
                          shownCustomers.map((c, idx) => (
                            <button
                              key={c.id}
                              type="button"
                              data-customer-idx={idx}
                              aria-selected={idx === custHighlight}
                              onMouseEnter={() => setCustHighlight(idx)}
                              onClick={() => selectCustomer(c)}
                              className={`flex w-full items-center justify-between gap-2 border-b border-line px-3 py-2 text-left text-sm last:border-b-0 ${
                                idx === custHighlight ? "bg-emerald-100" : "hover:bg-emerald-50"
                              }`}
                            >
                              <span className="min-w-0">
                                <span className="block truncate font-semibold text-ink">{c.name}</span>
                                <span className="block truncate text-xs text-muted">
                                  {c.phone ? c.phone : "No phone"}
                                  {c.address ? ` · ${c.address}` : ""}
                                </span>
                              </span>
                              <span className="shrink-0 text-right">
                                <span className="block text-[11px] font-medium text-muted">Credit</span>
                                <span className={`font-semibold ${c.outstanding_paisa > 0 ? "text-red-600" : "text-muted"}`}>
                                  {formatPaisa(c.outstanding_paisa)}
                                </span>
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div>
                  <CompactField label="Receiving type *">
                    <select
                      className={compactInputCls}
                      value={newHead.trim() ? "" : hAccountId ? `h:${hAccountId}` : headId}
                      onChange={(e) => {
                        const v = e.target.value;
                        setNewHead("");
                        if (v.startsWith("h:")) {
                          setHAccountId(v.slice(2));
                        } else {
                          setHAccountId("");
                          setHeadId(v);
                        }
                      }}
                      aria-label="Receiving type"
                      autoFocus
                    >
                      {heads.length === 0 && <option value="">Loading types…</option>}
                      <optgroup label="Head Office">
                        {hAccounts.map((a) => (
                          <option key={a.id} value={`h:${a.id}`}>
                            Head Office — {a.name}
                          </option>
                        ))}
                      </optgroup>
                      {heads.map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.label}
                        </option>
                      ))}
                    </select>
                  </CompactField>
                </div>
              )}
              {hOfficeSelected && (
                <p className="text-xs text-muted">
                  Cash received from the Head Office account {hOfficeName} — it leaves the Head Office ledger (Paid Out) and comes into the drawer. It does not change profit.
                </p>
              )}
              <CompactField label="Payment method *">
                <div className="mt-1 flex gap-1.5">
                  {methodBtn("cash", "Cash")}
                  {methodBtn("bank_transfer", "Bank Transfer")}
                  {methodBtn("card", "Card")}
                </div>
              </CompactField>
              {method === "bank_transfer" && (
                <CompactField label="Bank *">
                  <select
                    className={compactInputCls}
                    value={bankId}
                    onChange={(e) => setBankId(e.target.value)}
                    aria-label="Bank"
                  >
                    <option value="">Select bank</option>
                    {transferBanks.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </CompactField>
              )}
            </>
          )}
          {isOut && (
            <>
              <CompactField label="Head Office account *">
                <select
                  className={compactInputCls}
                  value={hAccountId}
                  onChange={(e) => setHAccountId(e.target.value)}
                  aria-label="Head Office account"
                  autoFocus
                >
                  <option value="">
                    {hAccounts.length === 0 ? "No Head Office account yet" : "Select account"}
                  </option>
                  {hAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </CompactField>
              {hAccounts.length === 0 && (
                <p className="text-xs font-medium text-amber-700">
                  No Head Office account yet. The owner can create one on the Head Office page.
                </p>
              )}
              <p className="text-xs text-muted">
                Cash paid out from the drawer to this Head Office account. Head Office shows it as Received and the balance goes up. It does not change profit.
              </p>
            </>
          )}
          {isOut || source === "general" ? (
            <>
              <div className="flex gap-3">
                {!isOut && !hOfficeSelected && (
                <CompactField
                  className="min-w-0 flex-1"
                  label="Received from"
                >
                  <input
                    className={compactInputCls}
                    value={party}
                    onChange={(e) => setParty(e.target.value)}
                    placeholder="Who gave the cash (optional)"
                    maxLength={120}
                    aria-label="Received from"
                  />
                </CompactField>
                )}
                <CompactField label="Amount (Rs) *" className="w-[170px] shrink-0">
                  <input
                    className={`${compactInputCls} text-base font-semibold`}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    ref={amountRef}
                    placeholder="0"
                    inputMode="decimal"
                    aria-label="Receiving amount in rupees"
                  />
                </CompactField>
              </div>
              <CompactField label="Note (optional)">
                <input
                  className={compactInputCls}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Any detail (optional)"
                  maxLength={300}
                  aria-label="Note"
                />
              </CompactField>
            </>
          ) : (
            <div className="flex gap-3">
              <CompactField label="Amount (Rs) *" className="w-[170px] shrink-0">
                <input
                  className={`${compactInputCls} text-base font-semibold`}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  ref={amountRef}
                  placeholder="0"
                  inputMode="decimal"
                  aria-label="Receiving amount in rupees"
                />
              </CompactField>
              <CompactField label="Note (optional)" className="min-w-0 flex-1">
                <input
                  className={compactInputCls}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Any detail (optional)"
                  maxLength={300}
                  aria-label="Note"
                />
              </CompactField>
            </div>
          )}
          <div className="flex gap-2 pt-0.5">
            <button
              type="submit"
              className={`${btnCls} h-10 flex-1`}
              disabled={!complete || busy}
            >
              {busy ? "Saving…" : isOut ? "Save Head Office" : "Save Receiving"}
            </button>
            <button
              type="button"
              className={`${btnGhostCls} h-10`}
              onClick={onClose}
            >
              Cancel
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
}


// Payment button (owner Dec 16: "Search button jagah Payment
// button, supplier payment cashier kisi supplier pay") — till se
// supplier payment, wahi server flow jo Supplier Ledger ka hai:
// ledger Payment column, journal, Cash drawer minus (Cash- red),
// Bank Transfer bank minus, My Today / Day Close exact. Slip
// yahin se print. Permission: supplier_payment (server bhi gate).
interface PopupSupplier {
  id: string;
  name: string;
  phone: string | null;
  remaining_balance_paisa: number;
}

function TillSupplierPaymentPopup({
  branchId,
  branchName,
  counterNo,
  onClose,
  onSaved,
}: {
  branchId: string;
  branchName: string;
  counterNo: number;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [suppliers, setSuppliers] = useState<PopupSupplier[] | null>(null);
  const [query, setQuery] = useState("");
  const [supplier, setSupplier] = useState<PopupSupplier | null>(null);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("Cash");
  const [banks, setBanks] = useState<{ id: string; name: string; is_card_bank: boolean }[]>([]);
  const [bankId, setBankId] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slip, setSlip] = useState<PaymentSlipInput | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [receiptDesign] = useReceiptDesign("customer_receipt");
  // Supplier select flow (owner Dec 17): click, Enter, arrows —
  // teeno se select ho, phir cursor Amount par.
  const [highlight, setHighlight] = useState(0);
  const amountRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEscapeClose(true, onClose);

  useEffect(() => {
    let live = true;
    // Balance all-time payable hai (server payment bhi isi par
    // gate karta hai) — branch filter opening ko chhupa deta tha.
    apiGet<{ rows: PopupSupplier[] }>("/api/retail/ledgers/suppliers")
      .then((d) => { if (live) setSuppliers(d.rows ?? []); })
      .catch((e) => { if (live) setError((e as Error).message); });
    apiGet<{ banks: { id: string; name: string; is_card_bank: boolean }[] }>(
      "/api/retail/cash/movements?options=receiving",
    )
      .then((d) => {
        if (!live) return;
        const list = (d.banks ?? []).filter((b) => !b.is_card_bank);
        setBanks(list);
        if (list.length === 1) setBankId(list[0].id);
      })
      .catch(() => {});
    return () => { live = false; };
  }, [branchId]);

  const amountPaisa = rupeesToPaisa(amount);
  const needsBank = method === "Bank Transfer" || method === "Cheque";
  const complete =
    supplier !== null &&
    amountPaisa !== null &&
    amountPaisa > 0 &&
    amountPaisa <= supplier.remaining_balance_paisa &&
    (!needsBank || bankId !== "");

  const visible = (suppliers ?? []).filter((x) => {
    const q = query.trim().toLowerCase();
    return !q || x.name.toLowerCase().includes(q) ||
      (q.replace(/\D/g, "") !== "" && (x.phone ?? "").replace(/\D/g, "").includes(q.replace(/\D/g, "")));
  });

  const shown = visible.slice(0, 200);
  const selectSupplier = (x: PopupSupplier) => {
    setSupplier(x);
    setQuery("");
    setHighlight(0);
    // Select ke baad cursor seedha Amount par — payment flow.
    requestAnimationFrame(() => amountRef.current?.focus());
  };

  const save = async () => {
    if (!complete || busy || !supplier || amountPaisa === null) return;
    setBusy(true);
    setError(null);
    try {
      const result = await apiPost<{
        tx_id?: string;
        payable_paisa?: number;
        allocations?: PaymentSlipInput["allocations"];
        bank_name?: string | null;
      }>(`/api/retail/ledgers/suppliers/${supplier.id}/payments`, {
        amountPaisa,
        method,
        bankId: needsBank ? bankId : undefined,
        branchId,
        note: note.trim() || undefined,
        date: currentShiftDate(),
      });
      let shopName = demoShopName("Alkareem Cash and Carry");
      try {
        // (speed Dec 18) limit=1: only receipt.shopName is read.
        const d = await Promise.race([
          apiGet<{ receipt?: { shopName?: string } }>("/api/retail/counter?limit=1"),
          new Promise<null>((r) => setTimeout(() => r(null), 2000)),
        ]);
        if (d?.receipt?.shopName) shopName = d.receipt.shopName;
      } catch { /* default shop name */ }
      const balanceAfter = result.payable_paisa ??
        Math.max(supplier.remaining_balance_paisa - amountPaisa, 0);
      setSlip({
        kind: "supplier_payment",
        slipNo: result.tx_id ? `SPR-${result.tx_id.slice(0, 8).toUpperCase()}` : null,
        shopName,
        partyName: supplier.name,
        partyPhone: supplier.phone,
        date: new Date().toISOString(),
        amountPaisa,
        methodLabel: method,
        bankName: result.bank_name ?? null,
        balanceAfterPaisa: balanceAfter,
        note: note.trim() || null,
        allocations: result.allocations,
      });
      setSavedMsg(
        `Supplier paid — ${supplier.name} ${formatPaisa(amountPaisa)} (${method}${method === "Cash" ? " · Cash-" : ""}). Balance was ${formatPaisa(supplier.remaining_balance_paisa)}, now ${formatPaisa(balanceAfter)} remains. Ledger, drawer, My Today and Day Close updated. Press Print Receipt for the slip.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const methodBtn = (value: string) => (
    <button
      key={value}
      type="button"
      onClick={() => setMethod(value)}
      aria-pressed={method === value}
      className={`h-9 flex-1 rounded-lg border px-2 text-[13px] font-semibold transition active:scale-[0.98] ${
        method === value
          ? "border-red-600 bg-red-600 text-white shadow-sm"
          : "border-line bg-inset text-muted hover:border-red-500 hover:text-ink"
      }`}
    >
      {value}
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Pay Supplier"
      onClick={onClose}
    >
      <div
        className="max-h-[94vh] w-full max-w-[540px] overflow-y-auto rounded-2xl border border-line bg-panel p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-0.5 flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink">Pay Supplier</h2>
          <DialogCloseButton onClose={onClose} />
        </div>
        <p className="mb-3 text-xs text-muted">
          Branch: {branchName} · {tillLabel(counterNo)}
        </p>
        <ErrorBox error={error} onDismiss={() => setError(null)} />
        {savedMsg ? (
          <div className="space-y-3">
            <p className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-sm font-medium text-emerald-900">
              {savedMsg}
            </p>
            <div className="flex gap-2">
              {slip && (
                <button
                  type="button"
                  className={`${btnCls} h-10 flex-1`}
                  onClick={() =>
                    void sendRetailSlipHtmlDirect({
                      printer: null,
                      html: retailPaymentSlipHtml({ ...slip, design: receiptDesign }),
                    })
                  }
                >
                  Print Receipt
                </button>
              )}
              <button
                type="button"
                className={`${btnGhostCls} h-10 flex-1`}
                onClick={() => { onSaved(savedMsg); onClose(); }}
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form
            onKeyDown={handleEnterToNextField}
            className="space-y-3"
            onSubmit={(e) => { e.preventDefault(); void save(); }}
          >
            <div className="block text-[13px] font-medium text-ink2">
              Supplier *
              {supplier ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50 px-3 py-2">
                  <span className="text-sm font-semibold text-red-900">
                    {supplier.name}
                    {supplier.phone ? ` · ${supplier.phone}` : ""} · Balance{" "}
                    <span className="text-red-700">-{formatPaisa(supplier.remaining_balance_paisa)}</span>
                  </span>
                  <button
                    type="button"
                    className="text-sm font-semibold text-red-800 underline"
                    onClick={() => {
                      setSupplier(null);
                      requestAnimationFrame(() => searchRef.current?.focus());
                    }}
                  >
                    Change
                  </button>
                </div>
              ) : (
                <>
                  <input
                    ref={searchRef}
                    className={compactInputCls}
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setHighlight(0);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                        e.preventDefault();
                        e.stopPropagation();
                        if (shown.length === 0) return;
                        setHighlight((h) => {
                          const next =
                            e.key === "ArrowDown"
                              ? Math.min(h + 1, shown.length - 1)
                              : Math.max(h - 1, 0);
                          listRef.current
                            ?.querySelector(`[data-supplier-idx="${next}"]`)
                            ?.scrollIntoView({ block: "nearest" });
                          return next;
                        });
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        const pick = shown[highlight] ?? shown[0];
                        if (pick) selectSupplier(pick);
                      }
                    }}
                    placeholder="Search supplier name or phone"
                    aria-label="Search supplier"
                    autoFocus
                  />
                  <div ref={listRef} className="mt-2 max-h-36 overflow-y-auto rounded-xl border border-line">
                    {suppliers === null ? (
                      <p className="p-3 text-sm text-muted">Loading suppliers…</p>
                    ) : visible.length === 0 ? (
                      <p className="p-3 text-sm text-muted">No supplier found.</p>
                    ) : (
                      shown.map((x, idx) => (
                        <button
                          key={x.id}
                          type="button"
                          data-supplier-idx={idx}
                          aria-selected={idx === highlight}
                          onMouseEnter={() => setHighlight(idx)}
                          onClick={() => selectSupplier(x)}
                          className={`flex w-full items-center justify-between gap-2 border-b border-line px-3 py-2 text-left text-sm last:border-b-0 ${
                            idx === highlight ? "bg-red-100" : "hover:bg-red-50"
                          }`}
                        >
                          <span className="font-medium text-ink">
                            {x.name}
                            {x.phone ? <span className="text-muted"> · {x.phone}</span> : null}
                          </span>
                          <span className={`font-semibold ${x.remaining_balance_paisa > 0 ? "text-red-600" : "text-muted"}`}>
                            {x.remaining_balance_paisa > 0 ? `-${formatPaisa(x.remaining_balance_paisa)}` : formatPaisa(0)}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
            <CompactField label="Payment method *">
              <div className="mt-1 flex gap-1.5">
                {methodBtn("Cash")}
                {methodBtn("Bank Transfer")}
                {methodBtn("Card")}
                {methodBtn("Cheque")}
              </div>
            </CompactField>
            {needsBank && (
              <CompactField label="Bank *">
                <select
                  className={compactInputCls}
                  value={bankId}
                  onChange={(e) => setBankId(e.target.value)}
                  aria-label="Bank"
                >
                  <option value="">Select bank</option>
                  {banks.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </CompactField>
            )}
            <div className="flex gap-3">
              <CompactField label="Amount (Rs) *" className="w-[170px] shrink-0">
                <input
                  className={`${compactInputCls} text-base font-semibold`}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0"
                  inputMode="decimal"
                  ref={amountRef}
                  aria-label="Payment amount in rupees"
                />
              </CompactField>
              <CompactField label="Note (optional)" className="min-w-0 flex-1">
                <input
                  className={compactInputCls}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Any detail (optional)"
                  maxLength={300}
                  aria-label="Note"
                />
              </CompactField>
            </div>
            {supplier && amountPaisa !== null && amountPaisa > supplier.remaining_balance_paisa && (
              <p className="text-xs font-medium text-red-600">
                Payment is more than the balance {formatPaisa(supplier.remaining_balance_paisa)}.
              </p>
            )}
            <div className="flex gap-2 pt-0.5">
              <button type="submit" className={`${btnCls} h-10 flex-1`} disabled={!complete || busy}>
                {busy ? "Saving…" : "Pay Supplier"}
              </button>
              <button type="button" className={`${btnGhostCls} h-10`} onClick={onClose}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
