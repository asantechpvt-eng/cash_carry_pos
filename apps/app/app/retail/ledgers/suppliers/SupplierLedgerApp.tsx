"use client";

// All Supplier Ledger (Xona parity Phase 4) — the payables khata.
// Cards: Total, Purchase Pending, Manual Pending, Manual Paid (all
// for the selected date range) and Remaining Balance (ALL-TIME —
// it reconciles exactly with the payable rule: opening +
// adjustments + received GRNs − payments − sent return claims).
// Left: every supplier with Total Due / Balance / Status. Right:
// the selected supplier's full ledger — purchases, returns,
// openings, payments and adjustments with a running balance —
// plus Pay Supplier and Add Opening Balance. Profiles are NOT
// shrunk: the detail card shows the supplier's phone, contact
// person, email and address alongside the figures.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiDelete, apiGet, apiPost } from "@/lib/client";
import { readStoredRetailBranch } from "@/lib/retail-branch-selection";
import { PaymentMethodBadge, paymentMethodWord } from "../../components/PaymentMethodBadge";
import { retailPaymentSlipHtml, type PaymentSlipInput } from "@/lib/retail-payment-slip";
import { ReceiptDesignerModal, useReceiptDesign } from "../../components/ReceiptDesigner";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { CashFlowBadge } from "@/lib/CashFlowBadge";
import { isCashMethod } from "@/lib/cash-flow-label";
import Modal from "../../../components/Modal";
import {
  ErrorBox,
  PageHeader,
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
  trCls,
  useEscapeClose,
} from "../../../components/ui";
import {
  LEDGER_RANGE_LABELS,
  buildSupplierLedgerCsv,
  inRangeBounds,
  ledgerDebitCredit,
  ledgerDebitCreditTotals,
  plainLedgerEntryDescription,
  plainLedgerEntryLabel,
  resolveLedgerBounds,
  stripLedgerUuids,
  ledgerRangeLabel,
  ledgerReportFilename,
  type LedgerRange,
  type LedgerReportFormat,
  type LedgerRowStatus,
} from "@/lib/retail-ledgers";
import {
  LedgerBalanceAmount,
  LedgerBalancePlain,
  LedgerCards,
  LedgerRangeFilter,
  LedgerReadingKey,
  ReportFormatMenu,
  LedgerDebitCreditAmount,
  StatusPill,
  defaultCustomRange,
  downloadCsv,
  downloadExportFile,
} from "../shared";
import { PremiumFilterBar } from "../../components/PremiumFilterBar";
import { PartyImportButton } from "../../components/PartyImport";
import { useMyPermissions } from "../../components/SafeDownload";
import { canSeeDownload } from "@/lib/retail-download";
// (Dec 3, owner add-on) Supplier bill prints — per-GRN slip,
// all bills on one slip, one-click Print All Slips. The same
// silent-first print path as the counter (QZ, browser fallback).
import {
  retailSupplierLedgerSlipHtml,
  supplierLedgerBills,
} from "@/lib/retail-ledger-slip";
import {
  retailGrnSlipHtml,
  retailGrnSlipsBatchHtml,
  type GrnSlipGrn,
  type GrnSlipLineInfo,
} from "@/lib/retail-grn-slip";
import type { RetailReceiptSettings } from "@/lib/retail-receipt-settings";
import { sendRetailSlipHtmlDirect } from "@/lib/retail-direct-print";
import { demoShopName, isDemoMode } from "@/lib/demo-mode";

interface SupplierLedgerRow {
  id: string;
  name: string;
  phone: string;
  address: string;
  contact_name: string;
  is_linked: boolean;
  total_paisa: number;
  purchase_pending_paisa: number;
  manual_pending_paisa: number;
  manual_paid_paisa: number;
  remaining_balance_paisa: number;
  status: LedgerRowStatus;
}

interface Totals {
  total_paisa: number;
  purchase_pending_paisa: number;
  manual_pending_paisa: number;
  manual_paid_paisa: number;
  remaining_balance_paisa: number;
}

interface SupplierEntry {
  id: string;
  kind: string;
  label: string;
  amount_paisa: number;
  ref: string | null;
  grn_id: string | null;
  note: string | null;
  created_at: string;
  balance_after_paisa: number;
  payment_method?: string | null;
  bank_name?: string | null;
  tx_id?: string | null;
}

