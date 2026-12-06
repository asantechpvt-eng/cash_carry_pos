"use client";

// Receipt & Invoice Studio (027) — the receipt's whole design surface
// in one place: currency/rounding, paper (58 / 80 / 112 / A4), logo
// with size + alignment, header/footer text, and the opt-in extras
// (amount in words, menu QR, token number). The right-hand pane is a
// LIVE PREVIEW: the real ReceiptView rendering a realistic sample
// order from the form's current state, so what the owner sees here is
// what the till will print — before anything is saved. Every studio
// element defaults to the pre-027 receipt (see the migration): a
// tenant who never opens this page keeps the receipt they already
// have, unchanged.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import QRCode from "qrcode";
import {
  apiDelete,
  apiGet,
  apiPut,
  apiUpload,
  type ReceiptData,
  type TenantSettingsRow,
} from "@/lib/client";
import { amountInWords } from "@/lib/amount-words";
import {
  Card,
  ErrorBox,
  Field,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  inputCls,
  selectCls,
} from "../../components/ui";
import ReceiptView from "../../components/ReceiptView";

const PAPERS = [
  { value: "58", label: "58 mm — compact handheld" },
  { value: "80", label: "80 mm — standard thermal" },
  { value: "112", label: "112 mm — wide counter" },
  { value: "a4", label: "A4 — office invoice" },
] as const;

/** The sample order's grand total (Rs 1,825.20) — the figures below
 *  are internally consistent (lines = subtotal; subtotal − discount
 *  + tax = total) so the preview reads like a real receipt. */
const SAMPLE_TOTAL_PAISA = 182520;

/** One branch row from GET /api/branches (ordered by name). The
 *  preview shows the tenant's REAL first branch — the same branch
 *  convention the till boots on — never an invented identity. */
type BranchShape = {
  name: string;
  address: string | null;
  phone: string | null;
};

function sampleReceipt(args: {
  tenantName: string;
  branch: BranchShape | null;
  form: {
    currencySymbol: string;
    receiptHeader: string;
    receiptFooter: string;
    receiptShowTaxBreakdown: boolean;
    receiptLanguage: string;
    receiptPaper: string;
    logoWidthPx: number;
    logoAlign: string;
    logoBorder: boolean;
    showAmountWords: boolean;
    showMenuQr: boolean;
    showToken: boolean;
  };
  logoUrl: string | null;
  menuQrSvg: string | null;
}): ReceiptData {
  const { form } = args;
  const now = new Date().toISOString();
  return {
    tenant_name: args.tenantName,
    // The branch identity is REAL: the tenant's own first branch.
    // When the branch has no address/phone on file, the preview
    // shows a neutral placeholder — never a real-looking street,
    // city or phone number that could be mistaken for the
    // restaurant's own details (the pre-fix sample did exactly
    // that and alarmed the owner).
    branch_name: args.branch?.name ?? "Your Branch",
    branch_address: args.branch?.address ?? "Your branch address",
    branch_phone: args.branch?.phone ?? "Your branch phone",
    header: form.receiptHeader || null,
    footer: form.receiptFooter || null,
    currency_symbol: form.currencySymbol || "Rs",
    paper_width_mm: form.receiptPaper === "58" ? 58 : 80,
    paper: form.receiptPaper,
    receipt_language: form.receiptLanguage,
    show_tax_breakdown: form.receiptShowTaxBreakdown,
    logo: args.logoUrl
      ? {
          url: args.logoUrl,
          width_px: form.logoWidthPx,
          align: form.logoAlign,
          border: form.logoBorder,
        }
      : null,
    amount_words: form.showAmountWords
      ? amountInWords(SAMPLE_TOTAL_PAISA)
      : null,
    show_token: form.showToken,
    token_no: 42,
    menu_qr_svg: form.showMenuQr ? args.menuQrSvg : null,
    order_number: 128,
    trading_day: now.slice(0, 10),
    type: "dine_in",
    table_name: "T12",
    status: "paid",
    status_label: "PAID",
    cashier_name: "Admin",
    waiter_name: null,
    created_at: now,
    paid_at: now,
    lines: [
      { name: "Chicken Burger", name_ur: null, variant: null, addons: [], qty: 2, unit_price_paisa: 45000, line_discount_paisa: 0, line_total_paisa: 90000, tax_rate_percent: "16", tax_paisa: 0, kot_round: 1 },
      { name: "French Fries (Large)", name_ur: null, variant: null, addons: [], qty: 1, unit_price_paisa: 22000, line_discount_paisa: 0, line_total_paisa: 22000, tax_rate_percent: "16", tax_paisa: 0, kot_round: 1 },
      { name: "Cold Drink", name_ur: null, variant: null, addons: [], qty: 2, unit_price_paisa: 12000, line_discount_paisa: 0, line_total_paisa: 24000, tax_rate_percent: "5", tax_paisa: 0, kot_round: 1 },
      { name: "Club Sandwich", name_ur: null, variant: null, addons: [], qty: 1, unit_price_paisa: 38000, line_discount_paisa: 0, line_total_paisa: 38000, tax_rate_percent: "16", tax_paisa: 0, kot_round: 1 },
    ],
    subtotal_paisa: 174000,
    discount: { name: null, reason: null, amount_paisa: 5000 },
    service_charges: [],
    tax_breakdown: form.receiptShowTaxBreakdown
      ? [{ rate_percent: 16, taxable_paisa: 84500, tax_paisa: 13520 }]
      : null,
    tax_total_paisa: 13520,
    grand_total_paisa: SAMPLE_TOTAL_PAISA,
    delivery_fee_paisa: 0,
    delivery_address: null,
    customer: null,
    payments: [
      { method: "Cash", type: "cash", amount_paisa: 100000, tendered_paisa: 200000, change_paisa: 17480 },
      { method: "Card", type: "card", amount_paisa: 82520, tendered_paisa: 82520, change_paisa: 0 },
    ],
    change_paisa: 17480,
    fbr: null,
  };
}

