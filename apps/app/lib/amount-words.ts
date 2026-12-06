// Amount in words for the customer receipt (Invoice Studio, 027):
// the grand total spelled out in English, computed from integer paisa
// — never from a float, never from the formatted string — so the words
// can never disagree with the figures above them (Guarantee #2).
//
// Number system: INTERNATIONAL (thousand / million / billion), the
// same system formatPaisa's en-PK grouping renders on screen
// (1,234,567 — not the lakh/crore grouping). Words are upper-case in
// the legal-invoice style: "RUPEES ONE THOUSAND EIGHT HUNDRED TWENTY
// FIVE AND TWENTY PAISA ONLY".

const ONES = [
  "ZERO", "ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT",
  "NINE", "TEN", "ELEVEN", "TWELVE", "THIRTEEN", "FOURTEEN", "FIFTEEN",
  "SIXTEEN", "SEVENTEEN", "EIGHTEEN", "NINETEEN",
];
const TENS = [
  "", "", "TWENTY", "THIRTY", "FORTY", "FIFTY", "SIXTY", "SEVENTY",
  "EIGHTY", "NINETY",
];
const SCALES: [number, string][] = [
  [1_000_000_000_000, "TRILLION"],
  [1_000_000_000, "BILLION"],
  [1_000_000, "MILLION"],
  [1_000, "THOUSAND"],
];

/** Words for a non-negative integer below 1000 (no scale word). */
function underThousand(n: number): string {
  const parts: string[] = [];
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds > 0) parts.push(`${ONES[hundreds]} HUNDRED`);
  if (rest >= 20) {
    const t = TENS[Math.floor(rest / 10)];
    const o = rest % 10;
    parts.push(o > 0 ? `${t} ${ONES[o]}` : t);
  } else if (rest > 0) {
    parts.push(ONES[rest]);
  }
  return parts.join(" ");
}

/** Words for a non-negative integer (international scales). */
export function numberInWords(n: number): string {
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`numberInWords expects a non-negative integer, got ${n}`);
  }
  if (n === 0) return "ZERO";
  const parts: string[] = [];
  let rest = n;
  for (const [scale, word] of SCALES) {
    const group = Math.floor(rest / scale);
    if (group > 0) {
      parts.push(`${underThousand(group)} ${word}`);
      rest %= scale;
    }
  }
  if (rest > 0) parts.push(underThousand(rest));
  return parts.join(" ");
}

/**
 * The receipt line for an integer-paisa total:
 *   182520  -> "RUPEES ONE THOUSAND EIGHT HUNDRED TWENTY FIVE AND TWENTY PAISA ONLY"
 *   38000   -> "RUPEES THREE HUNDRED EIGHTY ONLY"
 *   50      -> "FIFTY PAISA ONLY"
 *   0       -> "RUPEES ZERO ONLY"
 * Negative totals (a refund slip) are spelled with a leading MINUS.
 */
export function amountInWords(paisa: number): string {
  if (!Number.isInteger(paisa)) {
    throw new Error(`amountInWords expects integer paisa, got ${paisa}`);
  }
  if (paisa < 0) return `MINUS ${amountInWords(-paisa)}`;
  const rupees = Math.floor(paisa / 100);
  const rem = paisa % 100;
  if (rupees === 0 && rem === 0) return "RUPEES ZERO ONLY";
  if (rupees === 0) return `${numberInWords(rem)} PAISA ONLY`;
  if (rem === 0) return `RUPEES ${numberInWords(rupees)} ONLY`;
  return `RUPEES ${numberInWords(rupees)} AND ${numberInWords(rem)} PAISA ONLY`;
}
