// Staff requests (My Requests, 085, Oct 25 2026) — the PURE half:
// validation + decision rules shared by the leave / advance request
// API routes and the My Requests page, so a rule is stated once and
// the server and the form can never disagree about it.
//
// The two request kinds:
//   LEAVE — a date range + reason; the decide route writes 'leave'
//     attendance rows on approval (existing machinery, 011).
//   ADVANCE — an amount + reason; on approval the decide route
//     inserts the matching staff_advances row in the same
//     transaction (existing machinery, 031).
// In both kinds the requester never decides their own request and
// never files for someone else — the /mine routes take no user id
// at all, so a token can only ever file for its own owner.

// The YYYY-MM-DD shape, kept in step with DATE_RE in
// lib/accounting.ts (inlined here on purpose: accounting.ts imports
// the "@/lib/…" alias, which Node's type-stripping test runner
// cannot resolve — see the test file's header).
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Rupees string (what the form types) -> paisa, or null. */
export function parseRupeesToPaisa(input: string): number | null {
  const s = input.trim().replace(/,/g, "");
  if (s === "") return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return null;
  const paisa = Math.round(n * 100);
  if (Math.abs(n * 100 - paisa) > 1e-9) return null;
  return paisa;
}

/** The leave range the form / API accept, or the plain refusal. */
export function validateLeaveRange(
  fromDate: unknown,
  toDate: unknown,
): string | null {
  if (typeof fromDate !== "string" || !DATE_RE.test(fromDate)) {
    return "From date must be YYYY-MM-DD";
  }
  if (typeof toDate !== "string" || !DATE_RE.test(toDate)) {
    return "To date must be YYYY-MM-DD";
  }
  if (toDate < fromDate) return "To date must be on or after From date";
  return null;
}

/** The advance amount the form / API accept, or the plain refusal. */
export function validateAdvanceAmount(amountPaisa: unknown): string | null {
  if (
    typeof amountPaisa !== "number" ||
    !Number.isInteger(amountPaisa) ||
    amountPaisa <= 0 ||
    amountPaisa > 1_000_000_000
  ) {
    return "Amount must be a positive whole number of paisa";
  }
  return null;
}

/** A rejection without its reason is refused — the requester must
 *  always see WHY they were refused. An approval may carry a
 *  reason, but never has to. */
export function validateDecisionReason(
  decision: unknown,
  reason: unknown,
): string | null {
  if (decision !== "approved" && decision !== "rejected") {
    return 'Decision must be "approved" or "rejected"';
  }
  if (decision === "rejected") {
    if (typeof reason !== "string" || reason.trim() === "") {
      return "A reason is required when rejecting a request";
    }
  }
  if (
    reason !== undefined &&
    reason !== null &&
    typeof reason !== "string"
  ) {
    return "Reason is invalid";
  }
  return null;
}

/** Nobody decides their own request — not the owner, not the
 *  supervisor, not the accountant. The route answers 403. */
export function isSelfDecision(
  requestUserId: string,
  sessionUserId: string,
): boolean {
  return requestUserId === sessionUserId;
}
