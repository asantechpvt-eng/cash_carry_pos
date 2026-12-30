// Exact offline-bill payload for sync push (mix audit Dec 17,
// C3/C4). The old queue payload carried only product/qty/price,
// the payment method and the COMBINED discount_paisa as the bill
// discount — so replay re-ran schemes + customer % on top of a
// discount that already contained them (gross 1000, line 10% +
// scheme 50 + customer 45 = 805 offline, replayed as 715), and
// sale date, partial/split/bank, receipt adjustment, line Dis%
// and return lines were lost outright.
//
// This builder carries the bill exactly as stored: every
// original component in the body fields the sale parser already
// understands, plus a syncSnapshot with the stored figures the
// body cannot express (scheme/customer/coupon/loyalty portions,
// per-line scheme saving, tax). The push route — and only the
// push route, behind the device token — hands the snapshot to
// the sale store as a trusted replay: no scheme/customer/coupon
// re-evaluation, no typed-price/below-cost gates on the stored
// catalog price, totals land paisa-exact as punched.
//
// Pure (no pg import) so offline/sale-payload.test.mjs covers it
// directly. Rows are the snake_case DB rows queueLocalSales
// reads; money may arrive as bigint strings.

function num(value) {
  const n = typeof value === "string" ? Number(value) : value;
  return Number.isFinite(n) ? n : 0;
}

function dateOnly(value) {
  if (!value) return null;
  if (value instanceof Date) {
    // PostgreSQL DATE values arrive as local-midnight Date
    // objects. Reading UTC here would move the bill to the
    // previous day in Pakistan (UTC+5), so keep the local
    // calendar components. queueLocalSales also supplies the
    // database text form, which takes precedence below.
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  return String(value).slice(0, 10);
}

function splitLegs(raw) {
  const legs = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!Array.isArray(legs)) return null;
  const out = legs
    .filter((l) => l && typeof l === "object" && num(l.amountPaisa ?? l.amount_paisa) > 0)
    .map((l) => ({
      method: l.method,
      amountPaisa: Math.trunc(num(l.amountPaisa ?? l.amount_paisa)),
      paymentBankId: l.paymentBankId ?? l.payment_bank_id ?? null,
    }));
  return out.length ? out : null;
}

/** Build the push payload for one stored sale.
 *  sale: retail_sales row; items: retail_sale_items rows;
 *  returns: retail_sale_returns rows linked by new_sale_id, each
 *  with .items (retail_sale_return_items rows, original-item
 *  fields joined where the return is bill-referenced). */
