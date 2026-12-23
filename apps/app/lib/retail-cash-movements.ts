// Retail cash movements — pure logic (165, Phase 2).
// Safe drops and bank deposits: cash leaving a till drawer during a
// business day. The chain, in exact paisa:
//   expected drawer = opening float + cash sales − safe drops
//   cash retained at close = counted cash − bank deposit
// A movement is never allowed to exceed the cash the drawer actually
// holds — the route enforces the cap with the live figures, this
// module owns the arithmetic and the body parsing. Client-safe
// (no server imports).

export type CashMovementKind = "safe_drop" | "bank_deposit" | "receiving" | "owner_cash_out";

export interface CashMovementInput {
  kind: CashMovementKind;
  business_date: string;
  counter_no: number;
  branch_id: string | null;
  amount_paisa: number;
  note: string | null;
  /** (175, Candela C6) The bank receiving a bank deposit
   *  (retail_banks id) — null for safe drops, which have no bank. */
  bank_id: string | null;
  /** (225, owner Dec 10) Receiving type/head (accounts id): an
   *  income head, or Owner's Equity (3000) for a Head Office
   *  receiving. Null on other kinds and on receiving recorded
   *  before types existed (those journalled to Other Income). */
  account_head_id: string | null;
  /** (225) A new receiving type made in the popup itself — the
   *  store creates the income head in the same transaction. */
  new_head_name: string | null;
  /** (226, owner Dec 10) Who the money came from (receiving) or
   *  who took it (Head Office) — "name b ay na k kis ny liye". */
  party_name: string | null;
  /** (227, owner Dec 10) How a receiving came: Cash (drawer),
   *  Bank Transfer (named bank) or Card (Card Bank). (Dec 11)
   *  ACC Account (owner_pocket) is no longer a method — the parser
   *  refuses it; old rows still carry the value for display.
   *  Other kinds are always cash. */
  payment_method: "cash" | "bank_transfer" | "card" | "owner_pocket";
  /** (229, owner Dec 10) Head Office account this entry belongs to:
   *  till Head Office paid out, or a Receiving of Head Office type.
   *  The entry lands in that account's ledger. */
  h_office_account_id: string | null;
  /** Always null since Dec 15, 2026 — Head Office accounts are
   *  created only on the Head Office page (owner), never at till. */
  new_h_office_name: string | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPaisa(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

/**
 * Parse a cash-movement submit body:
 *   { kind: "safe_drop" | "bank_deposit" | "receiving", businessDate,
 *     counterNo?, branchId?, amountPaisa, note? }
 * (223, owner Dec 10) "receiving" is cash IN at the till without a
 * bill or khata (owner cash in, misc receiving): it raises the
 * drawer's expected cash and journals Dr Cash / Cr Other Income.
 * It has no bank and no drawer cap — money arriving is never
 * refused for exceeding the drawer.
 */
export function parseCashMovementBody(
  body: Record<string, unknown>,
): { input: CashMovementInput } | { error: string } {
  const kind = body.kind;
  if (kind !== "safe_drop" && kind !== "bank_deposit" && kind !== "receiving" && kind !== "owner_cash_out") {
    return { error: "kind must be safe_drop, bank_deposit, receiving or owner_cash_out" };
  }
  const date = body.businessDate ?? body.business_date;
  if (typeof date !== "string" || !DATE_RE.test(date)) {
    return { error: "businessDate must be in YYYY-MM-DD format" };
  }
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) {
    return { error: "businessDate must be a valid date" };
  }
  let counterNo = 1;
  const rawCounter = body.counterNo ?? body.counter_no;
  if (rawCounter !== undefined && rawCounter !== null) {
    if (typeof rawCounter !== "number" || !Number.isInteger(rawCounter) || rawCounter < 1 || rawCounter > 99) {
      return { error: "Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99." };
    }
    counterNo = rawCounter;
  }
  const rawAmount = body.amountPaisa ?? body.amount_paisa;
  if (!isPaisa(rawAmount)) {
    return { error: "amountPaisa must be a whole amount in paisa greater than 0" };
  }
  let branchId: string | null = null;
  const rawBranch = body.branchId ?? body.branch_id;
  if (rawBranch !== undefined && rawBranch !== null && rawBranch !== "") {
    // (Owner Dec 23, 2026) "all" is the header's All-branches VIEW
    // selection, never a branch — the Head Office page and the
    // till pass the shared selection through, and Receive Cash
    // Rs 50,000 died on "branchId must be a valid id". Treat it
    // as no branch named: the route resolves the session's own
    // branch, exactly like an omitted branchId.
    if (typeof rawBranch === "string" && rawBranch.trim().toLowerCase() === "all") {
      branchId = null;
    } else if (typeof rawBranch !== "string" || !UUID_RE.test(rawBranch)) {
      return { error: "branchId must be a valid id" };
    } else {
      branchId = rawBranch;
    }
  }
  let note: string | null = null;
  if (body.note !== undefined && body.note !== null && body.note !== "") {
    if (typeof body.note !== "string" || body.note.length > 300) {
      return { error: "note must be text up to 300 characters" };
    }
    note = body.note;
  }
  // (227, owner Dec 10 ~04:54) Receiving payment method — paisa
  // kahan gaya: Cash drawer, Bank Transfer bank, Card Card Bank.
  // (Dec 11, owner) ACC Account is NO LONGER a payment method —
  // owner money goes through a named Head Office account instead.
  let paymentMethod: CashMovementInput["payment_method"] = "cash";
  const rawMethodRaw = body.paymentMethod ?? body.payment_method;
  if (rawMethodRaw !== undefined && rawMethodRaw !== null && rawMethodRaw !== "") {
    if (kind !== "receiving" && kind !== "owner_cash_out") {
      return { error: "Only a receiving or Head Office entry has a payment method" };
    }
    const v = typeof rawMethodRaw === "string"
      ? rawMethodRaw.trim().toLowerCase().replace(/[\s-]+/g, "_")
      : "";
    const norm = v === "bank" ? "bank_transfer"
      : v === "acc_account" ? "owner_pocket" : v;
    if (norm === "owner_pocket") {
      return { error: "ACC Account is no longer a payment method — use Cash, Bank Transfer or Card, or record it in a Head Office account." };
    }
    if (norm !== "cash" && norm !== "bank_transfer" && norm !== "card") {
      return { error: "paymentMethod must be Cash, Bank Transfer or Card" };
    }
    paymentMethod = norm;
  }
  const rawMethod = paymentMethod;
  let bankId: string | null = null;
  const rawBank = body.bankId ?? body.bank_id;
  if (rawBank !== undefined && rawBank !== null && rawBank !== "") {
    if (typeof rawBank !== "string" || !UUID_RE.test(rawBank)) {
      return { error: "bankId must be a valid id" };
    }
    if (kind === "safe_drop") {
      return { error: "A safe drop has no bank — only a bank deposit names one" };
    }
    if ((kind === "receiving" || kind === "owner_cash_out") && rawMethod !== "bank_transfer") {
      return { error: "Only a Bank Transfer entry names a bank" };
    }
    bankId = rawBank;
  }
  // (225, owner Dec 10) Receiving type: select an existing head or
  // name a new one — never both, and only a receiving has a type.
  let accountHeadId: string | null = null;
  const rawHead = body.accountHeadId ?? body.account_head_id;
  if (rawHead !== undefined && rawHead !== null && rawHead !== "") {
    if (typeof rawHead !== "string" || !UUID_RE.test(rawHead)) {
      return { error: "accountHeadId must be a valid id" };
    }
    if (kind !== "receiving") {
      return { error: "Only a receiving has a type — select it on the receiving" };
    }
    accountHeadId = rawHead;
  }
  let newHeadName: string | null = null;
  const rawNewHead = body.newHeadName ?? body.new_head_name;
  if (rawNewHead !== undefined && rawNewHead !== null && rawNewHead !== "") {
    if (typeof rawNewHead !== "string" || rawNewHead.trim().length > 80) {
      return { error: "newHeadName must be text up to 80 characters" };
    }
    if (kind !== "receiving") {
      return { error: "Only a receiving has a type — select it on the receiving" };
    }
    if (accountHeadId) {
      return { error: "Select a receiving type or make a new one, not both" };
    }
    // (Dec 11, owner) ACC Account as a TYPE is gone too — owner
    // cash-in goes through a named Head Office account, never an
    // unnamed ACC Account head.
    if (rawNewHead.trim().toLowerCase() === "acc account") {
      return { error: "ACC Account is replaced by Head Office — pick a Head Office account in the receiving type list." };
    }
    newHeadName = rawNewHead.trim();
  }
  // (229, owner Dec 10) Head Office account: select an existing
  // account or name a new one — on a till Head Office paid out, or
  // on a Receiving (the Head Office type). Never both.
  let hOfficeAccountId: string | null = null;
  const rawHOffice = body.hOfficeAccountId ?? body.h_office_account_id;
  if (rawHOffice !== undefined && rawHOffice !== null && rawHOffice !== "") {
    if (typeof rawHOffice !== "string" || !UUID_RE.test(rawHOffice)) {
      return { error: "hOfficeAccountId must be a valid id" };
    }
    if (kind !== "receiving" && kind !== "owner_cash_out") {
      return { error: "Only a receiving or Head Office entry names a Head Office account" };
    }
    hOfficeAccountId = rawHOffice;
  }
  const newHOfficeName: string | null = null;
  const rawNewHOffice = body.newHOfficeName ?? body.new_h_office_name;
  if (rawNewHOffice !== undefined && rawNewHOffice !== null && rawNewHOffice !== "") {
    return {
      error:
        "Head Office accounts are created on the Head Office page only — select an existing account.",
    };
  }
  if ((hOfficeAccountId || newHOfficeName) && (accountHeadId || newHeadName)) {
    return { error: "A Head Office receiving has no other type — pick one" };
  }
  let partyName: string | null = null;
  const rawParty = body.partyName ?? body.party_name;
  if (rawParty !== undefined && rawParty !== null && rawParty !== "") {
    if (typeof rawParty !== "string" || rawParty.trim().length > 120) {
      return { error: "partyName must be text up to 120 characters" };
    }
    if (kind !== "receiving" && kind !== "owner_cash_out") {
      return { error: "Only a receiving or Head Office entry names a person" };
    }
    partyName = rawParty.trim();
  }
  // (Dec 10, 2026 full-sweep fix) Head Office "Taken By" is
  // required on the server too, not only in the popup — a direct
  // API call must not save owner_cash_out with no person name
  // (the ACC Account Report would show person "—").
  if (kind === "owner_cash_out" && !partyName && !hOfficeAccountId) {
    return {
      error: "Head Office — select the Head Office account the money was paid to.",
    };
  }
  return {
    input: {
      kind,
      business_date: date,
      counter_no: counterNo,
      branch_id: branchId,
      amount_paisa: rawAmount,
      note,
      bank_id: bankId,
      account_head_id: accountHeadId,
      new_head_name: newHeadName,
      party_name: partyName,
      payment_method: paymentMethod,
      h_office_account_id: hOfficeAccountId,
      new_h_office_name: newHOfficeName,
    },
  };
}

/**
 * Expected cash in the drawer right now: the opening float plus the
 * counter's cash sales for the day, less every safe drop already
 * taken. Bank deposits do NOT reduce it — a deposit is the
 * disposition of the counted cash at close (see cashRetainedPaisa).
 */
export function computeExpectedDrawerPaisa(
  floatPaisa: number,
  cashSalesPaisa: number,
  safeDropsPaisa: number,
): number {
  return Math.max(floatPaisa, 0) + Math.max(cashSalesPaisa, 0) - Math.max(safeDropsPaisa, 0);
}

/** Cash left in the drawer after the bank deposit at close. */
export function computeCashRetainedPaisa(countedPaisa: number, bankDepositPaisa: number): number {
  return countedPaisa - Math.max(bankDepositPaisa, 0);
}

/** A movement is allowed only while the drawer holds at least that much. */
export function movementWithinDrawerPaisa(amountPaisa: number, expectedDrawerPaisa: number): boolean {
  return amountPaisa > 0 && amountPaisa <= expectedDrawerPaisa;
}