interface MeShape {
  tenant?: { name?: string; slug?: string };
  features?: Record<string, boolean>;
}

export default function ReceiptManager() {
  const [form, setForm] = useState({
    currencyCode: "PKR",
    currencySymbol: "Rs",
    roundingRule: "none",
    receiptHeader: "",
    receiptFooter: "",
    receiptShowTaxBreakdown: true,
    receiptShowQr: false,
    receiptPaperWidthMm: "80",
    receiptLanguage: "english",
    deliveryFee: "0",
    riderFee: "0",
    receiptPaper: "80",
    logoWidthPx: 120,
    logoAlign: "center",
    logoBorder: false,
    showAmountWords: false,
    showMenuQr: false,
    showToken: false,
  });
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [me, setMe] = useState<MeShape | null>(null);
  const [branch, setBranch] = useState<BranchShape | null>(null);
  const [menuQrSvg, setMenuQrSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [data, meData, branchData] = await Promise.all([
        apiGet<{ settings: TenantSettingsRow }>("/api/settings/general"),
        apiGet<MeShape>("/api/me").catch(() => null),
        apiGet<{ branches: BranchShape[] }>("/api/branches").catch(() => null),
      ]);
      // First branch by name — the same branches[0] the till and
      // KDS boot on; exact for single-branch tenants.
      if (branchData?.branches?.length) setBranch(branchData.branches[0]);
      const s = data.settings;
      setForm({
        currencyCode: s.currency_code,
        currencySymbol: s.currency_symbol,
        roundingRule: s.rounding_rule,
        receiptHeader: s.receipt_header ?? "",
        receiptFooter: s.receipt_footer ?? "",
        receiptShowTaxBreakdown: s.receipt_show_tax_breakdown,
        receiptShowQr: s.receipt_show_qr,
        receiptPaperWidthMm: String(s.receipt_paper_width_mm),
        receiptLanguage: s.receipt_language ?? "english",
        deliveryFee: (s.delivery_fee_paisa / 100).toFixed(2),
        riderFee: (s.rider_fee_paisa / 100).toFixed(2),
        receiptPaper:
          s.receipt_paper ??
          (s.receipt_paper_width_mm === 58 ? "58" : "80"),
        logoWidthPx: s.receipt_logo_width_px ?? 120,
        logoAlign: s.receipt_logo_align ?? "center",
        logoBorder: s.receipt_logo_border ?? false,
        showAmountWords: s.receipt_show_amount_words ?? false,
        showMenuQr: s.receipt_show_menu_qr ?? false,
        showToken: s.receipt_show_token ?? false,
      });
      setLogoUrl(s.receipt_logo_url ?? null);
      if (meData) setMe(meData);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // The preview's menu QR — generated locally in the browser, the
  // same way the server generates it for a real receipt.
  const storefrontOn = me?.features?.online_store !== false;
  const storefrontUrl =
    me?.tenant?.slug && typeof window !== "undefined"
      ? `${window.location.origin}/store/${me.tenant.slug}`
      : null;
  useEffect(() => {
    let live = true;
    if (form.showMenuQr && storefrontOn && storefrontUrl) {
      QRCode.toString(storefrontUrl, { type: "svg", margin: 1, width: 120 })
        .then((svg) => { if (live) setMenuQrSvg(svg); })
        .catch(() => { if (live) setMenuQrSvg(null); });
    } else {
      setMenuQrSvg(null);
    }
    return () => { live = false; };
  }, [form.showMenuQr, storefrontOn, storefrontUrl]);

  const preview = useMemo(
    () =>
      sampleReceipt({
        tenantName: me?.tenant?.name ?? "Your Restaurant",
        branch,
        form: {
          currencySymbol: form.currencySymbol,
          receiptHeader: form.receiptHeader,
          receiptFooter: form.receiptFooter,
          receiptShowTaxBreakdown: form.receiptShowTaxBreakdown,
          receiptLanguage: form.receiptLanguage,
          receiptPaper: form.receiptPaper,
          logoWidthPx: form.logoWidthPx,
          logoAlign: form.logoAlign,
          logoBorder: form.logoBorder,
          showAmountWords: form.showAmountWords,
          showMenuQr: form.showMenuQr,
          showToken: form.showToken,
        },
        logoUrl,
        menuQrSvg,
      }),
    [form, logoUrl, menuQrSvg, me, branch],
  );

  async function onLogoPick(file: File) {
    setLogoBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await apiUpload<{ logo_url: string }>(
        "/api/settings/receipt/logo",
        fd,
      );
      setLogoUrl(res.logo_url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Logo upload failed");
    } finally {
      setLogoBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function onLogoRemove() {
    setLogoBusy(true);
    setError(null);
    try {
      await apiDelete("/api/settings/receipt/logo");
      setLogoUrl(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Logo remove failed");
    } finally {
      setLogoBusy(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await apiPut("/api/settings/general", {
        ...form,
        receiptPaperWidthMm: parseInt(form.receiptPaperWidthMm, 10),
        receiptLogoWidthPx: form.logoWidthPx,
      });
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,470px)]">
      <Card title="Receipt & Invoice Studio">
        <form onSubmit={onSubmit} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Currency code">
              <input value={form.currencyCode} onChange={(e) => set("currencyCode", e.target.value)} className={inputCls} />
            </Field>
            <Field label="Currency symbol">
              <input value={form.currencySymbol} onChange={(e) => set("currencySymbol", e.target.value)} className={inputCls} />
            </Field>
            <Field label="Rounding rule" hint="Applied once, by the billing engine, to the final total.">
              <select value={form.roundingRule} onChange={(e) => set("roundingRule", e.target.value)} className={selectCls}>
                <option value="none">No rounding</option>
                <option value="nearest_rupee">Nearest rupee</option>
                <option value="nearest_5">Nearest Rs 5</option>
                <option value="nearest_10">Nearest Rs 10</option>
              </select>
            </Field>
          </div>

          <div className="grid gap-4 border-t border-line pt-4 sm:grid-cols-3">
            <Field label="Receipt paper" hint="The customer receipt only — kitchen slips (KOT, pre-bill, session) always print on the 80 mm slip width below.">
              <select value={form.receiptPaper} onChange={(e) => set("receiptPaper", e.target.value)} className={selectCls}>
                {PAPERS.map((p) => (
                  <option key={p.value} value={p.value}>{p.label}</option>
                ))}
              </select>
            </Field>
            <Field label="Slip paper width (KOT / pre-bill)" hint="Kitchen and session slips keep this width whatever the receipt paper is.">
              <select value={form.receiptPaperWidthMm} onChange={(e) => set("receiptPaperWidthMm", e.target.value)} className={selectCls}>
                <option value="80">80 mm</option>
                <option value="58">58 mm</option>
              </select>
            </Field>
            <Field label="Receipt language" hint="The language item names print in on receipts. Urdu names are set per item in Menu → Items; an item without one always prints in English.">
              <select value={form.receiptLanguage} onChange={(e) => set("receiptLanguage", e.target.value)} className={selectCls}>
                <option value="english">English</option>
                <option value="urdu">Urdu</option>
                <option value="both">English + Urdu</option>
              </select>
            </Field>
            <label className="flex items-center gap-2 pt-6 text-sm">
              <input type="checkbox" checked={form.receiptShowTaxBreakdown} onChange={(e) => set("receiptShowTaxBreakdown", e.target.checked)} />
              Show tax breakdown on receipt
            </label>
            <label className="flex items-center gap-2 pt-6 text-sm">
              <input type="checkbox" checked={form.receiptShowQr} onChange={(e) => set("receiptShowQr", e.target.checked)} />
              Show QR on receipt (FBR, Phase 9)
            </label>
          </div>

          <div className="space-y-4 border-t border-line pt-4">
            <h3 className="text-sm font-semibold tracking-tight text-ink">Branding</h3>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex h-20 w-32 items-center justify-center overflow-hidden rounded-xl border border-line bg-white p-1.5">
                {logoUrl ? (
                  <img src={logoUrl} alt="Receipt logo" className="max-h-full max-w-full object-contain" />
                ) : (
                  <span className="text-xs text-neutral-500">No logo</span>
                )}
              </div>
              <div className="space-y-2">
                <div className="flex gap-2">
                  <button type="button" disabled={logoBusy} onClick={() => fileRef.current?.click()} className={btnGhostCls}>
                    {logoUrl ? "Replace logo" : "Upload logo"}
                  </button>
                  {logoUrl && (
                    <button type="button" disabled={logoBusy} onClick={() => void onLogoRemove()} className={btnDangerCls}>
                      Remove
                    </button>
                  )}
                </div>
                <p className="text-xs text-muted">
                  JPG, PNG or WebP, up to 2 MB. The logo applies as soon as it uploads.
                </p>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void onLogoPick(f);
                  }}
                />
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={`Logo width — ${form.logoWidthPx} px`}>
                <input
                  type="range"
                  min={60}
                  max={200}
                  step={4}
                  value={form.logoWidthPx}
                  onChange={(e) => set("logoWidthPx", parseInt(e.target.value, 10))}
                  className="mt-2 w-full"
                />
              </Field>
              <Field label="Logo alignment">
                <div className="mt-1 flex overflow-hidden rounded-xl border border-line">
                  {(["left", "center", "right"] as const).map((a) => (
                    <button
                      key={a}
                      type="button"
                      onClick={() => set("logoAlign", a)}
                      className={`flex-1 px-3 py-2.5 text-sm capitalize transition ${
                        form.logoAlign === a
                          ? "bg-emerald-500 font-semibold text-white"
                          : "bg-inset text-ink2 hover:bg-raised"
                      }`}
                    >
                      {a}
                    </button>
                  ))}
                </div>
              </Field>
              <label className="flex items-center gap-2 pt-6 text-sm">
                <input type="checkbox" checked={form.logoBorder} onChange={(e) => set("logoBorder", e.target.checked)} />
                Border around logo
              </label>
            </div>
            <Field label="Receipt header" hint="Printed at the top of every receipt (e.g. a tagline like “Fresh · Hot · Fast”).">
              <textarea value={form.receiptHeader} onChange={(e) => set("receiptHeader", e.target.value)} rows={2} className={inputCls} />
            </Field>
            <Field label="Receipt footer" hint="Printed at the bottom (e.g. Thank you / Wi-Fi password).">
              <textarea value={form.receiptFooter} onChange={(e) => set("receiptFooter", e.target.value)} rows={2} className={inputCls} />
            </Field>
          </div>

          <div className="space-y-2.5 border-t border-line pt-4">
            <h3 className="text-sm font-semibold tracking-tight text-ink">On the receipt</h3>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={form.showAmountWords} onChange={(e) => set("showAmountWords", e.target.checked)} />
              <span>
                Amount in words
                <span className="block text-xs text-muted">The grand total spelled out (“RUPEES ONE THOUSAND … ONLY”) under the total.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={form.showToken} onChange={(e) => set("showToken", e.target.checked)} />
              <span>
                Token number
                <span className="block text-xs text-muted">The day’s counter-pickup token, printed large at the foot of the receipt. The same number shows on the kitchen board and the takeaway board.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={form.showMenuQr} onChange={(e) => set("showMenuQr", e.target.checked)} />
              <span>
                Menu QR code
                <span className="block text-xs text-muted">
                  A QR for your online menu at the foot of the receipt.
                  {!storefrontOn && " It prints only while the Online Store feature is switched on for this restaurant."}
                </span>
              </span>
            </label>
          </div>

          <div className="grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
            <Field label="Delivery fee charged to customer (Rs)" hint="Added to every delivery order by the billing engine, untaxed. Set 0 for free delivery.">
              <input type="number" min="0" step="0.01" value={form.deliveryFee} onChange={(e) => set("deliveryFee", e.target.value)} className={inputCls} />
            </Field>
            <Field label="Rider fee per delivered order (Rs)" hint="What the rider earns per delivery — offset against the COD cash they hand in at settlement.">
              <input type="number" min="0" step="0.01" value={form.riderFee} onChange={(e) => set("riderFee", e.target.value)} className={inputCls} />
            </Field>
          </div>

          <div className="flex items-center gap-3">
            <button type="submit" disabled={busy} className={btnCls}>Save settings</button>
            {saved && <span className="text-sm text-emerald-300">Saved.</span>}
          </div>
          <ErrorBox error={error} />
        </form>
      </Card>

      <section className="panel-sheen rounded-2xl border border-line bg-panel shadow-lg xl:sticky xl:top-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3.5">
          <h2 className="text-base font-semibold tracking-tight text-ink">
            Live preview
          </h2>
          <div className="flex gap-1">
            {PAPERS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => set("receiptPaper", p.value)}
                className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                  form.receiptPaper === p.value
                    ? "bg-emerald-500 text-white"
                    : "bg-inset text-ink2 ring-1 ring-inset ring-line hover:bg-raised"
                }`}
              >
                {p.value === "a4" ? "A4" : `${p.value}mm`}
              </button>
            ))}
          </div>
        </div>
        <div className="max-h-[calc(100vh-10rem)] overflow-y-auto bg-inset/40">
          <ReceiptView receipt={preview} onNewSale={() => undefined} />
        </div>
        <p className="border-t border-line px-5 py-3 text-xs text-muted">
          A sample order (Rs 1,825.20) rendered by the real receipt —
          edits show here before you save. The FBR block appears on real
          receipts when FBR is on; it is never part of this sample.
        </p>
      </section>
    </div>
  );
}