interface SupplierDetail {
  id: string;
  name: string;
  phone: string;
  address: string;
  contact_name: string;
  email: string;
  summary: {
    totalPaisa: number;
    purchasePendingPaisa: number;
    manualPendingPaisa: number;
    manualPaidPaisa: number;
    remainingBalancePaisa: number;
  };
  entries: SupplierEntry[];
  outstanding_purchases?: {
    ref: string; date: string; total_paisa: number;
    paid_paisa: number; remaining_paisa: number;
  }[];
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

/** (Dec 7, Pay Supplier date) Today's Asia/Karachi date as
 *  YYYY-MM-DD — the payment form's default date. */
function todayPkt(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export default function SupplierLedgerApp({
  initialSupplierId,
}: {
  /** Deep link (?supplier=<id>) — opens that supplier's own report. */
  initialSupplierId?: string | null;
}) {
  const myPermissions = useMyPermissions();
  const canDownloadReport = canSeeDownload(myPermissions, [
    "export_data",
    "report:supplier-ledgers",
  ]);
  const [rows, setRows] = useState<SupplierLedgerRow[]>([]);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [range, setRange] = useState<LedgerRange>("all-time");
  // (Dec 7, owner order) Custom Range dates — default this month.
  const [customFrom, setCustomFrom] = useState(() => defaultCustomRange().from);
  const [customTo, setCustomTo] = useState(() => defaultCustomRange().to);
  const [query, setQuery] = useState("");
  // (Dec 7, owner order) Focus one specific supplier — the list,
  // the detail and the report all narrow to them.
  const [focusId, setFocusId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SupplierDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // (223, owner Dec 10) Last payment slip — Print Slip right after
  // Pay Supplier succeeds, and reprint from the payment row.
  const [lastPaymentSlip, setLastPaymentSlip] = useState<PaymentSlipInput | null>(null);
  const [receiptDesign, setReceiptDesign] = useReceiptDesign("supplier_payment");
  const [designerOpen, setDesignerOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const deepLinkApplied = useRef(false);

  const [payOpen, setPayOpen] = useState(false);
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState("Cash");
  // (213) Bank picker: a Bank Transfer / Cheque payment names the
  // bank it leaves, with the live balance — bank cash deducts.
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
  // (Dec 9, owner: "new supplier kaha sy add hona, option ni hai")
  // Add Supplier popup right on the ledger — same
  // POST /api/retail/suppliers as the Supplier screen.
  const [addOpen, setAddOpen] = useState(false);
  const [addName, setAddName] = useState("");
  const [addContact, setAddContact] = useState("");
  const [addPhone, setAddPhone] = useState("");
  const [addWhatsapp, setAddWhatsapp] = useState("");
  const [addEmail, setAddEmail] = useState("");
  const [addAddress, setAddAddress] = useState("");
  const [addCity, setAddCity] = useState("");
  const [addNtn, setAddNtn] = useState("");
  const [addNotes, setAddNotes] = useState("");
  const [addOpening, setAddOpening] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Popups (owner Dec 6): Esc closes the topmost one — never
  // mid-save (busy guards the two money forms).
  useEscapeClose(payOpen, () => {
    if (!busy) setPayOpen(false);
  });
  useEscapeClose(openingOpen, () => {
    if (!busy) setOpeningOpen(false);
  });
  useEscapeClose(addOpen, () => {
    if (!busy) setAddOpen(false);
  });
  // (Dec 3, owner add-on) Ledger prints: invoice printer from
  // the counter bootstrap (best-effort; browser dialog is the
  // fallback) + shop name for the slip header.
  const [invoicePrinter, setInvoicePrinter] = useState<string | null>(null);
  const [tenantName, setTenantName] = useState(demoShopName("AsanTech Retail POS"));
  const [paidByName, setPaidByName] = useState<string | null>(null);
  // (193) Receipt settings ride the same counter bootstrap — the
  // slip's own shop-name setting for the printed slips.
  const [receiptSettings, setReceiptSettings] =
    useState<RetailReceiptSettings | null>(null);
  const [printingGrnId, setPrintingGrnId] = useState<string | null>(null);
  const [printingBatch, setPrintingBatch] = useState(false);

  const loadList = useCallback(async (r: LedgerRange, from?: string, to?: string) => {
    setLoading(true);
    try {
      const qs =
        r === "custom" && from && to
          ? `?range=custom&from=${from}&to=${to}`
          : `?range=${r}`;
      const data = await apiGet<{ rows: SupplierLedgerRow[]; totals: Totals }>(
        `/api/retail/ledgers/suppliers${qs}`,
      );
      setRows(data.rows ?? []);
      setTotals(data.totals ?? null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Supplier could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id: string, r: LedgerRange, from?: string, to?: string) => {
    setDetailLoading(true);
    try {
      const qs =
        r === "custom" && from && to
          ? `?range=custom&from=${from}&to=${to}`
          : `?range=${r}`;
      const data = await apiGet<{ supplier: SupplierDetail }>(
        `/api/retail/ledgers/suppliers/${id}${qs}`,
      );
      setDetail(data.supplier ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Supplier could not be loaded.");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    // A half-picked custom pair (or from after to) loads nothing —
    // the previous rows stay until both dates are valid.
    if (range === "custom" && (!customFrom || !customTo || customFrom > customTo)) return;
    void loadList(range, customFrom, customTo);
  }, [range, customFrom, customTo, loadList]);

  // Header refresh button: re-fetch the ledger list for the current range.
  useRetailRefresh(() => loadList(range, customFrom, customTo));

  // Deep link (?supplier=<id>): select that supplier once the list
  // has loaded and the id exists.
  useEffect(() => {
    if (deepLinkApplied.current || !initialSupplierId || loading) return;
    if (rows.some((r) => r.id === initialSupplierId && r.is_linked)) {
      deepLinkApplied.current = true;
      setFocusId(initialSupplierId);
      setSelectedId(initialSupplierId);
    }
  }, [initialSupplierId, loading, rows]);

  useEffect(() => {
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.tenant?.name) setTenantName(d.tenant.name);
        if (d?.user?.full_name) setPaidByName(d.user.full_name);
      })
      .catch(() => {});
    // (speed Dec 18) limit=1: only printer/receipt are read here;
    // without it this downloaded the whole catalog. The limit
    // slice still carries both fields.
    fetch("/api/retail/counter?limit=1")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.printer) setInvoicePrinter(d.printer.invoice ?? null);
        if (d?.receipt) setReceiptSettings(d.receipt);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId, range, customFrom, customTo);
    else setDetail(null);
  }, [selectedId, range, customFrom, customTo, loadDetail]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = rows;
    if (!q) return list;
    return list.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        (q.replace(/\D/g, "") !== "" && r.phone.replace(/\D/g, "").includes(q.replace(/\D/g, ""))),
    );
  }, [rows, query]);

  const selected = rows.find((r) => r.id === selectedId) ?? null;

  // Detail entries in the selected range — the same slice the
  // Download Report file carries, so screen and report tie exact.
  const shownEntries = useMemo(() => {
    if (!detail) return [];
    const bounds = resolveLedgerBounds(range, customFrom, customTo);
    // Oldest first (Dec 22, owner): khata reads top to bottom.
    return detail.entries.filter((e) => inRangeBounds(e.created_at, bounds)).reverse();
  }, [detail, range, customFrom, customTo]);
  const shownDebitCredit = useMemo(
    () =>
      ledgerDebitCreditTotals(
        shownEntries.map((e) => ledgerDebitCredit("supplier", e.amount_paisa)),
      ),
    [shownEntries],
  );

  // Cards follow the focus: one supplier's figures when focused,
  // otherwise the whole ledger's totals for the range.
  const displayTotals = useMemo((): Totals | null => {
    if (!focusId) return totals;
    const r = rows.find((x) => x.id === focusId);
    if (!r) return totals;
    return {
      total_paisa: r.total_paisa,
      purchase_pending_paisa: r.purchase_pending_paisa,
      manual_pending_paisa: r.manual_pending_paisa,
      manual_paid_paisa: r.manual_paid_paisa,
      remaining_balance_paisa: r.remaining_balance_paisa,
    };
  }, [focusId, rows, totals]);

  const rangeLabel = ledgerRangeLabel(range, customFrom, customTo);

  const refresh = async () => {
    await loadList(range, customFrom, customTo);
    if (selectedId) await loadDetail(selectedId, range, customFrom, customTo);
  };

  const addSupplier = async () => {
    setAddError(null);
    if (addName.trim() === "") {
      setAddError("Enter the supplier name.");
      return;
    }
    let openingPaisa: number | null = null;
    if (addOpening.trim() !== "") {
      openingPaisa = rupeesToPaisa(addOpening.trim());
      if (openingPaisa === null || openingPaisa <= 0) {
        setAddError("Opening Balance must be an amount like 50000 or 12500.50");
        return;
      }
    }
    setBusy(true);
    try {
      const res = await apiPost<{ supplier: { id: string; name: string } }>(
        "/api/retail/suppliers",
        {
          name: addName.trim(),
          contactName: addContact.trim() || undefined,
          phone: addPhone.trim() || undefined,
          whatsapp: addWhatsapp.trim() || undefined,
          email: addEmail.trim() || undefined,
          address: addAddress.trim() || undefined,
          city: addCity.trim() || undefined,
          ntn: addNtn.trim() || undefined,
          notes: addNotes.trim() || undefined,
        },
      );
      const created = res.supplier;
      let openingFailed = false;
      if (openingPaisa !== null) {
        await apiPost(`/api/retail/ledgers/suppliers/${created.id}/opening`, {
          amountPaisa: openingPaisa,
          note: "Opening balance",
        }).catch(() => {
          openingFailed = true;
        });
      }
      setAddOpen(false);
      setAddName("");
      setAddContact("");
      setAddPhone("");
      setAddWhatsapp("");
      setAddEmail("");
      setAddAddress("");
      setAddCity("");
      setAddNtn("");
      setAddNotes("");
      setAddOpening("");
      setQuery("");
      setFocusId(null);
      setNotice(
        openingFailed
          ? `“${created.name}” added. The opening balance could not be saved — use Add Opening Balance on their ledger.`
          : `“${created.name}” added to Supplier.`,
      );
      setRange("all-time");
      await loadList("all-time");
      setFocusId(created.id);
      setSelectedId(created.id);
    } catch (e) {
      setAddError(e instanceof Error ? e.message : "The supplier could not be added.");
    } finally {
      setBusy(false);
    }
  };

  // (Dec 3, owner add-on) --- Supplier bill prints ---------------
  const loadGrnSlip = async (
    grnId: string,
  ): Promise<{ shopName: string; shopNameSmall: boolean; grn: GrnSlipGrn; lineInfo: Record<string, GrnSlipLineInfo> } | null> => {
    const res = await fetch(`/api/retail/grns/${grnId}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.grn) return null;
    return {
      // (193) The slip's own shop-name setting, small at the top;
      // unset = the Business Name at the large size.
      shopName: receiptSettings?.shopName ?? tenantName,
      shopNameSmall: receiptSettings?.shopName != null,
      grn: data.grn as GrnSlipGrn,
      lineInfo: (data.line_info ?? {}) as Record<string, GrnSlipLineInfo>,
    };
  };

  /** Print ONE purchase bill's GRN slip (the row's Print button). */
  const printBill = async (grnId: string) => {
    setError(null);
    setPrintingGrnId(grnId);
    try {
      const slip = await loadGrnSlip(grnId);
      if (!slip) {
        setError("That bill could not be loaded for printing.");
        return;
      }
      const html = retailGrnSlipHtml(slip);
      const sentTo = await sendRetailSlipHtmlDirect({ printer: invoicePrinter, html });
        if (sentTo) {
          setNotice(`Bill slip sent to ${sentTo}.`);
        return;
      }
      setNotice("Printer not connected — slip not printed. Connect the printer and try again.");
    } catch {
      setError("That bill could not be loaded for printing. Please check the connection and try again.");
    } finally {
      setPrintingGrnId(null);
    }
  };

  /** All of the supplier's bills on ONE slip (statement slip). */
  const printAllBillsOneSlip = async () => {
    if (!detail) return;
    setError(null);
    const html = retailSupplierLedgerSlipHtml({
      // (193) The slip's own shop-name setting, small at the top;
      // unset = the Business Name at the large size.
      shopName: receiptSettings?.shopName ?? tenantName,
      shopNameSmall: receiptSettings?.shopName != null,
      supplierName: detail.name,
      supplierPhone: detail.phone,
      entries: detail.entries,
      outstandingPaisa: detail.summary.remainingBalancePaisa,
      printedAtIso: new Date().toISOString(),
    });
    const sentTo = await sendRetailSlipHtmlDirect({ printer: invoicePrinter, html });
      if (sentTo) {
        setNotice(`Ledger slip sent to ${sentTo}.`);
      return;
    }
    setNotice("Printer not connected — slip not printed. Connect the printer and try again.");
  };

  /** One click: EVERY bill's individual GRN slip. QZ sends them
   *  one by one; the browser fallback prints one combined
   *  document with a page break per slip. */
  const printAllSlips = async () => {
    if (!detail) return;
    const bills = supplierLedgerBills(detail.entries);
    if (bills.length === 0) return;
    setError(null);
    setPrintingBatch(true);
    try {
      const slips: { shopName: string; grn: GrnSlipGrn; lineInfo: Record<string, GrnSlipLineInfo> }[] = [];
      for (const b of bills) {
        const slip = await loadGrnSlip(b.grnId);
        if (slip) slips.push(slip);
      }
      if (slips.length === 0) {
        setError("The bills could not be loaded for printing.");
        return;
      }
      {
        let sent = 0;
        for (const slip of slips) {
          if (await sendRetailSlipHtmlDirect({ printer: invoicePrinter, html: retailGrnSlipHtml(slip) })) sent += 1;
          else break;
        }
        if (sent === slips.length) {
          setNotice(`${sent} bill slips sent to the printer.`);
          return;
        }
        if (sent > 0) {
          setNotice(
            `${sent} of ${slips.length} slips sent — the printer stopped responding.`,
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

  const generateReport = (format: LedgerReportFormat) => {
    if (format === "csv") {
      downloadCsv(
        ledgerReportFilename("suppliers", range, "csv"),
        buildSupplierLedgerCsv(
          visible.map((r) => ({
            name: r.name,
            phone: r.phone,
            total_paisa: r.total_paisa,
            purchase_pending_paisa: r.purchase_pending_paisa,
            manual_pending_paisa: r.manual_pending_paisa,
            manual_paid_paisa: r.manual_paid_paisa,
            remaining_balance_paisa: r.remaining_balance_paisa,
            status: r.status,
          })),
          rangeLabel,
        ),
      );
      return;
    }
    // PDF/Excel come from the server export of the same table, so
    // the file can never disagree with the screen.
    downloadExportFile(
      "supplier-ledger-list",
      range === "custom"
        ? { range, from: customFrom, to: customTo }
        : { range },
      format,
    );
  };

  /** One supplier's own specific report as a file (CSV/PDF/Excel). */
  const downloadSupplierReport = (id: string, format: LedgerReportFormat) => {
    downloadExportFile(
      "supplier-ledger",
      range === "custom"
        ? { supplier_id: id, range, from: customFrom, to: customTo }
        : { supplier_id: id, range },
      format,
    );
  };

  const printPaymentSlip = async (slip: PaymentSlipInput) => {
    const html = retailPaymentSlipHtml({ ...slip, design: receiptDesign });
    const sentTo = await sendRetailSlipHtmlDirect({ printer: invoicePrinter, html });
      if (sentTo) {
        setNotice(`Payment slip sent to ${sentTo}.`);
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
        bank_balances?: { bank_id: string | null; bank_name: string; channel?: string; balance_paisa: number }[];
      }>(`/api/retail/ledgers/suppliers/${selected.id}/payments`, {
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
      setLastPaymentSlip({
        kind: "supplier_payment",
        slipNo: result.tx_id ? `SPR-${result.tx_id.slice(0, 8).toUpperCase()}` : null,
        shopName: receiptSettings?.shopName ?? tenantName,
        partyName: selected.name,
        partyPhone: detail?.phone ?? null,
        date: new Date().toISOString(),
        amountPaisa: paisa,
        methodLabel: payMethod,
        paidByName,
        bankName: result.bank_name ?? null,
        balanceAfterPaisa: Math.max(
          (detail?.summary.remainingBalancePaisa ?? paisa) - paisa,
          0,
        ),
        note: payNote.trim() || null,
        allocations: result.allocations,
      });
      setNotice(
        bankLine
          ? `Supplier paid — ${selected.name}. ${bankLine.bank_name} (${payMethod === "Card" ? "Card" : "Bank"}) balance is now ${formatPaisa(bankLine.balance_paisa)}. Press Print Receipt for the payment receipt.`
          : `Supplier paid — ${selected.name}. Press Print Receipt for the payment receipt.`,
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
      await apiPost(`/api/retail/ledgers/suppliers/${selected.id}/opening`, {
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

  return (
    <div className="retail-neat retail-fit">
      {/* Supplier Ledger (Dec 15, client feedback): the name
          "Ledger" is prominent in the sidebar, page and report —
          one name, Supplier (never Vendor), A-04 columns below. */}
      <PageHeader
        title="Supplier Ledger"
        subtitle="Click a supplier name — the full ledger opens: Payment, Supplies and Balance. The top amount says plainly how much is to pay the supplier."
        back="sidebar"
        tone="light"
        actions={
          <>
            <button
              type="button"
              className={`${btnGhostCls} whitespace-nowrap`}
              onClick={() => setDesignerOpen(true)}
            >
              Design Receipt
            </button>
            <button
              type="button"
              className={`${btnCls} whitespace-nowrap`}
              onClick={() => {
                setAddError(null);
                setAddOpen(true);
              }}
            >
              + Add Supplier
            </button>
            <PartyImportButton
              kind="supplier-ledger"
              party={selected && selected.is_linked ? { id: selected.id, name: selected.name, phone: selected.phone } : null}
              onImported={() => void refresh()}
            />
            <ReportFormatMenu label="Generate Report" onPick={generateReport} requiredPermissions={["export_data", "report:supplier-ledgers"]} />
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
          {lastPaymentSlip && (
            <button
              type="button"
              onClick={() => void printPaymentSlip(lastPaymentSlip)}
              className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white transition hover:brightness-110"
            >
              Print
            </button>
          )}
          {lastPaymentSlip && (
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

      {/* Premium filter bar (owner Dec 7): the same range pills and
          name/phone search, in the shared bar with a live result
          count — same `range` semantics, no behaviour change. The
          bar also carries this train's Custom Range dates and the
          focused supplier's chip. */}
      <PremiumFilterBar
        title="Filter ledger"
        hasActiveFilters={
          query.trim() !== "" || range !== "all-time" || focusId !== null
        }
        onClear={() => {
          setQuery("");
          setRange("all-time");
          setFocusId(null);
          setSelectedId(null);
        }}
        resultText={`${visible.length} of ${rows.length} suppliers`}
        activeChips={
          focusId
            ? [
                {
                  key: `focus-${focusId}`,
                  label: `Supplier: ${rows.find((r) => r.id === focusId)?.name ?? "selected"}`,
                  onRemove: () => {
                    setFocusId(null);
                    setSelectedId(null);
                  },
                },
              ]
            : undefined
        }
      >
        {/* Owner Dec 15 design set: one aligned row — period pills
            left, search right, no empty grid columns. */}
        <div className="col-span-full flex flex-wrap items-center gap-x-3 gap-y-2">
          <LedgerRangeFilter
            range={range}
            onChange={setRange}
            customFrom={customFrom}
            customTo={customTo}
            onCustomChange={(from, to) => {
              setCustomFrom(from);
              setCustomTo(to);
            }}
          />
          <input
            className={`${inputCls} ml-auto min-w-[210px] max-w-[340px] flex-1 [margin-top:0] [padding-top:0.45rem] [padding-bottom:0.45rem] [font-size:0.875rem]`}
            type="text"
            placeholder="Search suppliers by name or phone"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search suppliers by name or phone"
          />
        </div>
      </PremiumFilterBar>

      <LedgerCards
        figures={[
          { label: "Total", paisa: displayTotals?.total_paisa ?? 0 },
          { label: "Purchase Pending", paisa: displayTotals?.purchase_pending_paisa ?? 0 },
          { label: "Manual Pending", paisa: displayTotals?.manual_pending_paisa ?? 0 },
          { label: "Manual Paid", paisa: displayTotals?.manual_paid_paisa ?? 0 },
          { label: "Remaining Balance", paisa: displayTotals?.remaining_balance_paisa ?? 0, tone: "balance", partyKind: "supplier" },
        ]}
      />

      {/* pb-28: bottom clearance so the last rows scroll clear of
          the fixed Asan avatar (owner Dec 10: avatar overlapped the
          supplier rows). No left gutter (owner Dec 10 ~11:55: space
          on the left of the specific-supplier column looked empty —
          pb-28 alone clears the avatar). self-start on both panels:
          the detail card no longer stretches into a huge empty panel
          beside a long list (and vice versa). */}
      <div className="flex flex-col gap-3 pb-28 lg:flex-row">
        {/* Supplier list */}
        <section className="w-full shrink-0 self-start rounded-2xl border border-line bg-panel p-3 shadow-lg lg:w-[340px]">
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
            <p className="text-base font-extrabold text-ink">Suppliers</p>
            <p className="text-xs font-semibold text-muted">
              Click a name — ledger opens
            </p>
          </div>
          <p className="mt-1 px-1 text-xs text-muted">
            Showing {visible.length} of {rows.length} suppliers · {rangeLabel}
          </p>
          {loading ? (
            <p className="mt-4 text-sm text-muted">Loading Supplier…</p>
          ) : visible.length === 0 ? (
            <p className="mt-4 text-sm text-muted">
              No suppliers found. Suppliers are managed on the Warehouse screen; purchases
              arrive through GRNs.
            </p>
          ) : (
            <ul className="mt-2.5 space-y-1.5">
              {visible.map((r) => (
                <li key={r.id} className="flex items-stretch gap-2">
                  <button
                    type="button"
                    onClick={() => { if (r.is_linked) { setFocusId(r.id); setSelectedId(r.id); } }}
                    disabled={!r.is_linked}
                    title={
                      r.is_linked
                        ? undefined
                        : "Unlinked purchases (free-text GRN) — no supplier record to pay against."
                    }
                    className={`min-w-0 flex-1 rounded-xl border px-3 py-2 text-left transition ${
                      r.id === selectedId
                        ? "border-emerald-500/50 bg-emerald-500/[0.07]"
                        : "border-line hover:bg-raised"
                    } ${r.is_linked ? "" : "opacity-70"}`}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        {/* Full name, wraps — never cut with "…"
                            (owner Dec 10). */}
                        <span className="block break-words text-sm font-semibold leading-snug text-ink">
                          {r.name}
                        </span>
                        <span className="mt-0.5 block break-words text-xs text-muted">
                          {r.phone || "No phone"} ·{" "}
                          <LedgerBalancePlain kind="supplier" balancePaisa={r.remaining_balance_paisa} short />
                        </span>
                      </span>
                      <StatusPill status={r.status} />
                    </span>
                  </button>
                  {/* (Dec 7, owner order) Every specific supplier has
                      their own Report shortcut — one tap downloads
                      that supplier's own report for the range.
                      Hidden without the download tick (Dec 22). */}
                  {canDownloadReport && (
                  <button
                    type="button"
                    disabled={!r.is_linked}
                    title={
                      r.is_linked
                        ? `Download ${r.name}'s report (${rangeLabel})`
                        : "Unlinked purchases have no supplier report."
                    }
                    onClick={() => downloadSupplierReport(r.id, "csv")}
                    className="shrink-0 self-center rounded-lg border-2 border-ink/25 px-3 py-2 text-xs font-extrabold text-ink shadow-sm transition hover:bg-raised disabled:opacity-50"
                  >
                    Report
                  </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Detail */}
        <section className="min-w-0 flex-1 self-start rounded-2xl border border-line bg-panel p-3 shadow-lg">
          {!selected ? (
            <div>
              <div className="flex flex-wrap items-baseline justify-between gap-2 px-1 pb-2">
                <p className="text-sm font-bold text-ink">Top outstanding</p>
                <p className="text-xs text-muted">
                  Select a supplier — full ledger opens here
                </p>
              </div>
              {rows.filter((r) => r.remaining_balance_paisa > 0).length === 0 ? (
                <p className="rounded-xl border border-dashed border-line2 bg-inset/30 px-4 py-5 text-center text-sm text-muted">
                  No supplier balance outstanding.
                </p>
              ) : (
                <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
                  {[...rows]
                    .filter((r) => r.remaining_balance_paisa > 0)
                    .sort((a, b) => b.remaining_balance_paisa - a.remaining_balance_paisa)
                    .slice(0, 6)
                    .map((r) => (
                      <li key={r.id}>
                        <button
                          type="button"
                          disabled={!r.is_linked}
                          onClick={() => { if (r.is_linked) { setFocusId(r.id); setSelectedId(r.id); } }}
                          className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition hover:bg-raised disabled:opacity-70"
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-semibold text-ink">{r.name}</span>
                            <span className="block text-xs text-muted">{r.phone || "No phone"}</span>
                          </span>
                          <span className="shrink-0 text-sm">
                            <LedgerBalancePlain kind="supplier" balancePaisa={r.remaining_balance_paisa} short />
                          </span>
                        </button>
                      </li>
                    ))}
                </ul>
              )}
            </div>
          ) : detailLoading || !detail ? (
            <p className="text-sm text-muted">Loading Supplier…</p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-ink">{detail.name}</h2>
                  <p className="text-sm text-muted">
                    {[detail.phone, detail.contact_name, detail.email, detail.address]
                      .filter(Boolean)
                      .join(" · ") || "No profile details on file."}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2 min-[1100px]:grid-cols-3">
                  <button
                    type="button"
                    className="min-h-11 whitespace-nowrap rounded-xl bg-emerald-600 px-5 py-3 text-base font-extrabold text-white shadow-md ring-1 ring-inset ring-white/20 transition hover:bg-emerald-500 disabled:opacity-50"
                    disabled={detail.summary.remainingBalancePaisa <= 0}
                    onClick={() => { setPayDate(todayPkt()); setPayOpen(true); }}
                  >
                    Pay Supplier
                  </button>
                  {/* (Dec 7, owner order) This supplier's own report
                      as a file — CSV, PDF or Excel, for the range. */}
                  <ReportFormatMenu
                    requiredPermissions={["export_data", "report:supplier-ledgers"]}
                    label="Download Report"
                    onPick={(f) => downloadSupplierReport(selected.id, f)}
                  />
                  <button
                    type="button"
                    className={`${btnGhostCls} whitespace-nowrap`}
                    disabled={supplierLedgerBills(detail.entries).length === 0}
                    onClick={() => void printAllBillsOneSlip()}
                  >
                    Print All Bills (One Slip)
                  </button>
                  <button
                    type="button"
                    className={`${btnGhostCls} whitespace-nowrap`}
                    disabled={printingBatch || supplierLedgerBills(detail.entries).length === 0}
                    onClick={() => void printAllSlips()}
                  >
                    {printingBatch ? "Printing…" : "Print All Slips"}
                  </button>
                  <button
                    type="button"
                    className={`${btnGhostCls} whitespace-nowrap`}
                    onClick={() => setOpeningOpen(true)}
                  >
                    Add Opening Balance
                  </button>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="col-span-2 lg:col-span-1">
                  <p className="text-xs font-semibold uppercase tracking-wide text-faint">
                    Balance
                  </p>
                  <p className="mt-1 text-xl leading-snug">
                    <LedgerBalancePlain kind="supplier" balancePaisa={detail.summary.remainingBalancePaisa} />
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-faint">
                    Total Debit ({LEDGER_RANGE_LABELS[range]})
                  </p>
                  <p className="mt-1 text-lg">
                    <LedgerDebitCreditAmount side="debit" paisa={shownDebitCredit.debit_paisa} bold />
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-faint">
                    Total Credit ({LEDGER_RANGE_LABELS[range]})
                  </p>
                  <p className="mt-1 text-lg">
                    <LedgerDebitCreditAmount side="credit" paisa={shownDebitCredit.credit_paisa} bold />
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-faint">
                    Entries
                  </p>
                  <p className="tnum mt-1 text-lg font-extrabold text-ink">
                    {shownEntries.length}
                  </p>
                </div>
              </div>

              {shownEntries.length === 0 ? (
                <p className="mt-4 text-sm text-muted">
                  No ledger entries in {rangeLabel} — purchases, returns, openings and
                  payments for this supplier will show here.
                </p>
              ) : (
                <>
                <div className={`${tableWrapCls} mt-3 max-h-[520px] overflow-y-auto`}>
                  <table className="w-full text-[13px]">
                    <thead className={`${reportTheadCls} sticky top-0 z-10`}>
                      <tr>
                        <th className={reportThCls}>Date</th>
                        <th className={reportThCls}>Type</th>
                        <th className={reportThCls}>Pay Mode</th>
                        <th className={reportThCls}>Ref #</th>
                        <th className={reportThCls}>Description</th>
                        <th className={reportThNumCls}>Debit</th>
                        <th className={reportThNumCls}>Credit</th>
                        <th className={reportThNumCls}>Balance (To Pay)</th>
                        <th className={reportThCls}>Print</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownEntries.map((e) => {
                        const dc = ledgerDebitCredit("supplier", e.amount_paisa);
                        const typeLabel = plainLedgerEntryLabel(
                          e.kind,
                          e.note,
                          e.kind === "purchase"
                            ? "Purchase"
                            : e.kind === "payment"
                              ? "Payment"
                              : e.kind === "return"
                                ? "Purchase Return"
                                : e.label,
                        );
                        return (
                        <tr key={e.id} className={trCls}>
                          <td className={`${tdCls} whitespace-nowrap py-2`} title={fmtDateTime(e.created_at)}>{new Date(e.created_at).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}</td>
                          <td className={`${tdCls} whitespace-nowrap py-2.5 font-semibold text-ink`}>{typeLabel}</td>
                          <td className={`${tdCls} whitespace-nowrap py-2.5`}>
                            {e.kind === "payment" ? (
                              <PaymentMethodBadge method={e.payment_method} bankName={e.bank_name} />
                            ) : e.kind === "purchase" ? (
                              <span className="font-semibold text-amber-600">Credit</span>
                            ) : (
                              <span className="text-faint">—</span>
                            )}
                          </td>
                          <td className={`${tdCls} max-w-[76px] truncate py-2`} title={e.ref ? stripLedgerUuids(e.ref) || undefined : undefined}>{e.ref ? stripLedgerUuids(e.ref) || "—" : "—"}</td>
                          <td className={`${tdCls} max-w-[130px] truncate py-2`} title={plainLedgerEntryDescription({ partyKind: "supplier", kind: e.kind, amountPaisa: e.amount_paisa, note: e.note }) || undefined}>{plainLedgerEntryDescription({ partyKind: "supplier", kind: e.kind, amountPaisa: e.amount_paisa, note: e.note }) || "—"}</td>
                          <td className={`${tdNumCls} whitespace-nowrap py-2.5`}>
                            <LedgerDebitCreditAmount side="debit" paisa={dc.debit_paisa} />
                            {e.kind === "payment" ? <CashFlowBadge direction={isCashMethod(e.payment_method) ? "out" : null} /> : null}
                          </td>
                          <td className={`${tdNumCls} py-2.5`}>
                            <LedgerDebitCreditAmount side="credit" paisa={dc.credit_paisa} />
                          </td>
                          <td className={`${tdNumCls} py-2.5`}>
                            <LedgerBalanceAmount kind="supplier" balancePaisa={e.balance_after_paisa} />
                          </td>
                          <td className={`${tdCls} whitespace-nowrap py-2.5`}>
                            {e.kind === "purchase" && e.grn_id ? (
                              <button
                                type="button"
                                className="rounded-lg border-2 border-ink/25 px-2.5 py-1 text-xs font-extrabold text-ink transition hover:bg-raised disabled:opacity-50"
                                disabled={printingGrnId === e.grn_id}
                                onClick={() => void printBill(e.grn_id as string)}
                                aria-label="Print this bill"
                              >
                                {printingGrnId === e.grn_id ? "…" : "Print"}
                              </button>
                            ) : e.kind === "payment" && e.tx_id ? (
                              <span className="flex gap-1.5">
                              <button
                                type="button"
                                className="rounded-lg border-2 border-ink/25 px-2.5 py-1 text-xs font-extrabold text-ink transition hover:bg-raised"
                                onClick={() => void printPaymentSlip({
                                  kind: "supplier_payment",
                                  slipNo: e.tx_id ? `SPR-${e.tx_id.slice(0, 8).toUpperCase()}` : null,
                                  shopName: receiptSettings?.shopName ?? tenantName,
                                  partyName: detail.name,
                                  partyPhone: detail.phone,
                                  date: e.created_at,
                                  amountPaisa: Math.abs(e.amount_paisa),
                                  methodLabel: paymentMethodWord(e.payment_method),
                                  bankName: e.bank_name ?? null,
                                  balanceAfterPaisa: e.balance_after_paisa,
                                  note: e.note,
                                })}
                                aria-label="Print payment receipt"
                              >
                                Print
                              </button>
                              <button
                                type="button"
                                className="rounded-lg border-2 border-red-500/40 px-2.5 py-1 text-xs font-extrabold text-red-500 transition hover:bg-raised disabled:opacity-50"
                                disabled={busy}
                                onClick={() => {
                                  if (
                                    !window.confirm(
                                      "Delete this payment? The supplier balance and bank/cash will go back exactly.",
                                    )
                                  )
                                    return;
                                  setBusy(true);
                                  apiDelete(
                                    `/api/retail/ledgers/suppliers/${detail.id}/payments?txId=${e.tx_id}`,
                                  )
                                    .then(async () => {
                                      setNotice("Payment deleted — balances restored.");
                                      await refresh();
                                    })
                                    .catch((err) =>
                                      setError(
                                        err instanceof Error
                                          ? err.message
                                          : "The payment could not be deleted.",
                                      ),
                                    )
                                    .finally(() => setBusy(false));
                                }}
                                aria-label="Delete this payment"
                              >
                                Delete
                              </button>
                              </span>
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
                        <td className={`${tdCls} py-2.5`} colSpan={5}>Total ({rangeLabel})</td>
                        <td className={`${tdNumCls} py-2.5`}>
                          <LedgerDebitCreditAmount side="debit" paisa={shownDebitCredit.debit_paisa} bold />
                        </td>
                        <td className={`${tdNumCls} py-2.5`}>
                          <LedgerDebitCreditAmount side="credit" paisa={shownDebitCredit.credit_paisa} bold />
                        </td>
                        <td className={`${tdNumCls} py-2.5`}>
                          <LedgerBalanceAmount kind="supplier"
                            balancePaisa={shownEntries[shownEntries.length - 1]?.balance_after_paisa ?? detail.summary.remainingBalancePaisa}
                          />
                        </td>
                        <td className={`${tdCls} py-2.5`} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
                <LedgerReadingKey kind="supplier" />
                </>
              )}
              <p className="mt-2 text-xs text-muted">
                Purchases come from received GRNs; returns count only once sent.
              </p>
            </>
          )}
        </section>
      </div>

      </div>

      {/* Add Supplier dialog (Dec 9, owner order) */}
      {addOpen && (
        <Modal>
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay" role="dialog" aria-modal="true" aria-label="Add supplier">
            <div
              className="w-full max-w-2xl rounded-2xl border border-line bg-panel p-5 shadow-2xl"
              onKeyDown={(e) => handleEnterToNextField(e, () => void addSupplier())}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-ink">Add Supplier</h2>
                <DialogCloseButton
                  onClose={() => {
                    if (!busy) setAddOpen(false);
                  }}
                  label="Close add supplier"
                />
              </div>
              <p className="mt-1 text-sm text-muted">
                The new supplier appears in this ledger right away.
              </p>
              {addError && (
                <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                  {addError}
                </p>
              )}
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="block text-sm text-muted sm:col-span-2">
                  Supplier Name *
                  <input className={inputCls} type="text" autoFocus placeholder="e.g. Ali Traders" value={addName} onChange={(e) => setAddName(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  Contact Person (optional)
                  <input className={inputCls} type="text" placeholder="Optional" value={addContact} onChange={(e) => setAddContact(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  Phone (optional)
                  <input className={inputCls} type="text" inputMode="tel" placeholder="Optional" value={addPhone} onChange={(e) => setAddPhone(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  WhatsApp (optional)
                  <input className={inputCls} type="text" inputMode="tel" placeholder="Optional" value={addWhatsapp} onChange={(e) => setAddWhatsapp(e.target.value)} />
                </label>
                <label className="block text-sm text-muted sm:col-span-2">
                  Address (optional)
                  <input className={inputCls} type="text" placeholder="Optional" value={addAddress} onChange={(e) => setAddAddress(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  City (optional)
                  <input className={inputCls} type="text" placeholder="Optional" value={addCity} onChange={(e) => setAddCity(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  NTN (optional)
                  <input className={inputCls} type="text" placeholder="Optional" value={addNtn} onChange={(e) => setAddNtn(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  Opening Balance (Rs, optional) — amount you already owe
                  <input className={inputCls} type="text" inputMode="decimal" placeholder="Optional" value={addOpening} onChange={(e) => setAddOpening(e.target.value)} />
                </label>
                <label className="block text-sm text-muted">
                  Note (optional)
                  <input className={inputCls} type="text" placeholder="Optional" value={addNotes} onChange={(e) => setAddNotes(e.target.value)} />
                </label>
              </div>
              <div className="mt-5 flex gap-2">
                <button type="button" className={`${btnCls} flex-1`} disabled={busy} onClick={() => void addSupplier()}>
                  {busy ? "Adding…" : "Add Supplier"}
                </button>
                <button type="button" className={btnGhostCls} onClick={() => setAddOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {payOpen && selected && (
        <Modal>
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay" role="dialog" aria-modal="true" aria-label="Pay Supplier">
            <div
              className="w-full max-w-md rounded-2xl border border-line bg-panel p-5 shadow-2xl"
              onKeyDown={(e) => handleEnterToNextField(e, () => void recordPayment())}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-ink">Pay Supplier</h2>
                <DialogCloseButton
                  onClose={() => {
                    if (!busy) setPayOpen(false);
                  }}
                  label="Close record payment"
                />
              </div>
              <p className="mt-1 text-sm text-muted">
                {selected.name} — payable {formatPaisa(selected.remaining_balance_paisa)}
              </p>
              {/* (Dec 10, owner) Small hint line: where each source's
                  money leaves from. */}
              <p className="mt-1 text-xs leading-relaxed text-muted">
                Cash leaves the drawer, Bank Transfer leaves the bank, Card leaves the Card Bank.
              </p>
              {(detail?.outstanding_purchases ?? []).length > 0 && (
                <div className="mt-3 rounded-xl border border-line bg-raised/40 p-3 text-xs">
                  <p className="font-bold text-ink">Outstanding purchases (oldest paid first)</p>
                  {(detail?.outstanding_purchases ?? []).map((p) => (
                    <div key={`${p.ref}-${p.date}`} className="mt-1.5 flex flex-wrap justify-between gap-x-3 text-muted">
                      <span className="font-semibold text-ink">{p.ref} · {p.date}</span>
                      <span>Total {formatPaisa(p.total_paisa)} · Paid {formatPaisa(p.paid_paisa)} · <strong className="text-red-500">Balance {formatPaisa(p.remaining_paisa)}</strong></span>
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
                <select
                  className={inputCls}
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value)}
                >
                  <option>Cash</option>
                  <option>Card</option>
                  <option>Bank Transfer</option>
                  <option>Cheque</option>
                </select>
              </label>
              {(payMethod === "Bank Transfer" || payMethod === "Cheque") && (
                <label className="mt-3 block text-sm text-muted">
                  Bank (money leaves this bank)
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
                  {banks.length === 0 && (
                    <span className="mt-1 block text-xs text-muted">
                      No bank account yet — add one in Settings, or the payment
                      stays unassigned.
                    </span>
                  )}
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
                <button
                  type="button"
                  className={`${btnCls} flex-1`}
                  disabled={busy}
                  onClick={() => void recordPayment()}
                >
                  Pay Supplier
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
                Seed an amount {selected.name} is already owed before this ledger.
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
                <button
                  type="button"
                  className={`${btnCls} flex-1`}
                  disabled={busy}
                  onClick={() => void recordOpening()}
                >
                  Add Opening Balance
                </button>
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() => setOpeningOpen(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}
      {designerOpen && (
        <ReceiptDesignerModal
          kind="supplier_payment"
          shopName={receiptSettings?.shopName ?? tenantName}
          initialDesign={receiptDesign}
          onClose={() => setDesignerOpen(false)}
          onSaved={(d) => {
            setReceiptDesign(d);
            setNotice("Supplier Payment Receipt design saved — every print will use it.");
          }}
        />
      )}
    </div>
  );
}
