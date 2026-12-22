"use client";

// Credit Ledger (039, Retail POS C2) — the udhaar khata screen.
// Left: every customer with a credit position (outstanding, limit,
// Over Limit badge). Right: the selected customer's ledger card —
// the outstanding figure, the limit progress bar, last purchase /
// payment, the FIFO aging band, the full transaction table, and the
// actions: Receive Payment, opening balance, credit settings, a
// printable statement and a WhatsApp share link (wa.me only — no API).
//
// All figures come from the server (lib/retail-credit.ts rules:
// outstanding = signed SUM of the ledger; aging is FIFO). Money is
// integer paisa end to end; forms speak rupees via lib/money.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePagedRows } from "../components/PagedList";
import { SafeDownloadButton } from "../components/SafeDownload";
import { apiGet, apiPatch, apiPost } from "@/lib/client";
import {
  customerCreatePayload,
  planCustomerCreditSteps,
  type CustomerCreateForm,
} from "@/lib/retail-customer-create";
import { readStoredRetailBranch } from "@/lib/retail-branch-selection";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { CashFlowBadge } from "@/lib/CashFlowBadge";
import { isCashMethod } from "@/lib/cash-flow-label";
import { splitBreakdownText } from "@/lib/retail-split";
import { PaymentMethodBadge, paymentMethodWord } from "../components/PaymentMethodBadge";
import { retailPaymentSlipHtml, type PaymentSlipInput } from "@/lib/retail-payment-slip";
import { ReceiptDesignerModal, useReceiptDesign } from "../components/ReceiptDesigner";
import {
  buildKhataReminderMessage,
  khataAgePhrase,
  waLink,
  waNumber,
} from "@/lib/retail-whatsapp";
// (Dec 3, owner order) Ledger bill prints — per-bill reprint,
// all bills on one slip, one-click Print All Slips. The same
// slip builder + silent-first print path as the counter.
import {
  shapeRetailReceipt,
  type RawRetailSale,
} from "@/lib/retail-receipt";
import type { RetailReceiptSettings } from "@/lib/retail-receipt-settings";
import {
  retailReceiptToReceiptData,
} from "@/lib/retail-classic-print";
import { retailReceiptHtml } from "@/lib/retail-slip-html";
import { sendRetailBillDirect, sendRetailSlipHtmlDirect } from "@/lib/retail-direct-print";
import {
  ledgerBills,
  retailLedgerSlipHtml,
  retailLedgerSlipsBatchHtml,
} from "@/lib/retail-ledger-slip";
import type { ReceiptData } from "@/lib/client";
import Modal from "../../components/Modal";
import {
  LedgerBalanceAmount,
  LedgerBalancePlain,
  LedgerReadingKey,
  ReportFormatMenu,
  LedgerEntryAmount,
  downloadExportFile,
} from "../ledgers/shared";
import {
  customerLedgerColumns,
  ledgerBalanceSummary,
  ledgerColumnTotals,
  plainLedgerEntryDescription,
  plainLedgerEntryLabel,
  type LedgerReportFormat,
} from "@/lib/retail-ledgers";
import { billRefForSale } from "@/lib/retail-receipt";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  Pill,
  btnCls,
  btnGhostCls,
  DialogCloseButton,
  inputCls,
  reportThCls,
  reportThNumCls,
  reportTheadCls,
  reportTotalsRowCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
  useEscapeClose,
} from "../../components/ui";

interface Aging {
  days0to30: number;
  days31to60: number;
  over60: number;
}
interface CreditCustomer {
  id: string;
  name: string;
  phone: string;
  customer_type: string;
  retail_salesman_id: string | null;
  salesman_name: string | null;
  credit_limit_paisa: number;
  outstanding_paisa: number;
  usage_percent: number;
  over_limit: boolean;
  aging: Aging;
  last_purchase_at: string | null;
  last_payment_at: string | null;
}
interface RecoveryData {
  enabled: boolean;
  groups: {
    salesman_id: string | null;
    salesman_name: string;
    total_outstanding_paisa: number;
    customers: {
      id: string;
      name: string;
      outstanding_paisa: number;
      oldest_bucket: string | null;
      last_payment_at: string | null;
    }[];
  }[];
}
interface LedgerEntry {
  id: string;
  kind: string;
  amount_paisa: number;
  sale_id: string | null;
  note: string | null;
  approved_by: string | null;
  created_at: string;
  balance_after_paisa: number;
  /** (Dec 3, split clarity) The sale's split legs when this
   *  entry came from a split bill — shown as a sub-line under
   *  the row ("Split: Cash Rs X · Card Rs Y · Credit Rs Z"). */
  payment_method?: string | null;
  bank_name?: string | null;
  split_legs?: { method: string; amountPaisa: number }[] | null;
  sale_total_paisa?: number | null;
}

const KIND_LABELS: Record<string, string> = {
  credit_sale: "Credit Sale",
  payment: "Payment",
  opening: "Opening Balance",
  adjustment: "Adjustment",
};
const TYPE_LABELS: Record<string, string> = {
  retail: "Retail",
  wholesale: "Wholesale",
  distributor: "Distributor",
  none: "None",
};

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-PK", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-PK", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** (Dec 7, Receive Payment date) Today's Asia/Karachi date as
 *  YYYY-MM-DD — the payment form's default date. */
