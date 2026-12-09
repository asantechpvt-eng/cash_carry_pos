// Retail customer quick-create (Nov 2026) — the pure half of the
// counter's "+ Add customer" popup (Classic + Cards share one
// popup component since Candela completion T2).
//
// The popup mirrors the Customers page form (retail/customers) and
// the same POST /api/customers the waiter quick-create uses: name +
// phone required, everything else optional. A phone that already
// exists is a 409 naming the existing record — the caller attaches
// THAT customer instead of creating a duplicate (the till pattern).
// The new customer is selected on the bill the moment it is created
// (or the existing record is attached on 409).
//
// (185, Candela completion T2) The popup also carries the Candela
// credit profile at create time: Allow Credit + Credit Limit +
// Opening Balance, plus the discount-type picker, group and member
// card number. The credit fields are owner/supervisor only (the
// PATCH /api/retail/credit/[id] and opening-balance APIs already
// enforce that server-side); a cashier's popup never shows them.
// The create itself stays ONE POST /api/customers (type/group/card
// ride along); the credit limit and opening balance are follow-up
// calls the popup makes after the customer exists — if one of them
// fails, the customer is still created and attached, and the popup
// says plainly what did not save (planCustomerCreditSteps below
// decides what those calls are).

export interface CustomerCreateForm {
  name: string;
  phone: string;
  phone2: string;
  whatsapp: string;
  email: string;
  address: string;
  city: string;
  dateOfBirth: string;
  notes: string;
  /** (185) Discount type id ("" = none picked — the server applies
   *  the tenant's default type when one is set). */
  customerTypeId: string;
  /** (185) Customer group (free text, optional). */
  groupName: string;
  /** (185) Member card number (optional, unique per tenant). */
  cardNo: string;
  /** (185) Allow Credit tick — gates the two fields below. */
  allowCredit: boolean;
  /** (185) Credit limit as typed (rupees text). */
  creditLimitRupees: string;
  /** (185) Opening balance as typed (rupees text). */
  openingBalanceRupees: string;
}

/** The POST body for /api/customers: required fields trimmed, and
 *  optional fields sent ONLY when non-empty (the Customers page
 *  submit sends `undefined` for blanks, which the API reads as
 *  absent — never an empty string). */
export function customerCreatePayload(form: CustomerCreateForm): {
  name: string;
  phone: string;
  phone2?: string;
  whatsapp?: string;
  email?: string;
  address?: string;
  city?: string;
  notes?: string;
  dateOfBirth?: string;
  customerTypeId?: string;
  groupName?: string;
  cardNo?: string;
} {
  const trim = (v: string) => v.trim();
  return {
    name: trim(form.name),
    phone: trim(form.phone),
    ...(trim(form.phone2) ? { phone2: trim(form.phone2) } : {}),
    ...(trim(form.whatsapp) ? { whatsapp: trim(form.whatsapp) } : {}),
    ...(trim(form.email) ? { email: trim(form.email) } : {}),
    ...(trim(form.address) ? { address: trim(form.address) } : {}),
    ...(trim(form.city) ? { city: trim(form.city) } : {}),
    ...(trim(form.notes) ? { notes: trim(form.notes) } : {}),
    ...(trim(form.dateOfBirth) ? { dateOfBirth: trim(form.dateOfBirth) } : {}),
    ...(trim(form.customerTypeId) ? { customerTypeId: trim(form.customerTypeId) } : {}),
    ...(trim(form.groupName) ? { groupName: trim(form.groupName) } : {}),
    ...(trim(form.cardNo) ? { cardNo: trim(form.cardNo) } : {}),
  };
}

/** What the popup must do AFTER the customer exists, from the
 *  credit section of the form. Only an owner/supervisor who ticked
 *  Allow Credit produces steps: a credit-limit PATCH when a limit
 *  was typed, and an opening-balance POST when an opening amount
 *  above 0 was typed. Garbage in either field is an error the
 *  popup shows BEFORE creating anything (never a silent 0). */
export function planCustomerCreditSteps(
  form: CustomerCreateForm,
  canSetCredit: boolean,
  rupeesToPaisaFn: (value: unknown) => number | null,
): { creditLimitPaisa: number | null; openingPaisa: number | null; error?: string } {
  if (!canSetCredit || !form.allowCredit) {
    return { creditLimitPaisa: null, openingPaisa: null };
  }
  let creditLimitPaisa: number | null = null;
  if (form.creditLimitRupees.trim() !== "") {
    creditLimitPaisa = rupeesToPaisaFn(form.creditLimitRupees.trim());
    if (creditLimitPaisa === null || creditLimitPaisa < 0) {
      return {
        creditLimitPaisa: null,
        openingPaisa: null,
        error: "Credit Limit must be an amount like 50000 or 12500.50",
      };
    }
  }
  let openingPaisa: number | null = null;
  if (form.openingBalanceRupees.trim() !== "") {
    openingPaisa = rupeesToPaisaFn(form.openingBalanceRupees.trim());
    if (openingPaisa === null || openingPaisa < 0) {
      return {
        creditLimitPaisa: null,
        openingPaisa: null,
        error: "Opening Balance must be an amount like 12540 or 12540.50",
      };
    }
    if (openingPaisa === 0) openingPaisa = null;
  }
  return { creditLimitPaisa, openingPaisa };
}

/** Whether the form can submit: name + phone, both non-blank —
 *  the same gate the Customers page submit button uses. */
export function canCreateCustomer(form: CustomerCreateForm): boolean {
  // Owner Dec 9: sirf Name lazmi, baaki sab optional.
  return form.name.trim() !== "";
}

export type CustomerCreateOutcome<T> =
  | { action: "attach"; customer: T }
  | { action: "attach-existing"; customer: T }
  | { action: "error"; message: string };

/** Resolve a create attempt into what the counter does next, from
 *  the HTTP status and the parsed body. 201 attaches the new
 *  customer; 409 with the existing record attaches THAT customer
 *  (no duplicate); anything else surfaces the server's message. */
export function resolveCustomerCreate<T>(input: {
  status: number;
  body: { customer?: T; error?: string } | null;
}): CustomerCreateOutcome<T> {
  if (input.status === 201 && input.body?.customer) {
    return { action: "attach", customer: input.body.customer };
  }
  if (input.status === 409 && input.body?.customer) {
    return { action: "attach-existing", customer: input.body.customer };
  }
  return {
    action: "error",
    message:
      input.body?.error?.trim() ||
      "That customer could not be added. Please try again.",
  };
}
