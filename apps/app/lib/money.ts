// Money helpers — the app-side edge of the "integer paisa only" rule.
// Screens and API clients speak rupees ("380.50"); the database and the
// billing engine speak integer paisa (38050). Conversion happens exactly
// here, at the boundary, never ad hoc in a route or a component.

/**
 * Parse a rupee amount (string "380.50" / "380" or number 380.5) into
 * integer paisa. Returns null when the value is not a valid non-negative
 * amount with at most 2 decimal places — callers turn null into a 400.
 */
export function rupeesToPaisa(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    const paisa = Math.round(value * 100);
    // Reject silent float drift: the number must be an exact 2dp amount.
    if (Math.abs(value * 100 - paisa) > 1e-9) return null;
    return paisa;
  }
  if (typeof value === "string") {
    const s = value.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
    const [whole, frac = ""] = s.split(".");
    return parseInt(whole, 10) * 100 + parseInt(frac.padEnd(2, "0"), 10);
  }
  return null;
}

/** Integer paisa straight from the client (must already be an integer). */
export function asPaisa(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return value;
  }
  return null;
}

/**
 * Resolve a price field that may arrive as `price` (rupees) or
 * `pricePaisa` (integer paisa). Exactly one must be present and valid.
 */
export function priceToPaisa(body: {
  price?: unknown;
  pricePaisa?: unknown;
}): number | null {
  const hasRupees = body.price !== undefined && body.price !== null;
  const hasPaisa = body.pricePaisa !== undefined && body.pricePaisa !== null;
  if (hasRupees === hasPaisa) return null; // both or neither
  return hasRupees ? rupeesToPaisa(body.price) : asPaisa(body.pricePaisa);
}

/** Format integer paisa for display: 38050 -> "Rs 380.50". */
export function formatPaisa(paisa: number, symbol = "Rs"): string {
  const sign = paisa < 0 ? "-" : "";
  const abs = Math.abs(paisa);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return `${sign}${symbol} ${whole.toLocaleString("en-PK")}${
    frac ? `.${String(frac).padStart(2, "0")}` : ""
  }`;
}

/** Digits-only paisa figure — no "Rs", no spaces ("47", "-75",
 *  "1,250"). The F6 cost / F8 profit rail figures (Dec 2 ~22:29,
 *  owner: "just the digit"). */
export function formatPaisaDigits(paisa: number): string {
  return formatPaisa(paisa, "").replace(/\s+/g, "");
}

/** Paisa -> editable rupee string for form fields: 38050 -> "380.50". */
export function paisaToRupeesInput(paisa: number): string {
  return (paisa / 100).toFixed(2);
}