function todayPkt(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function barTone(usage: number, over: boolean): string {
  if (over || usage > 100) return "bg-red-500";
  if (usage >= 70) return "bg-amber-500";
  return "bg-emerald-500";
}

export default function CreditApp({
  initialCustomerId,
}: {
  /** Deep link (?customer=<id>) — opens that customer's own report. */
  initialCustomerId?: string | null;
}) {
  const [customers, setCustomers] = useState<CreditCustomer[]>([]);
  const [tenantName, setTenantName] = useState("AsanTech Retail POS");
  const [receivedByName, setReceivedByName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastReceiptSlip, setLastReceiptSlip] = useState<PaymentSlipInput | null>(null);
  const [receiptDesign, setReceiptDesign] = useReceiptDesign("customer_receipt");
  const [designerOpen, setDesignerOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [outstandingBills, setOutstandingBills] = useState<
    { ref: string; date: string; total_paisa: number; paid_paisa: number; remaining_paisa: number }[]
  >([]);
  const [detailLoading, setDetailLoading] = useState(false);

  const [payOpen, setPayOpen] = useState(false);
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState("Cash");
  // (213) Bank picker for Bank Transfer / Cheque receipts.
  const [banks, setBanks] = useState<
    { id: string; name: string; balance_paisa?: number; is_card_bank?: boolean }[]
  >([]);
  const [payBankId, setPayBankId] = useState("");
  useEffect(() => {
    if (!payOpen) return;
    let live = true;
    apiGet<{ banks: { id: string; name: string; balance_paisa?: number; is_active?: boolean; is_card_bank?: boolean }[] }>(
      "/api/retail/banks",
    )
      .then((d) => {
        if (!live) return;
        const active = (d.banks ?? []).filter((b) => b.is_active !== false);
        setBanks(active);
        const transferBanks = active.filter((b) => !b.is_card_bank);
        if (transferBanks.length === 1) setPayBankId(transferBanks[0].id);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [payOpen]);
  const [payNote, setPayNote] = useState("");
  const [payDate, setPayDate] = useState(todayPkt);
  const [openingOpen, setOpeningOpen] = useState(false);
  const [openingAmount, setOpeningAmount] = useState("");
  // (Dec 9, owner: "new customer kaha sy add hona, option ni hai")
  // Add Customer popup right on the ledger — same POST /api/customers
  // + credit steps as the Customers screen, no duplicate feature.
  const [addOpen, setAddOpen] = useState(false);
  const [addName, setAddName] = useState("");
  const [addPhone, setAddPhone] = useState("");
  const [addWhatsapp, setAddWhatsapp] = useState("");
  const [addEmail, setAddEmail] = useState("");
  const [addAddress, setAddAddress] = useState("");
  const [addCity, setAddCity] = useState("");
  const [addNotes, setAddNotes] = useState("");
  const [addType, setAddType] = useState("retail");
  const [addLimit, setAddLimit] = useState("");
  const [addOpening, setAddOpening] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [limitInput, setLimitInput] = useState("");
  const [typeInput, setTypeInput] = useState("retail");
  const [busy, setBusy] = useState(false);
  const [statementOpen, setStatementOpen] = useState(false);
  // Popups (owner Dec 6): Esc closes the topmost one — never
  // mid-save (busy guards the two money forms).
  useEscapeClose(payOpen, () => {
    if (!busy) setPayOpen(false);
  });
  useEscapeClose(openingOpen, () => {
    if (!busy) setOpeningOpen(false);
  });
  useEscapeClose(statementOpen, () => setStatementOpen(false));
  useEscapeClose(addOpen, () => {
    if (!busy) setAddOpen(false);
  });
  // (Dec 3, owner order) Ledger prints: the invoice printer +
  // receipt settings ride the counter bootstrap (best-effort —
  // without them the browser print dialog is the fallback, so
  // printing still works). printingSaleId = the row printing now.
  const [invoicePrinter, setInvoicePrinter] = useState<string | null>(null);
  const [receiptSettings, setReceiptSettings] =
    useState<RetailReceiptSettings | null>(null);
  const [printingSaleId, setPrintingSaleId] = useState<string | null>(null);
  const [printingBatch, setPrintingBatch] = useState(false);

  // Wave 2 (e5/b6): salesman assignment + recovery view + loyalty.
  const [staff, setStaff] = useState<{ id: string; full_name: string; role: string }[]>([]);
  const [salesmanInput, setSalesmanInput] = useState("");
  const [recovery, setRecovery] = useState<RecoveryData | null>(null);
  const [recoveryFilter, setRecoveryFilter] = useState("");
  const [loyalty, setLoyalty] = useState<{
    balance_points: number;
    loyalty_enabled: boolean;
    history: { id: string; type: string; points: number; paisa_value: number; created_at: string }[];
  } | null>(null);
  const [adjustPoints, setAdjustPoints] = useState("");

  const loadList = useCallback(async () => {
    try {
      const data = await apiGet<{ customers: CreditCustomer[] }>(`/api/retail/credit${readStoredRetailBranch() ? `?branch=${readStoredRetailBranch()}` : ""}`);
      setCustomers(data.customers ?? []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Customer could not be loaded.");
    }
  }, []);

  const loadRecovery = useCallback(async (filter: string) => {
    try {
      const data = await apiGet<RecoveryData>(
        `/api/retail/credit/recovery${filter ? `?salesmanId=${encodeURIComponent(filter)}` : ""}`,
      );
      setRecovery(data);
    } catch {
      setRecovery(null);
    }
  }, []);

  // Header refresh button: re-fetch the credit list + recovery in place.
  useRetailRefresh(() => {
    void loadList();
    void loadRecovery(recoveryFilter);
  });

  useEffect(() => {
    void loadList();
    void loadRecovery(recoveryFilter);
    fetch("/api/users/staff")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.staff) setStaff(d.staff);
      })
      .catch(() => {});
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.tenant?.name) setTenantName(d.tenant.name);
        if (d?.user?.full_name) setReceivedByName(d.user.full_name);
      })
      .catch(() => {});
    // (Dec 3, owner order) Printer + receipt settings for the
    // ledger prints — the counter bootstrap carries both.
    // (speed Dec 18) limit=1: only receipt/printer are read here;
    // without it this downloaded the whole catalog. The limit
    // slice still carries receipt + printer (verified in the
    // counter route: only q/barcode slices return lean).
    fetch("/api/retail/counter?limit=1")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.receipt) setReceiptSettings(d.receipt);
        if (d?.printer) setInvoicePrinter(d.printer.invoice ?? null);
      })
      .catch(() => {});
  }, [loadList, loadRecovery, recoveryFilter]);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      const data = await apiGet<{
        customer: CreditCustomer;
        entries: LedgerEntry[];
        outstanding_bills?: { ref: string; date: string; total_paisa: number; paid_paisa: number; remaining_paisa: number }[];
      }>(`/api/retail/credit/${id}${readStoredRetailBranch() ? `?branch=${readStoredRetailBranch()}` : ""}`);
      setEntries(data.entries ?? []);
      setOutstandingBills(data.outstanding_bills ?? []);
      setCustomers((prev) =>
        prev.map((c) => (c.id === id ? { ...c, ...data.customer } : c)),
      );
      setLimitInput(
        data.customer.credit_limit_paisa
          ? String(data.customer.credit_limit_paisa / 100)
          : "",
      );
      setTypeInput(data.customer.customer_type);
      setSalesmanInput(data.customer.retail_salesman_id ?? "");
      fetch(`/api/retail/loyalty/${id}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => setLoyalty(d))
        .catch(() => setLoyalty(null));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Customer could not be loaded.");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  // Deep link (?customer=<id>) from the Customer Ledger's per-row
  // Report shortcut: select that customer once the list has loaded
  // and the id exists.
  const deepLinkApplied = useRef(false);
  useEffect(() => {
    if (deepLinkApplied.current || !initialCustomerId || customers.length === 0) return;
    if (customers.some((c) => c.id === initialCustomerId)) {
      deepLinkApplied.current = true;
      setSelectedId(initialCustomerId);
    }
  }, [initialCustomerId, customers]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) => c.name.toLowerCase().includes(q) || (q.replace(/\D/g, "") !== "" && c.phone.replace(/\D/g, "").includes(q.replace(/\D/g, ""))),
    );
  }, [customers, query]);

  const selected = customers.find((c) => c.id === selectedId) ?? null;
  const totalOutstanding = customers.reduce((a, c) => a + Math.max(c.outstanding_paisa, 0), 0);
  const overLimitCount = customers.filter((c) => c.over_limit).length;

  const refresh = async () => {
    await loadList();
    if (selectedId) await loadDetail(selectedId);
  };

  const addCustomer = async () => {
    setAddError(null);
    if (addName.trim() === "") {
      setAddError("Enter the customer name.");
      return;
    }
    const form: CustomerCreateForm = {
      name: addName,
      phone: addPhone,
      phone2: "",
      whatsapp: addWhatsapp,
      email: addEmail,
      address: addAddress,
      city: addCity,
      dateOfBirth: "",
      notes: addNotes,
      customerTypeId: "",
      groupName: "",
      cardNo: "",
      allowCredit: addLimit.trim() !== "" || addOpening.trim() !== "",
      creditLimitRupees: addLimit,
      openingBalanceRupees: addOpening,
    };
    const steps = planCustomerCreditSteps(form, true, rupeesToPaisa);
    if (steps.error) {
      setAddError(steps.error);
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<{ customer: { id: string; name: string } }>(
        "/api/customers",
        customerCreatePayload(form),
      );
      const created = res.customer;
      const failed: string[] = [];
      await apiPatch(`/api/retail/credit/${created.id}`, {
        customerType: addType,
        ...(steps.creditLimitPaisa !== null
          ? { creditLimitPaisa: steps.creditLimitPaisa }
          : {}),
      }).catch(() => failed.push("credit settings"));
      if (steps.openingPaisa !== null) {
        await apiPost(`/api/retail/credit/${created.id}/opening`, {
          amountPaisa: steps.openingPaisa,
          note: "Opening balance",
        }).catch(() => failed.push("opening balance"));
      }
      setAddOpen(false);
      setAddName("");
      setAddPhone("");
      setAddWhatsapp("");
      setAddEmail("");
      setAddAddress("");
      setAddCity("");
      setAddNotes("");
      setAddType("retail");
      setAddLimit("");
      setAddOpening("");
      setQuery("");
      setNotice(
        failed.length > 0
          ? `“${created.name}” added. The ${failed.join(" and ")} could not be saved — set it below in Credit Settings.`
          : `“${created.name}” added as a customer.`,
      );
      await loadList();
      setSelectedId(created.id);
    } catch (e) {
      setAddError(e instanceof Error ? e.message : "The customer could not be added.");
    } finally {
      setBusy(false);
    }
  };

  const printReceiptSlip = async (slip: PaymentSlipInput) => {
    const html = retailPaymentSlipHtml({ ...slip, design: receiptDesign });
    const sentTo = await sendRetailSlipHtmlDirect({ printer: invoicePrinter, html });
      if (sentTo) {
        setNotice(`Receipt slip sent to ${sentTo}.`);
      return;
    }
    setNotice("Printer not connected — slip not printed. Connect the printer and try again.");
  };

  const recordPayment = async () => {
    if (!selected) return;
    const paisa = rupeesToPaisa(payAmount);
    if (paisa === null || paisa <= 0) {
      setError("Enter a valid payment amount.");
      return;
    }
    if (!payDate) {
      setError("Select a payment date.");
      return;
    }
    if (payDate > todayPkt()) {
      setError("Payment date cannot be in the future.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const needsBank = payMethod === "Bank Transfer" || payMethod === "Cheque";
      const result = await apiPost<{
        tx_id?: string;
        allocations?: PaymentSlipInput["allocations"];
        bank_name?: string | null;
        bank_balances?: { bank_name: string; channel?: string; balance_paisa: number }[];
      }>(`/api/retail/credit/${selected.id}/payments`, {
        amountPaisa: paisa,
        method: payMethod,
        bankId: needsBank && payBankId ? payBankId : undefined,
        branchId: readStoredRetailBranch() ?? undefined,
        note: payNote.trim() || undefined,
        date: payDate,
      });
      const bankLine = result.bank_balances
        ? result.bank_balances.find(
            (b) =>
              b.bank_name === result.bank_name &&
              b.channel === (payMethod === "Card" ? "card" : "bank"),
          )
        : undefined;
      setPayOpen(false);
      setPayAmount("");
      setPayNote("");
      setPayDate(todayPkt());
      setLastReceiptSlip({
        kind: "customer_receipt",
        slipNo: result.tx_id ? `CR-${result.tx_id.slice(0, 8).toUpperCase()}` : null,
        shopName: receiptSettings?.shopName ?? tenantName,
        partyName: selected.name,
        date: new Date().toISOString(),
        amountPaisa: paisa,
        methodLabel: payMethod,
        paidByName: receivedByName,
        bankName: result.bank_name ?? null,
        balanceAfterPaisa: Math.max(
          (selected.outstanding_paisa ?? paisa) - paisa,
          0,
        ),
        note: payNote.trim() || null,
        allocations: result.allocations,
      });
      setNotice(
        bankLine
          ? `Payment received from ${selected.name}. ${bankLine.bank_name} (${payMethod === "Card" ? "Card" : "Bank"}) balance is now ${formatPaisa(bankLine.balance_paisa)}. Press Print Receipt for the customer receipt.`
          : `Payment received from ${selected.name}. Press Print Receipt for the customer receipt.`,
      );
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The payment could not be recorded.");
    } finally {
      setBusy(false);
    }
  };

  const recordOpening = async () => {
    if (!selected) return;
    const paisa = rupeesToPaisa(openingAmount);
    if (paisa === null || paisa <= 0) {
      setError("Enter a valid opening balance amount.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiPost(`/api/retail/credit/${selected.id}/opening`, {
        amountPaisa: paisa,
        note: "Opening balance",
      });
      setOpeningOpen(false);
      setOpeningAmount("");
      setNotice(`Opening balance recorded for ${selected.name}.`);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The opening balance could not be recorded.");
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = async () => {
    if (!selected) return;
    const limitPaisa = limitInput.trim() === "" ? 0 : rupeesToPaisa(limitInput);
    if (limitPaisa === null) {
      setError("Enter a valid credit limit (in rupees), or leave it empty for no credit line.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/retail/credit/${selected.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          creditLimitPaisa: limitPaisa,
          customerType: typeInput,
          salesmanId: salesmanInput || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "The settings could not be saved.");
      setNotice(`Credit settings saved for ${selected.name}.`);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The settings could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  const adjustLoyalty = async () => {
    if (!selected) return;
    const points = Number(adjustPoints);
    if (!Number.isInteger(points) || points === 0) {
      setError("Enter a whole number of points to adjust (positive adds, negative removes).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiPost(`/api/retail/loyalty/${selected.id}`, { points });
      setAdjustPoints("");
      setNotice(`Loyalty points adjusted for ${selected.name}.`);
      await loadDetail(selected.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The points adjustment could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  // (Dec 3, owner order) --- Ledger bill prints -------------------
  // One sale's slip, shaped exactly like the counter's Recent
  // Bills reprint: detail GET → DUPLICATE slip → silent QZ send,
  // browser dialog only when the silent send is unavailable.
  const loadSaleReceipt = async (
    saleId: string,
  ): Promise<ReceiptData | null> => {
    const res = await fetch(`/api/retail/sales/${saleId}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.sale) return null;
    const receipt = shapeRetailReceipt(data.sale as RawRetailSale, {
      receiptSettings,
      forceDuplicate: true,
    });
    return retailReceiptToReceiptData(receipt);
  };

  const sendSlip = async (receipt: ReceiptData): Promise<boolean> => {
    // (237, owner Dec 14) Direct chain: AsanPrint text first,
    // then QZ HTML, then the caller's browser dialog.
    const sentTo = await sendRetailBillDirect({
      receipt,
      bill: false,
      printer: invoicePrinter,
      // Ledger prints always carry the balance lines — the
      // khata standing is the point of these slips.
      printBalance: true,
    });
    return sentTo !== null;
  };

  /** Print ONE bill's slip (the row's Print button). */
  const printBill = async (saleId: string) => {
    setError(null);
    setPrintingSaleId(saleId);
    try {
      const receipt = await loadSaleReceipt(saleId);
      if (!receipt) {
        setError("That bill could not be loaded for printing.");
        return;
      }
      if (await sendSlip(receipt)) {
        setNotice(`Bill slip sent to the printer.`);
        return;
      }
      setNotice("Printer not connected — slip not printed. Connect the printer and try again.");
    } catch {
      setError("That bill could not be loaded for printing. Please check the connection and try again.");
    } finally {
      setPrintingSaleId(null);
    }
  };

  /** All of the customer's bills on ONE slip (statement slip). */
  const printAllBillsOneSlip = async () => {
    if (!selected) return;
    setError(null);
    const html = retailLedgerSlipHtml({
      // (193) The slip's own shop-name setting, small at the top;
      // unset = the Business Name at the large size.
      shopName: receiptSettings?.shopName ?? tenantName,
      shopNameSmall: receiptSettings?.shopName != null,
      customerName: selected.name,
      customerPhone: selected.phone,
      entries,
      outstandingPaisa: selected.outstanding_paisa,
      printedAtIso: new Date().toISOString(),
    });
    const sentTo = await sendRetailSlipHtmlDirect({ printer: invoicePrinter, html });
      if (sentTo) {
        setNotice(`Ledger slip sent to ${sentTo}.`);
      return;
    }
    setNotice("Printer not connected — slip not printed. Connect the printer and try again.");
  };

  /** One click: EVERY bill's individual slip. QZ sends them one
   *  by one (each slip cuts separately); the browser fallback
   *  prints one combined document with a page break per slip. */
  const printAllSlips = async () => {
    if (!selected) return;
    const bills = ledgerBills(entries);
    if (bills.length === 0) return;
    setError(null);
    setPrintingBatch(true);
    try {
      const receipts: ReceiptData[] = [];
      for (const b of bills) {
        const receipt = await loadSaleReceipt(b.saleId);
        if (receipt) receipts.push(receipt);
      }
      if (receipts.length === 0) {
        setError("The bills could not be loaded for printing.");
        return;
      }
      {
        let sent = 0;
        for (const receipt of receipts) {
          if (await sendSlip(receipt)) sent += 1;
          else break;
        }
        if (sent === receipts.length) {
          setNotice(`${sent} bill slips sent to the printer.`);
          return;
        }
        if (sent > 0) {
          setNotice(
            `${sent} of ${receipts.length} slips sent — the printer stopped responding.`,
          );
          return;
        }
      }
      setNotice("Printer not connected — slip not printed. Connect the printer and try again.");
    } catch {
      setError("The bills could not be loaded for printing. Please check the connection and try again.");
    } finally {
      setPrintingBatch(false);
    }
  };

  const waText = selected
    ? encodeURIComponent(
        [
          `${tenantName} — Credit Statement`,
          `Customer: ${selected.name}`,
          `${ledgerBalanceSummary("customer", selected.outstanding_paisa).label}: ${formatPaisa(Math.abs(selected.outstanding_paisa))}`,
          `Credit limit: ${formatPaisa(selected.credit_limit_paisa)}`,
          `Aging: 0–30 days ${formatPaisa(selected.aging.days0to30)} · 31–60 days ${formatPaisa(selected.aging.days31to60)} · Over 60 days ${formatPaisa(selected.aging.over60)}`,
          "Please arrange payment at your convenience. Thank you.",
        ].join("\n"),
      )
    : "";

  // (T9 3.2) One-click khata reminder: WhatsApp opens with the
  // reminder ready, the cashier sends it himself (owner decision
  // Nov 30 — no API, no automatic sending). Shown only when the
  // customer actually owes and has a usable number.
  const reminderLink =
    selected && selected.outstanding_paisa > 0
      ? waLink(
          selected.phone,
          buildKhataReminderMessage({
            shopName: tenantName,
            customerName: selected.name,
            outstandingPaisa: selected.outstanding_paisa,
            agePhrase: khataAgePhrase({
              over60: selected.aging.over60,
              days31to60: selected.aging.days31to60,
            }),
          }),
        )
      : null;

  const rowsPaging = usePagedRows(visible);
  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Customer Ledger"
        subtitle="Customer credit — outstanding balances, limits, aging and payments."
        back="sidebar"
        tone="light"
        actions={
          <>
            <button
              type="button"
              className={btnGhostCls}
              onClick={() => setDesignerOpen(true)}
            >
              Design Receipt
            </button>
            <button
              type="button"
              className={btnCls}
              onClick={() => {
                setAddError(null);
                setAddOpen(true);
              }}
            >
              + Add Customer
            </button>
            <a href="/retail/credit/reminders" className={btnGhostCls}>
              Credit Reminders
            </a>
            <a href="/retail/ledgers/customers" className={btnGhostCls}>
              Customer Ledger (A-03)
            </a>
            <a href="/retail/ledgers/suppliers" className={btnGhostCls}>
              Supplier Ledger
            </a>
            <SafeDownloadButton url="/api/retail/exports/credit" className={btnGhostCls}>
              Export CSV
            </SafeDownloadButton>
          </>
        }
      />
      <div className="retail-scroll">
      {error && (
        <div className="mb-4">
          <ErrorBox error={error} onDismiss={() => setError(null)} />
        </div>
      )}
      {notice && (
        <p className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-3 py-2 text-sm text-emerald-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          {lastReceiptSlip && (
            <button
              type="button"
              onClick={() => void printReceiptSlip(lastReceiptSlip)}
              className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white transition hover:brightness-110"
            >
              Print Receipt
            </button>
          )}
          {lastReceiptSlip && (
            <button
              type="button"
              onClick={() => setDesignerOpen(true)}
              className="shrink-0 rounded-lg border border-emerald-500/40 px-3 py-1.5 text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/10"
            >
              Design Receipt
            </button>
          )}
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-line bg-panel p-4 shadow">
          <p className="text-xs font-semibold uppercase tracking-wide text-faint">Total to Receive from Customers</p>
          <p className="tnum mt-1 text-xl font-extrabold text-ink">{formatPaisa(totalOutstanding)}</p>
        </div>
        <div className="rounded-2xl border border-line bg-panel p-4 shadow">
          <p className="text-xs font-semibold uppercase tracking-wide text-faint">Customers</p>
          <p className="tnum mt-1 text-xl font-extrabold text-ink">{customers.length}</p>
        </div>
        <div className="rounded-2xl border border-line bg-panel p-4 shadow">
          <p className="text-xs font-semibold uppercase tracking-wide text-faint">Over Limit</p>
          <p className="tnum mt-1 text-xl font-extrabold text-ink">{overLimitCount}</p>
        </div>
        <div className="rounded-2xl border border-line bg-panel p-4 shadow">
          <p className="text-xs font-semibold uppercase tracking-wide text-faint">With a Balance</p>
          <p className="tnum mt-1 text-xl font-extrabold text-ink">
            {customers.filter((c) => c.outstanding_paisa > 0).length}
          </p>
        </div>
      </div>

      {/* pb-28: last rows scroll clear of the fixed Asan avatar
          (owner Dec 10); self-start panels never stretch empty. */}
      <div className="flex flex-col gap-4 pb-28 lg:flex-row">
        {/* Customer list */}
        <section className="w-full shrink-0 self-start rounded-2xl border border-line bg-panel p-4 shadow-lg lg:w-[400px]">
          <input
            className={inputCls}
            style={{ marginTop: 0 }}
            type="text"
            placeholder="Search customers by name or phone"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search customers by name or phone"
          />
          {visible.length === 0 ? (
            <p className="mt-4 text-sm text-muted">
              No customers found. Tap “+ Add Customer” above to add one.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {rowsPaging.paged.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(c.id)}
                    className={`w-full rounded-xl border px-3 py-2.5 text-left transition ${
                      c.id === selectedId
                        ? "border-emerald-500/50 bg-emerald-500/[0.07]"
                        : "border-line hover:bg-raised"
                    }`}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block break-words text-sm font-semibold leading-snug text-ink">{c.name}</span>
                        <span className="block text-xs text-muted">
                          {c.phone} · {TYPE_LABELS[c.customer_type] ?? c.customer_type}
                        </span>
                      </span>
                      <span className="text-sm">
                        <LedgerBalancePlain kind="customer" balancePaisa={c.outstanding_paisa} short />
                      </span>
                    </span>
                    <span className="mt-1.5 flex items-center gap-1.5">
                      <span className="text-xs text-muted">
                        Limit {formatPaisa(c.credit_limit_paisa)}
                      </span>
                      {c.over_limit && <Pill tone="red">Over Limit</Pill>}
                      {c.credit_limit_paisa > 0 && !c.over_limit && (
                        <Pill tone={c.usage_percent >= 70 ? "amber" : "green"}>
                          {c.usage_percent}% used
                        </Pill>
                      )}
                      {c.credit_limit_paisa === 0 && <Pill tone="neutral">No credit line</Pill>}
                    </span>
                  </button>
                </li>
              ))}
              {rowsPaging.pager}
            </ul>
          )}
        </section>

        {/* Ledger card */}
        <section className="min-w-0 flex-1 self-start">
          {!selected ? (
            <Card title="Customer Ledger">
              <EmptyNote>Select a customer to see their credit.</EmptyNote>
            </Card>
          ) : (
            <div className="space-y-4">
              <section className="panel-sheen rounded-2xl border border-line bg-panel p-6 shadow-lg">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold text-ink">{selected.name}</h2>
                    <p className="text-sm text-muted">
                      {selected.phone} · {TYPE_LABELS[selected.customer_type] ?? selected.customer_type} customer
                    </p>
                  </div>
                  {/* Action row (Dec 5 responsive fix, owner
                      screenshot): six buttons in a flex-wrap row
                      broke 5 + 1 ("Send Reminder" alone on row
                      two). A 3-column grid wraps them balanced
                      (3 + 3) at laptop widths and 2-up below. */}
                  <div className="grid grid-cols-2 gap-2 min-[1100px]:grid-cols-3">
                    <button type="button" className="min-h-11 whitespace-nowrap rounded-xl bg-emerald-600 px-5 py-3 text-base font-extrabold text-white shadow-md ring-1 ring-inset ring-white/20 transition hover:bg-emerald-500" onClick={() => { setPayDate(todayPkt()); setPayOpen(true); }}>
                      Receive Payment
                    </button>
                    <button type="button" className={btnGhostCls} onClick={() => setStatementOpen(true)}>
                      Print Statement
                    </button>
                    {/* (Dec 7, owner order) This customer's own
                        report as a file — CSV, PDF or Excel. */}
                    <ReportFormatMenu
                      requiredPermissions={["export_data", "report:customer-ledgers"]}
                      label="Download Report"
                      onPick={(f: LedgerReportFormat) =>
                        downloadExportFile(
                          "customer-ledger",
                          { customer_id: selected.id },
                          f,
                        )
                      }
                    />
                    <button
                      type="button"
                      className={btnGhostCls}
                      disabled={ledgerBills(entries).length === 0}
                      onClick={() => void printAllBillsOneSlip()}
                    >
                      Print All Bills (One Slip)
                    </button>
                    <button
                      type="button"
                      className={btnGhostCls}
                      disabled={printingBatch || ledgerBills(entries).length === 0}
                      onClick={() => void printAllSlips()}
                    >
                      {printingBatch ? "Printing…" : "Print All Slips"}
                    </button>
                    <a
                      className={btnGhostCls}
                      href={`https://wa.me/${waNumber(selected.phone)}?text=${waText}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Share on WhatsApp
                    </a>
                    {reminderLink && (
                      <a
                        className={btnGhostCls}
                        href={reminderLink}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Send Reminder
                      </a>
                    )}
                  </div>
                </div>

                <p className="mt-5 text-xs font-semibold uppercase tracking-wide text-faint">
                  Balance
                </p>
                <p className="text-3xl tracking-tight">
                  <LedgerBalancePlain kind="customer" balancePaisa={selected.outstanding_paisa} />
                </p>

                <div className="mt-4">
                  <div className="flex justify-between text-sm">
                    <span className="text-muted">
                      Credit limit {formatPaisa(selected.credit_limit_paisa)}
                    </span>
                    <span className="tnum font-semibold text-ink">
                      {selected.credit_limit_paisa > 0 ? `${selected.usage_percent}% used` : "No credit line"}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-inset">
                    <div
                      className={`h-full rounded-full transition-all ${barTone(selected.usage_percent, selected.over_limit)}`}
                      style={{
                        width: `${selected.credit_limit_paisa > 0 ? Math.min(selected.usage_percent, 100) : 0}%`,
                      }}
                    />
                  </div>
                  {selected.over_limit && (
                    <p className="mt-1.5 text-sm font-semibold text-red-300">
                      This customer is over their credit limit.
                    </p>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap gap-4 text-sm text-muted">
                  <span>Last purchase: <span className="font-semibold text-ink2">{fmtDate(selected.last_purchase_at)}</span></span>
                  <span>Last payment: <span className="font-semibold text-ink2">{fmtDate(selected.last_payment_at)}</span></span>
                </div>

                <div className="mt-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-faint">
                    Aging of unpaid balance
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <span className="rounded-lg bg-emerald-500/12 px-3 py-1.5 text-sm font-semibold text-emerald-200">
                      0–30 days · {formatPaisa(selected.aging.days0to30)}
                    </span>
                    <span className="rounded-lg bg-amber-500/12 px-3 py-1.5 text-sm font-semibold text-amber-200">
                      31–60 days · {formatPaisa(selected.aging.days31to60)}
                    </span>
                    <span className="rounded-lg bg-red-500/12 px-3 py-1.5 text-sm font-semibold text-red-200">
                      Over 60 days · {formatPaisa(selected.aging.over60)}
                    </span>
                  </div>
                </div>
              </section>

              <Card title="Customer Ledger">
                {detailLoading ? (
                  <p className="text-sm text-muted">Loading Customer Ledger…</p>
                ) : entries.length === 0 ? (
                  <EmptyNote>No credit transactions yet for this customer.</EmptyNote>
                ) : (
                  <>
                  <div className={`${tableWrapCls} max-h-[520px] overflow-y-auto`}>
                    <table className="w-full text-sm">
                      <thead className={`${reportTheadCls} sticky top-0 z-10`}>
                        <tr>
                          <th className={reportThCls}>Date</th>
                          <th className={reportThCls}>Type</th>
                          <th className={reportThCls}>Pay Mode</th>
                          <th className={reportThCls}>Ref #</th>
                          <th className={reportThCls}>Description</th>
                          <th className={reportThNumCls}>Payment Received</th>
                          <th className={reportThNumCls}>Credit Sales</th>
                          <th className={reportThNumCls}>Balance (To Receive)</th>
                          <th className={reportThCls}>Print</th>
                        </tr>
                      </thead>
                      <tbody>
                        {entries.map((e) => {
                          const cols = customerLedgerColumns(
                            e.kind,
                            e.amount_paisa,
                            e.balance_after_paisa,
                          );
                          return (
                          <tr key={e.id} className={trCls}>
                            <td className={`${tdCls} whitespace-nowrap py-2.5`}>{fmtDateTime(e.created_at)}</td>
                            <td className={`${tdCls} whitespace-nowrap py-2.5 font-semibold text-ink`}>{plainLedgerEntryLabel(e.kind, e.note, KIND_LABELS[e.kind] ?? e.kind)}</td>
                            <td className={`${tdCls} whitespace-nowrap py-2.5`}>
                              {e.kind === "payment" ? (
                                <PaymentMethodBadge method={e.payment_method} bankName={e.bank_name} />
                              ) : e.kind === "credit_sale" ? (
                                <span className="font-semibold text-amber-600">Credit</span>
                              ) : (
                                <span className="text-faint">—</span>
                              )}
                            </td>
                            <td className={`${tdCls} whitespace-nowrap py-2.5`}>
                              {e.sale_id ? billRefForSale(e.sale_id) : "—"}
                            </td>
                            <td className={`${tdCls} py-2.5`}>
                              {plainLedgerEntryDescription({ partyKind: "customer", kind: e.kind, amountPaisa: e.amount_paisa, note: e.note }) || "—"}
                              {e.split_legs && e.split_legs.length > 0 && (
                                <span className="mt-0.5 block text-xs font-semibold text-sky-600">
                                  Split:{" "}
                                  {splitBreakdownText(e.split_legs, formatPaisa)}
                                  {e.sale_total_paisa != null
                                    ? ` (bill ${formatPaisa(e.sale_total_paisa)})`
                                    : ""}
                                </span>
                              )}
                            </td>
                            <td className={`${tdNumCls} py-2.5`}>
                              <LedgerEntryAmount paisa={cols.payment_paisa} positiveLabel="Received" negativeLabel="Paid back" />
                              {e.kind === "payment" ? <CashFlowBadge direction={isCashMethod(e.payment_method) ? "in" : null} /> : null}
                            </td>
                            <td className={`${tdNumCls} py-2.5`}>
                              <LedgerEntryAmount paisa={cols.sales_paisa} positiveLabel="Removed" negativeLabel="Added" />
                            </td>
                            <td className={`${tdNumCls} py-2.5`}>
                              <LedgerBalanceAmount kind="customer" balancePaisa={e.balance_after_paisa} />
                            </td>
                            <td className={`${tdCls} whitespace-nowrap py-2.5`}>
                              {e.kind === "credit_sale" && e.sale_id ? (
                                <button
                                  type="button"
                                  className="rounded-lg border-2 border-ink/25 px-2.5 py-1 text-xs font-extrabold text-ink transition hover:bg-raised disabled:opacity-50"
                                  disabled={printingSaleId === e.sale_id}
                                  onClick={() => void printBill(e.sale_id as string)}
                                  aria-label="Print this bill"
                                >
                                  {printingSaleId === e.sale_id ? "…" : "Print"}
                                </button>
                              ) : e.kind === "payment" ? (
                                <button
                                  type="button"
                                  className="rounded-lg border-2 border-ink/25 px-2.5 py-1 text-xs font-extrabold text-ink transition hover:bg-raised"
                                  onClick={() => void printReceiptSlip({
                                    kind: "customer_receipt",
                                    shopName: receiptSettings?.shopName ?? tenantName,
                                    partyName: selected?.name ?? "Customer",
                                    date: e.created_at,
                                    amountPaisa: Math.abs(e.amount_paisa),
                                    methodLabel: paymentMethodWord(e.payment_method),
                                    bankName: e.bank_name ?? null,
                                    balanceAfterPaisa: e.balance_after_paisa,
                                    note: e.note,
                                  })}
                                  aria-label="Print customer receipt"
                                >
                                  Print Receipt
                                </button>
                              ) : (
                                <span className="text-faint">—</span>
                              )}
                            </td>
                          </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className={reportTotalsRowCls}>
                          <td className={`${tdCls} py-2.5`} colSpan={5}>Total</td>
                          <td className={`${tdNumCls} py-2.5`}>
                            <LedgerEntryAmount paisa={ledgerColumnTotals(entries.map((e) => customerLedgerColumns(e.kind, e.amount_paisa, e.balance_after_paisa))).payment_paisa} positiveLabel="Received" negativeLabel="Paid back" bold />
                          </td>
                          <td className={`${tdNumCls} py-2.5`}>
                            <LedgerEntryAmount paisa={ledgerColumnTotals(entries.map((e) => customerLedgerColumns(e.kind, e.amount_paisa, e.balance_after_paisa))).sales_paisa} positiveLabel="Net removed" negativeLabel="Net added" bold />
                          </td>
                          <td className={`${tdNumCls} py-2.5`}>
                            <LedgerBalanceAmount kind="customer" balancePaisa={entries[0]?.balance_after_paisa ?? selected.outstanding_paisa} />
                          </td>
                          <td className={`${tdCls} py-2.5`} />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  <LedgerReadingKey kind="customer" />
                  </>
                )}
              </Card>

              <Card title="Credit Settings">
                <p className="text-sm text-muted">
                  Credit limit changes and customer type are owner / supervisor actions.
                  A limit of 0 means no credit line — credit sales are refused and cannot be
                  approved with a PIN.
                </p>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <label className="text-sm text-muted">
                    Credit Limit (Rs)
                    <input
                      className={inputCls}
                      type="text"
                      inputMode="decimal"
                      placeholder="0"
                      value={limitInput}
                      onChange={(e) => setLimitInput(e.target.value)}
                    />
                  </label>
                  <label className="text-sm text-muted">
                    Customer Type
                    <select
                      className={inputCls}
                      value={typeInput}
                      onChange={(e) => setTypeInput(e.target.value)}
                    >
                      <option value="retail">Retail</option>
                      <option value="wholesale">Wholesale</option>
                      <option value="distributor">Distributor</option>
                      <option value="none">None</option>
                    </select>
                  </label>
                  <label className="text-sm text-muted">
                    Recovery Salesman
                    <select
                      className={inputCls}
                      value={salesmanInput}
                      onChange={(e) => setSalesmanInput(e.target.value)}
                    >
                      <option value="">— Unassigned —</option>
                      {staff.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.full_name} ({s.role})
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="flex items-end gap-2">
                    <button type="button" className={btnCls} disabled={busy} onClick={() => void saveSettings()}>
                      Save Settings
                    </button>
                    <button type="button" className={btnGhostCls} onClick={() => setOpeningOpen(true)}>
                      Add Opening Balance
                    </button>
                  </div>
                </div>
              </Card>

              {loyalty && (
                <Card title="Loyalty Points">
                  {!loyalty.loyalty_enabled ? (
                    <p className="text-sm text-muted">
                      Loyalty points are not enabled for this shop. Enable them in System Configuration to earn and redeem points.
                    </p>
                  ) : (
                    <>
                      <p className="text-sm text-ink2">
                        Balance:{" "}
                        <span className="tnum text-base font-bold text-ink">
                          {loyalty.balance_points} points
                        </span>
                      </p>
                      {loyalty.history.length > 0 && (
                        <ul className="mt-3 space-y-1.5 text-sm">
                          {loyalty.history.slice(0, 8).map((h) => (
                            <li key={h.id} className="flex items-center justify-between gap-3">
                              <span className="text-muted">
                                {h.type === "earn" ? "Earned" : h.type === "redeem" ? "Redeemed" : "Adjustment"}
                                {" · "}
                                {fmtDateTime(h.created_at)}
                              </span>
                              <span className={`tnum font-semibold ${h.points >= 0 ? "text-emerald-300" : "text-red-300"}`}>
                                {h.points >= 0 ? "+" : ""}
                                {h.points} pts
                                {h.paisa_value > 0 ? ` (${formatPaisa(h.paisa_value)})` : ""}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <div className="mt-3 flex items-end gap-2">
                        <label className="text-sm text-muted">
                          Adjust points (+/-)
                          <input
                            className={inputCls}
                            type="text"
                            inputMode="numeric"
                            placeholder="e.g. 10 or -5"
                            value={adjustPoints}
                            onChange={(e) => setAdjustPoints(e.target.value)}
                          />
                        </label>
                        <button type="button" className={btnGhostCls} disabled={busy} onClick={() => void adjustLoyalty()}>
                          Apply Adjustment
                        </button>
                      </div>
                      <p className="mt-2 text-xs text-muted">
                        Manual adjustments are owner / supervisor actions and are recorded in the points history.
                      </p>
                    </>
                  )}
                </Card>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Recovery follow-up (Wave 2 e5): outstanding grouped by the
          salesman assigned to chase it. */}
      {recovery && recovery.enabled && (
        <div className="mt-6">
          <Card title="Recovery Follow-up">
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <label className="text-sm text-muted">
                Filter by salesman
                <select
                  className={inputCls}
                  value={recoveryFilter}
                  onChange={(e) => setRecoveryFilter(e.target.value)}
                >
                  <option value="">All salesmen</option>
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.full_name} ({s.role})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {recovery.groups.length === 0 ? (
              <EmptyNote>No outstanding balances to follow up.</EmptyNote>
            ) : (
              <div className="space-y-5">
                {recovery.groups.map((g) => (
                  <div key={g.salesman_id ?? "unassigned"}>
                    <p className="mb-2 text-sm font-semibold text-ink">
                      {g.salesman_name}
                      <span className="ml-2 font-normal text-muted">
                        Total outstanding {formatPaisa(g.total_outstanding_paisa)}
                      </span>
                    </p>
                    <div className={tableWrapCls}>
                      <table className="w-full text-sm">
                        <thead className={theadCls}>
                          <tr>
                            <th className={thCls}>Customer</th>
                            <th className={thNumCls}>Receivable</th>
                            <th className={thCls}>Oldest Ageing</th>
                            <th className={thCls}>Last Payment</th>
                          </tr>
                        </thead>
                        <tbody>
                          {g.customers.map((c) => (
                            <tr key={c.id} className={`border-t border-line ${trCls}`}>
                              <td className={tdCls}>{c.name}</td>
                              <td className={tdNumCls}>{formatPaisa(c.outstanding_paisa)}</td>
                              <td className={tdCls}>
                                {c.oldest_bucket === "over60"
                                  ? "Over 60 days"
                                  : c.oldest_bucket === "days31to60"
                                    ? "31–60 days"
                                    : c.oldest_bucket === "current"
                                      ? "0–30 days"
                                      : "—"}
                              </td>
                              <td className={tdCls}>{fmtDate(c.last_payment_at)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      </div>

      {/* Add Customer dialog (Dec 9, owner order) */}
      {addOpen && (
        <Modal>
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay" role="dialog" aria-modal="true" aria-label="Add customer">
            <div
              className="w-full max-w-2xl rounded-2xl border border-line bg-panel p-5 shadow-2xl"
              onKeyDown={(e) => handleEnterToNextField(e, () => void addCustomer())}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-ink">Add Customer</h2>
                <DialogCloseButton
                  onClose={() => {
                    if (!busy) setAddOpen(false);
                  }}
                  label="Close add customer"
                />
              </div>
              <p className="mt-1 text-sm text-muted">
                The new customer appears in this ledger right away.
              </p>
              {addError && (
                <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                  {addError}
                </p>
              )}
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="block text-sm text-muted sm:col-span-2">
                  Customer Name *
                  <input className={inputCls} type="text" autoFocus placeholder="e.g. Bilal Super Store" value={addName} onChange={(e) => setAddName(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  Phone (optional)
                  <input className={inputCls} type="text" inputMode="tel" placeholder="e.g. 03001234567" value={addPhone} onChange={(e) => setAddPhone(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  WhatsApp (optional)
                  <input className={inputCls} type="text" inputMode="tel" placeholder="Optional" value={addWhatsapp} onChange={(e) => setAddWhatsapp(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  City (optional)
                  <input className={inputCls} type="text" placeholder="Optional" value={addCity} onChange={(e) => setAddCity(e.target.value)} />
                </label>
                <label className="block text-sm text-muted sm:col-span-2">
                  Address (optional)
                  <input className={inputCls} type="text" placeholder="Optional" value={addAddress} onChange={(e) => setAddAddress(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  Customer Type (optional)
                  <select className={inputCls} value={addType} onChange={(e) => setAddType(e.target.value)}>
                    <option value="retail">Retail</option>
                    <option value="wholesale">Wholesale</option>
                    <option value="distributor">Distributor</option>
                    <option value="none">None</option>
                  </select>
                </label>
                <label className="block text-sm text-muted">
                  Credit Limit (Rs, optional)
                  <input className={inputCls} type="text" inputMode="decimal" placeholder="Optional" value={addLimit} onChange={(e) => setAddLimit(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  Opening Balance (Rs, optional)
                  <input className={inputCls} type="text" inputMode="decimal" placeholder="Optional" value={addOpening} onChange={(e) => setAddOpening(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  Note (optional)
                  <input className={inputCls} type="text" placeholder="Optional" value={addNotes} onChange={(e) => setAddNotes(e.target.value)} />
                </label>
              </div>
              <div className="mt-5 flex gap-2">
                <button type="button" className={`${btnCls} flex-1`} disabled={busy} onClick={() => void addCustomer()}>
                  {busy ? "Adding…" : "Add Customer"}
                </button>
                <button type="button" className={btnGhostCls} onClick={() => setAddOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Receive Payment dialog */}
      {payOpen && selected && (
        <Modal>
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay" role="dialog" aria-modal="true" aria-label="Receive Payment">
            <div
              className="w-full max-w-md rounded-2xl border border-line bg-panel p-5 shadow-2xl"
              onKeyDown={(e) => handleEnterToNextField(e, () => void recordPayment())}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-ink">Receive Payment</h2>
                <DialogCloseButton
                  onClose={() => {
                    if (!busy) setPayOpen(false);
                  }}
                  label="Close record payment"
                />
              </div>
              <p className="mt-1 text-sm text-muted">
                {selected.name} — outstanding {formatPaisa(selected.outstanding_paisa)}
              </p>
              {/* (Dec 10, owner) Small hint line: where each method's
                  money lands. */}
              <p className="mt-1 text-xs leading-relaxed text-muted">
                Cash goes into the drawer, Bank Transfer into the bank, Card into the Card Bank.
              </p>
              {outstandingBills.length > 0 && (
                <div className="mt-3 rounded-xl border border-line bg-raised/40 p-3 text-xs">
                  <p className="font-bold text-ink">Outstanding bills (oldest paid first)</p>
                  {outstandingBills.map((b) => (
                    <div key={`${b.ref}-${b.date}`} className="mt-1.5 flex flex-wrap justify-between gap-x-3 text-muted">
                      <span className="font-semibold text-ink">{b.ref}</span>
                      <span>Bill {formatPaisa(b.total_paisa)} · Paid {formatPaisa(b.paid_paisa)} · <strong className="text-red-500">Balance {formatPaisa(b.remaining_paisa)}</strong></span>
                    </div>
                  ))}
                </div>
              )}
              <label className="mt-4 block text-sm text-muted">
                Amount (Rs)
                <input
                  className={inputCls}
                  type="text"
                  inputMode="decimal"
                  autoFocus
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                />
              </label>
              <label className="mt-3 block text-sm text-muted">
                Payment Date
                <input
                  className={inputCls}
                  type="date"
                  value={payDate}
                  max={todayPkt()}
                  onChange={(e) => setPayDate(e.target.value)}
                />
              </label>
              <label className="mt-3 block text-sm text-muted">
                Payment Method
                <select className={inputCls} value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                  <option>Cash</option>
                  <option>Card</option>
                  <option>Bank Transfer</option>
                  <option>Cheque</option>
                </select>
              </label>
              {(payMethod === "Bank Transfer" || payMethod === "Cheque") && (
                <label className="mt-3 block text-sm text-muted">
                  Bank (money goes into this bank)
                  <select
                    className={inputCls}
                    value={payBankId}
                    onChange={(e) => setPayBankId(e.target.value)}
                  >
                    <option value="">Select bank</option>
                    {banks.filter((b) => !b.is_card_bank).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                        {b.balance_paisa !== undefined
                          ? ` — balance ${formatPaisa(b.balance_paisa)}`
                          : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="mt-3 block text-sm text-muted">
                Note (optional)
                <input
                  className={inputCls}
                  type="text"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                />
              </label>
              <div className="mt-5 flex gap-2">
                <button type="button" className={`${btnCls} flex-1`} disabled={busy} onClick={() => void recordPayment()}>
                  Receive Payment
                </button>
                <button type="button" className={btnGhostCls} onClick={() => setDesignerOpen(true)}>
                  Design Receipt
                </button>
                <button type="button" className={btnGhostCls} onClick={() => setPayOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Opening balance dialog */}
      {openingOpen && selected && (
        <Modal>
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay" role="dialog" aria-modal="true" aria-label="Opening balance">
            <div
              className="w-full max-w-md rounded-2xl border border-line bg-panel p-5 shadow-2xl"
              onKeyDown={(e) => handleEnterToNextField(e, () => void recordOpening())}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-ink">Add Opening Balance</h2>
                <DialogCloseButton
                  onClose={() => {
                    if (!busy) setOpeningOpen(false);
                  }}
                  label="Close opening balance"
                />
              </div>
              <p className="mt-1 text-sm text-muted">
                Seed a balance {selected.name} already owed before this system (owner / supervisor only).
              </p>
              <label className="mt-4 block text-sm text-muted">
                Amount (Rs)
                <input
                  className={inputCls}
                  type="text"
                  inputMode="decimal"
                  autoFocus
                  value={openingAmount}
                  onChange={(e) => setOpeningAmount(e.target.value)}
                />
              </label>
              <div className="mt-5 flex gap-2">
                <button type="button" className={`${btnCls} flex-1`} disabled={busy} onClick={() => void recordOpening()}>
                  Add Opening Balance
                </button>
                <button type="button" className={btnGhostCls} onClick={() => setOpeningOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Printable statement — reuses the .receipt-print paper rules
          (paper-a4) so printing shows only this sheet. */}
      {statementOpen && selected && (
        <Modal>
          <div className="fixed inset-0 z-50 overflow-y-auto bg-black/60 p-4 am-overlay" role="dialog" aria-modal="true" aria-label="Credit statement">
            <div className="no-print mx-auto mb-4 flex max-w-3xl items-center justify-between">
              <p className="text-sm font-semibold text-white">Customer Ledger (A-03) — {selected.name}</p>
              <div className="flex gap-2">
                <button type="button" className={btnCls} onClick={() => window.print()}>
                  Print
                </button>
                <button type="button" className={btnGhostCls} onClick={() => setStatementOpen(false)}>
                  Close
                </button>
              </div>
            </div>
            <div className="receipt-print paper-a4 mx-auto max-w-4xl rounded-sm bg-white p-8 text-[13px] leading-6 text-neutral-900 shadow-2xl">
              <h2 className="text-xl font-bold">{tenantName}</h2>
              <p className="text-neutral-600">Customer Ledger (A-03)</p>
              <hr className="my-4 border-neutral-300" />
              <p>
                <strong>Customer:</strong> {selected.name} ({selected.phone})
                <br />
                <strong>Customer type:</strong> {TYPE_LABELS[selected.customer_type] ?? selected.customer_type}
                <br />
                <strong>Statement date:</strong> {fmtDate(new Date().toISOString())}
              </p>
              <table className="mt-4 w-full border-collapse text-left">
                <thead>
                  <tr className="bg-emerald-800 text-white">
                    <th className="px-2 py-1.5">Date</th>
                    <th className="px-2 py-1.5">Type</th>
                    <th className="px-2 py-1.5">Pay Mode</th>
                    <th className="px-2 py-1.5">Ref #</th>
                    <th className="px-2 py-1.5">Description</th>
                    <th className="px-2 py-1.5 text-right">Payment Received</th>
                    <th className="px-2 py-1.5 text-right">Credit Sales</th>
                    <th className="px-2 py-1.5 text-right">Balance (To Receive)</th>
                  </tr>
                </thead>
                <tbody>
                  {[...entries].reverse().map((e) => {
                    const cols = customerLedgerColumns(e.kind, e.amount_paisa, e.balance_after_paisa);
                    const plain = (paisa: number, positiveLabel: string, negativeLabel: string) =>
                      paisa === 0 ? (
                        <span className="text-neutral-400">—</span>
                      ) : (
                        <span className="font-semibold text-neutral-900">
                          {formatPaisa(Math.abs(paisa))}
                          <span className="block text-[11px] font-bold text-neutral-600">
                            {paisa > 0 ? positiveLabel : negativeLabel}
                          </span>
                        </span>
                      );
                    const balanceSummary = ledgerBalanceSummary("customer", e.balance_after_paisa);
                    return (
                    <tr key={e.id} className="border-b border-neutral-200">
                      <td className="px-2 py-1">{fmtDate(e.created_at)}</td>
                      <td className="px-2 py-1">{plainLedgerEntryLabel(e.kind, e.note, KIND_LABELS[e.kind] ?? e.kind)}</td>
                      <td className="px-2 py-1">
                        {e.kind === "payment"
                          ? `${paymentMethodWord(e.payment_method)}${e.bank_name ? ` · ${e.bank_name}` : ""}`
                          : e.kind === "credit_sale"
                            ? "Credit"
                            : "—"}
                      </td>
                      <td className="px-2 py-1">{e.sale_id ? billRefForSale(e.sale_id) : "—"}</td>
                      <td className="px-2 py-1">{plainLedgerEntryDescription({ partyKind: "customer", kind: e.kind, amountPaisa: e.amount_paisa, note: e.note }) || "—"}</td>
                      <td className="px-2 py-1 text-right">{plain(cols.payment_paisa, "Received", "Paid back")}</td>
                      <td className="px-2 py-1 text-right">{plain(cols.sales_paisa, "Removed", "Added")}</td>
                      <td className="px-2 py-1 text-right"><span className={`font-bold ${balanceSummary.tone === "advance" ? "text-emerald-700" : balanceSummary.tone === "outstanding" ? "text-red-600" : "text-neutral-600"}`}>
                          {formatPaisa(balanceSummary.amountPaisa)}
                          <span className="block text-[11px]">{balanceSummary.tone === "advance" ? "Advance — to pay back" : balanceSummary.shortLabel}</span>
                        </span></td>
                    </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-emerald-700 bg-emerald-50 font-bold">
                    <td className="px-2 py-1.5" colSpan={5}>Total</td>
                    <td className="px-2 py-1.5 text-right">
                      {formatPaisa(ledgerColumnTotals(entries.map((e) => customerLedgerColumns(e.kind, e.amount_paisa, e.balance_after_paisa))).payment_paisa)}
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      {formatPaisa(Math.abs(ledgerColumnTotals(entries.map((e) => customerLedgerColumns(e.kind, e.amount_paisa, e.balance_after_paisa))).sales_paisa))}
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      {formatPaisa(Math.abs(selected.outstanding_paisa))}
                      <span className="block text-[11px]">{ledgerBalanceSummary("customer", selected.outstanding_paisa).shortLabel}</span>
                    </td>
                  </tr>
                </tfoot>
              </table>
              <p className="mt-2 text-xs text-neutral-600">
                Added = credit sale, balance to receive went up · Removed = payment received / void / return, balance went down ·
                Balance — To receive = still to receive from customer ·
                Balance — Advance = advance from customer, to pay back.
              </p>
              <hr className="my-4 border-neutral-300" />
              <p className="text-base">
                <strong>
                  {ledgerBalanceSummary("customer", selected.outstanding_paisa).label}:{" "}
                  {formatPaisa(Math.abs(selected.outstanding_paisa))}
                </strong>
                <br />
                Credit limit: {formatPaisa(selected.credit_limit_paisa)} · Aging — 0–30 days:{" "}
                {formatPaisa(selected.aging.days0to30)} · 31–60 days: {formatPaisa(selected.aging.days31to60)}{" "}
                · Over 60 days: {formatPaisa(selected.aging.over60)}
              </p>
            </div>
          </div>
        </Modal>
      )}
      {designerOpen && (
        <ReceiptDesignerModal
          kind="customer_receipt"
          shopName={receiptSettings?.shopName ?? tenantName}
          initialDesign={receiptDesign}
          onClose={() => setDesignerOpen(false)}
          onSaved={(d) => {
            setReceiptDesign(d);
            setNotice("Customer Receipt design saved — every print will use it.");
          }}
        />
      )}
    </div>
  );
}