export function buildSaleSyncPayload(sale, items, returns = []) {
  const lineDiscountPaisa = items.reduce((a, i) => a + num(i.discount_paisa), 0);
  const schemeDiscountPaisa = num(sale.scheme_discount_paisa);
  const customerDiscountPaisa = num(sale.customer_discount_paisa);
  const couponDiscountPaisa = num(sale.coupon_discount_paisa);
  const loyaltyRedeemPaisa = num(sale.loyalty_redeem_paisa);
  // The combined discount_paisa is bill + line + scheme +
  // customer + coupon + loyalty by construction (sale store);
  // the bill portion is what remains. It is the ONLY portion
  // sent as discountPaisa — sending the combined figure was the
  // double-discount bug.
  const billDiscountPaisa =
    num(sale.discount_paisa) -
    lineDiscountPaisa -
    schemeDiscountPaisa -
    customerDiscountPaisa -
    couponDiscountPaisa -
    loyaltyRedeemPaisa;

  const payloadItems = items.map((i) => {
    const gross = Math.round(num(i.unit_price_paisa) * num(i.qty));
    return {
      productId: i.product_id,
      unitId: i.unit_id ?? null,
      qty: num(i.qty),
      // The stored unit price (catalog, customer, tier or typed
      // — whichever the bill actually charged). Replay treats it
      // as the snapshot price, never as a fresh typed price.
      unitPricePaisa: Math.trunc(num(i.unit_price_paisa)),
      // Line Dis% re-derived from the stored paisa; the exact
      // paisa rides the snapshot and wins on replay.
      discountPercent:
        gross > 0 ? (num(i.discount_paisa) / gross) * 100 : 0,
      salespersonId: i.salesperson_id ?? null,
    };
  });

  // Return lines riding this bill. Bill-less (manual) lines
  // reconstruct the billReturns group; bill-referenced lines
  // carry the original bill's client_ref + line identity so the
  // server can map them onto the live copy of that bill (local
  // sale/item UUIDs do not exist on live).
  let billReturns = null;
  let mixedReturns = null;
  let returnTotalPaisa = 0;
  let returnCreditReversedPaisa = 0;
  for (const ret of returns) {
    returnTotalPaisa += num(ret.total_paisa);
    returnCreditReversedPaisa += num(ret.credit_reversed_paisa);
    const lines = ret.items ?? [];
    if (ret.sale_id) {
      mixedReturns = {
        originalClientRef: ret.original_client_ref ?? null,
        reason: ret.reason,
        lines: lines.map((l) => ({
          productId: l.orig_product_id ?? l.product_id ?? null,
          unitId: l.orig_unit_id ?? null,
          qty: num(l.qty),
          amountPaisa: Math.trunc(num(l.amount_paisa)),
          origQty: l.orig_qty == null ? null : num(l.orig_qty),
          origUnitPricePaisa:
            l.orig_unit_price_paisa == null
              ? null
              : Math.trunc(num(l.orig_unit_price_paisa)),
          origLineTotalPaisa:
            l.orig_line_total_paisa == null
              ? null
              : Math.trunc(num(l.orig_line_total_paisa)),
        })),
      };
    } else {
      billReturns = {
        reason: ret.reason,
        lines: lines.map((l) => {
          const gross = Math.round(num(l.rate_paisa) * num(l.qty));
          const discount = gross - num(l.amount_paisa);
          return {
            productId: l.product_id,
            productName: l.product_name ?? null,
            unitId: l.resolved_unit_id ?? null,
            unitLabel: l.unit_label ?? null,
            factorToBase: num(l.factor_to_base) || 1,
            qty: num(l.qty),
            ratePaisa: Math.trunc(num(l.rate_paisa)),
            discountPercent: gross > 0 ? (discount / gross) * 100 : 0,
          };
        }),
      };
    }
  }

  const storedPaymentStatus = sale.payment_status || "paid";
  // A split bill with a credit leg is stored as "partial", but
  // that is a derived storage status: the sale parser accepts
  // partial only for a cash bill, while the sale store derives
  // partial again from the credit leg. Sending the stored value
  // would poison every split-credit replay at parse time.
  const paymentStatus =
    sale.payment_method === "split" ? "paid" : storedPaymentStatus;
  const payload = {
    clientRef: sale.client_ref,
    branchId: sale.branch_id,
    counterNo: num(sale.counter_no),
    // (Owner Dec 30, 2026) The bill's ORIGINAL timestamp. The
    // receiver used to stamp its own arrival time, so a bill
    // punched on 27 Dec and synced on 28 Dec bucketed to
    // 28 Dec in Session History (shiftDate of created_at)
    // while the pending list (sale_date) said 27 Dec — one
    // bill, two days. The trusted replay now keeps the
    // original created_at, so every surface agrees.
    createdAt:
      sale.created_at instanceof Date
        ? sale.created_at.toISOString()
        : sale.created_at
          ? String(sale.created_at)
          : null,
    // The invoice number exactly as printed on the customer's
    // slip. Live keeps it when still free for this branch+counter,
    // otherwise renumbers and stores this as the printed
    // reference — the slip number is never silently lost or
    // pointed at a different bill.
    printedInvoiceNo: num(sale.invoice_no) > 0 ? Math.trunc(num(sale.invoice_no)) : null,
    // The cashier who punched it (a live-imported user keeps the
    // same UUID on live; a local-seed cashier falls back to the
    // till identity server-side).
    cashierUserId: sale.cashier_user_id ?? null,
    customerId: sale.customer_id ?? null,
    // Customer snapshot (slice C): a customer created offline
    // rides the bill so the receiver can create-or-map them by
    // phone instead of parking a credit bill whole.
    customer: sale.customer_id
      ? {
          id: sale.customer_id,
          name: sale.cus_name ?? null,
          phone: sale.cus_phone ?? null,
          phoneNormalized: sale.cus_phone_normalized ?? null,
          email: sale.cus_email ?? null,
          address: sale.cus_address ?? null,
        }
      : null,
    rateType: sale.rate_type || "retail",
    saleDate: dateOnly(sale.sale_date_text ?? sale.sale_date),
    items: payloadItems,
    payment: {
      method: sale.payment_method,
      givenPaisa: Math.trunc(num(sale.given_paisa)),
    },
    discountPaisa: Math.trunc(billDiscountPaisa),
    paymentStatus,
    ...(paymentStatus === "partial"
      ? { amountReceivedPaisa: Math.trunc(num(sale.amount_received_paisa)) }
      : {}),
    paymentBankId: sale.payment_bank_id ?? null,
    splitLegs: splitLegs(sale.split_legs),
    receiptAdjustmentPaisa: Math.trunc(num(sale.receipt_adjustment_paisa)),
    receiptAdjustmentNote: sale.receipt_adjustment_note ?? null,
    salespersonName: sale.salesperson_name ?? null,
    salespersonId: sale.salesperson_id ?? null,
    note: sale.note ?? null,
    additionalNote: sale.additional_note ?? null,
    walkInName: sale.walk_in_name ?? null,
    receiptType: sale.receipt_type || "primary",
    receiptCopies: num(sale.receipt_copies) || 1,
    ...(billReturns ? { billReturns } : {}),
    ...(mixedReturns ? { returns: mixedReturns } : {}),
    syncSnapshot: {
      version: 1,
      subtotalPaisa: Math.trunc(num(sale.subtotal_paisa)),
      discountPaisa: Math.trunc(num(sale.discount_paisa)),
      totalPaisa: Math.trunc(num(sale.total_paisa)),
      billDiscountPaisa: Math.trunc(billDiscountPaisa),
      lineDiscountPaisa: Math.trunc(lineDiscountPaisa),
      schemeDiscountPaisa: Math.trunc(schemeDiscountPaisa),
      customerDiscountPaisa: Math.trunc(customerDiscountPaisa),
      couponDiscountPaisa: Math.trunc(couponDiscountPaisa),
      couponId: sale.coupon_id ?? null,
      loyaltyRedeemPaisa: Math.trunc(loyaltyRedeemPaisa),
      loyaltyPointsRedeemed: Math.trunc(num(sale.loyalty_points_redeemed)),
      loyaltyPointsEarned: Math.trunc(num(sale.loyalty_points_earned)),
      taxPaisa: Math.trunc(num(sale.tax_paisa)),
      taxRatePercent: num(sale.tax_rate_percent),
      taxInclusive: sale.tax_inclusive === true,
      returnTotalPaisa: Math.trunc(returnTotalPaisa),
      returnCreditReversedPaisa: Math.trunc(returnCreditReversedPaisa),
      lines: items.map((i) => ({
        productName: i.product_name ?? null,
        unitName: i.unit_name ?? null,
        factorToBase: num(i.factor_to_base) || 1,
        lineDiscountPaisa: Math.trunc(num(i.discount_paisa)),
        schemeDiscountPaisa: Math.trunc(num(i.scheme_discount_paisa)),
        schemeName: i.scheme_name ?? null,
        lineTotalPaisa: Math.trunc(num(i.line_total_paisa)),
        taxPaisa: Math.trunc(num(i.tax_paisa)),
        priceOverridePaisa:
          i.price_override_paisa == null
            ? null
            : Math.trunc(num(i.price_override_paisa)),
        notForDiscount: i.not_for_discount === true,
      })),
    },
    offlineSync: true,
  };
  return payload;
}
