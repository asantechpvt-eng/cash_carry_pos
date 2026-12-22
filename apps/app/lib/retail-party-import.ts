// Retail party import — the pure core (dashboard #50, Dec 22, 2026).
//
// Supplier, Supplier Ledger, Customer and Customer Ledger files
// exported from this software must import back in. This module is
// the whole file-reading + planning half: CSV text or spreadsheet
// rows in (the route turns an .xlsx upload into rows with the xlsx
// package), typed rows + plain-English row errors + a create /
// duplicate / skip plan out. No DB, no server imports, so
// lib/retail-party-import.test.ts covers it directly and the API
// route only moves rows.
//
// The headings accepted are EXACTLY the export headings
// (lib/retail-export.ts customersExportTable / suppliersExportTable
// / partyLedgerExportTable, plus the Custom Report Builder variants
// of the two directory tables), matched by heading name — column
// order in the file does not matter, extra columns are ignored, and
// the Excel heading block above the table (shop / title / subtitle
// / generated lines) is skipped by searching for the heading row.
// For a one-party ledger Excel file the party name + phone are read
// back out of that heading block, so the exported file re-imports
// with no re-typing. A ledger CSV carries no party (the export has
// no party column), so the caller supplies the party — the popup
// pre-fills it from the ledger on screen.
//
// Sign conventions (verified against the stores, Dec 22):
//   * customer credit_transactions.amount_paisa: positive raises
//     the amount to receive (the export's Debit column), negative
//     lowers it (Credit). lib/retail-ledgers ledgerDebitCredit.
//   * supplier supplier_transactions.amount_paisa: positive raises
//     the amount to pay (the export's Credit column), negative
//     lowers it (Debit); payments are stored negative, openings
//     positive (lib/retail-supplier-ledger-store).
// So an imported ledger row's stored amount is
//   customer: debit − credit      supplier: credit − debit
// written as kind 'adjustment' — a balance-only entry with NO
// drawer / cash / sale / purchase side effect. A directory
// Outstanding / Payable figure for a NEW party is written as a
// signed 'opening' entry of the same amount, so the balance after
// import equals the file figure to the paisa (negative = advance,
// both ways). An existing party's balance is never touched by a
// directory import — the file figure is reported as skipped.
//
// Idempotency: an imported ledger row's note is
// "Imported: <description> — Ref: <ref>" (parts dropped when the
// file has none). A file row is a duplicate when the party already
// has an entry whose EXPORTED form (same day, same Debit/Credit,
// same Ref #, same plain Description) matches it — that covers
// both the original entries (re-importing a party's own export
// into the same party changes nothing) and earlier imports of the
// same file. Matching is a multiset: two identical rows in the
// file need two identical existing entries to both skip.

import { normalizePhone } from "./customers.ts";
import {
  ledgerDebitCredit,
  plainLedgerEntryDescription,
  stripLedgerUuids,
  type LedgerPartyKind,
} from "./retail-ledgers.ts";

export const PARTY_IMPORT_KINDS = [
  "customers",
  "suppliers",
  "customer-ledger",
  "supplier-ledger",
] as const;
export type PartyImportKind = (typeof PARTY_IMPORT_KINDS)[number];

export function isPartyImportKind(value: unknown): value is PartyImportKind {
  return (
    typeof value === "string" &&
    (PARTY_IMPORT_KINDS as readonly string[]).includes(value)
  );
}

export function isLedgerImportKind(kind: PartyImportKind): boolean {
  return kind === "customer-ledger" || kind === "supplier-ledger";
}

export function partyKindOf(kind: PartyImportKind): LedgerPartyKind {
  return kind === "customers" || kind === "customer-ledger"
    ? "customer"
    : "supplier";
}

/** Plain name of what is being imported, for messages. */
export function partyImportLabel(kind: PartyImportKind): string {
  switch (kind) {
    case "customers":
      return "Customers";
    case "suppliers":
      return "Suppliers";
    case "customer-ledger":
      return "Customer Ledger";
    case "supplier-ledger":
      return "Supplier Ledger";
  }
}

export interface ImportRowError {
  /** 1-based row number in the file (the heading row counts), or
   *  0 for a whole-file problem. */
  row: number;
  message: string;
}

/** One directory row (customers / suppliers). Fields the other
 *  directory does not have stay null. Money is integer paisa;
 *  balancePaisa is the file's Outstanding / Payable figure (null
 *  when the column or the cell is absent). */
export interface DirectoryImportRow {
  rowNumber: number;
  name: string;
  phone: string | null;
  phoneNormalized: string | null;
  phone2: string | null;
  contactName: string | null;
  email: string | null;
  address: string | null;
  groupName: string | null;
  customerTypeName: string | null;
  rateType: string | null;
  creditLimitPaisa: number | null;
  balancePaisa: number | null;
  cardNo: string | null;
}

/** One ledger entry row. debit/credit are positive magnitudes as
 *  printed; signedPaisa is the stored amount (see header signs). */
export interface LedgerImportRow {
  rowNumber: number;
  /** YYYY-MM-DD (Asia/Karachi day the entry belongs to). */
  date: string;
  type: string;
  payMode: string;
  ref: string;
  description: string;
  debitPaisa: number;
  creditPaisa: number;
  signedPaisa: number;
  /** Party named on the row itself (hand-made files with a
   *  Customer / Supplier column); null in a plain export. */
  partyName: string | null;
  partyPhone: string | null;
}

export interface PartyImportParse<Row> {
  rows: Row[];
  errors: ImportRowError[];
  warnings: ImportRowError[];
  /** Party read from a ledger file's heading block (Excel export),
   *  when present. */
  headingParty: { name: string; phone: string | null } | null;
  /** Data rows seen under the heading (valid + error + totals). */
  totalDataRows: number;
}

// ---------------------------------------------------------------------------
// Cell helpers
// ---------------------------------------------------------------------------

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "number") {
    // A phone typed into Excel arrives as a number; never let it
    // become "3.00123E+9".
    return Number.isInteger(value) ? String(value) : String(value);
  }
  return String(value).trim();
}

/** Heading comparison key: lower-case, punctuation and the "(Rs)"
 *  suffix removed, spaces collapsed — "Balance — To Pay (Rs)",
 *  "balance to pay" and "BALANCE" all read the same way. */
function headingKey(value: unknown): string {
  return cellText(value)
    .toLowerCase()
    .replace(/\(rs\.?\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * A money cell as integer paisa. Empty / dash = null (no figure).
 * Accepts numbers (Excel cells, rupees) and text like "1,234.50",
 * "Rs 1,234", "-500", "(500)". More than 2 decimal places is an
 * error, never a silent round — the balance must tie exactly.
 */
export function parseImportMoneyPaisa(
  value: unknown,
): { paisa: number } | { error: string } | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return { error: "is not a number" };
    const exact = value * 100;
    const paisa = Math.round(exact);
    if (Math.abs(exact - paisa) > 0.01) {
      return { error: "has more than 2 decimal places" };
    }
    return { paisa };
  }
  let text = cellText(value);
  if (text === "" || text === "—" || text === "-" || text === "–") return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  text = text
    .replace(/^(rs\.?|pkr)\s*/i, "")
    .replace(/\s*(rs\.?|pkr)$/i, "")
    .replace(/[,\s]/g, "");
  if (text.startsWith("+")) text = text.slice(1);
  if (text.startsWith("-")) {
    negative = !negative;
    text = text.slice(1);
  }
  if (text === "") return null;
  if (!/^(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(text)) {
    return {
      error: /^\d+\.\d{3,}$/.test(text)
        ? "has more than 2 decimal places"
        : "is not a valid amount",
    };
  }
  const [whole, frac = ""] = text.split(".");
  const paisa =
    Number(whole || "0") * 100 + Number((frac + "00").slice(0, 2));
  return { paisa: negative ? -paisa : paisa };
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function realDate(year: number, month: number, day: number): string | null {
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

/**
 * A date cell as YYYY-MM-DD. Accepts the export's own text
 * ("18 Nov 2026, 3:04 pm"), ISO dates, "18-Nov-2026",
 * "Nov 18, 2026", day-first "18/11/2026" (Pakistan reading; a
 * first part over 12 settles it, a second part over 12 flips to
 * month-first), Excel date cells (Date) and Excel serial numbers.
 * Null when unreadable.
 */
export function parseImportDate(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return realDate(
      value.getUTCFullYear(),
      value.getUTCMonth() + 1,
      value.getUTCDate(),
    );
  }
  if (typeof value === "number") {
    // Excel serial day (1900 system, incl. its leap-year bug offset
    // baked into the 25569 epoch difference).
    if (!Number.isFinite(value) || value < 20000 || value > 80000) return null;
    const d = new Date(Math.round((Math.floor(value) - 25569) * 86400000));
    return realDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  const text = cellText(value).replace(/,/g, " ").replace(/\s+/g, " ").trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ t].*)?$/i.exec(text);
  if (m) return realDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[\s/-]([a-z]{3,9})[\s/-](\d{4})(?:\s.*)?$/i.exec(text);
  if (m) {
    const month = MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()];
    return month ? realDate(Number(m[3]), month, Number(m[1])) : null;
  }
  m = /^([a-z]{3,9})[\s/-](\d{1,2})[\s/-](\d{4})(?:\s.*)?$/i.exec(text);
  if (m) {
    const month = MONTHS[m[1].slice(0, 4).toLowerCase()] ?? MONTHS[m[1].slice(0, 3).toLowerCase()];
    return month ? realDate(Number(m[3]), month, Number(m[2])) : null;
  }
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s.*)?$/.exec(text);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const year = Number(m[3]);
    // Day-first unless that cannot be a date and month-first can.
    return realDate(year, b, a) ?? realDate(year, a, b);
  }
  return null;
}

/** Today in Asia/Karachi (YYYY-MM-DD). */
export function importTodayPkt(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Name matching key: trimmed, spaces collapsed, case-insensitive. */
export function partyNameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

// ---------------------------------------------------------------------------
// CSV reading
// ---------------------------------------------------------------------------

/** Split CSV text into rows of cells (RFC-4180 quoting, CRLF or LF,
 *  BOM tolerated, comma / semicolon / tab delimiter sniffed from
 *  the first line). */
export function parseCsvRows(text: string): string[][] {
  const body = text.replace(/^\uFEFF/, "");
  const firstLine = body.split(/\r\n|\n|\r/, 1)[0] ?? "";
  const counts = [",", ";", "\t"].map(
    (d) => firstLine.split(d).length - 1,
  );
  const delimiter = [",", ";", "\t"][counts.indexOf(Math.max(...counts))] ?? ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (inQuotes) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === "") {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && body[i + 1] === "\n") i += 1;
      row.push(cell);
      cell = "";
      rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Heading map — export headings exactly, tolerant aliases around them
// ---------------------------------------------------------------------------

type FieldKey =
  | "name" | "phone" | "phone2" | "contactName" | "email" | "address"
  | "groupName" | "customerTypeName" | "rateType" | "creditLimit"
  | "balance" | "cardNo" | "date" | "type" | "payMode" | "ref"
  | "description" | "debit" | "credit" | "partyName" | "partyPhone";

const HEADING_FIELDS: Record<PartyImportKind, Record<string, FieldKey>> = {
  customers: {
    customer: "name",
    "customer name": "name",
    name: "name",
    phone: "phone",
    "phone no": "phone",
    mobile: "phone",
    "second phone": "phone2",
    phone2: "phone2",
    email: "email",
    address: "address",
    group: "groupName",
    "customer group": "groupName",
    "customer type": "customerTypeName",
    "rate type": "rateType",
    // The Custom Report Builder customers table calls the rate
    // type just "Type" (lib/retail-export builderCustomersExportTable).
    type: "rateType",
    "credit limit": "creditLimit",
    outstanding: "balance",
    "outstanding balance": "balance",
    balance: "balance",
    "card no": "cardNo",
    "card number": "cardNo",
  },
  suppliers: {
    supplier: "name",
    "supplier name": "name",
    name: "name",
    contact: "contactName",
    "contact name": "contactName",
    "contact person": "contactName",
    phone: "phone",
    "phone no": "phone",
    mobile: "phone",
    email: "email",
    address: "address",
    payable: "balance",
    "payable balance": "balance",
    balance: "balance",
  },
  "customer-ledger": {
    date: "date",
    type: "type",
    "pay mode": "payMode",
    "payment mode": "payMode",
    ref: "ref",
    "ref no": "ref",
    reference: "ref",
    description: "description",
    note: "description",
    debit: "debit",
    credit: "credit",
    customer: "partyName",
    "customer name": "partyName",
    phone: "partyPhone",
  },
  "supplier-ledger": {
    date: "date",
    type: "type",
    "pay mode": "payMode",
    "payment mode": "payMode",
    ref: "ref",
    "ref no": "ref",
    reference: "ref",
    description: "description",
    note: "description",
    debit: "debit",
    credit: "credit",
    supplier: "partyName",
    "supplier name": "partyName",
    phone: "partyPhone",
  },
};

const REQUIRED_FIELDS: Record<PartyImportKind, FieldKey[]> = {
  customers: ["name"],
  suppliers: ["name"],
  "customer-ledger": ["date", "debit", "credit"],
  "supplier-ledger": ["date", "debit", "credit"],
};

const EXPECTED_HEADINGS: Record<PartyImportKind, string> = {
  customers:
    "Customer, Phone, Second Phone, Email, Address, Group, Customer Type, Rate Type, Credit Limit (Rs), Outstanding (Rs), Card No.",
  suppliers: "Supplier, Contact, Phone, Email, Address, Payable (Rs)",
  "customer-ledger":
    "Date, Type, Pay Mode, Ref #, Description, Debit (Rs), Credit (Rs)",
  "supplier-ledger":
    "Date, Type, Pay Mode, Ref #, Description, Debit (Rs), Credit (Rs)",
};

interface HeadingRow {
  index: number;
  columns: Map<FieldKey, number>;
}

/** Find the table heading row, skipping any Excel heading block
 *  (shop name / title / subtitle / generated lines) above it. */
function findHeadingRow(
  kind: PartyImportKind,
  rows: readonly (readonly unknown[])[],
): HeadingRow | null {
  const fields = HEADING_FIELDS[kind];
  const required = REQUIRED_FIELDS[kind];
  const scan = Math.min(rows.length, 20);
  for (let i = 0; i < scan; i += 1) {
    const columns = new Map<FieldKey, number>();
    (rows[i] ?? []).forEach((cell, c) => {
      const field = fields[headingKey(cell)];
      // First column wins for a repeated heading.
      if (field && !columns.has(field)) columns.set(field, c);
    });
    if (required.every((f) => columns.has(f)) && columns.size >= 2) {
      return { index: i, columns };
    }
  }
  return null;
}

/** Party name + phone from a ledger Excel heading block:
 *  title "Customer Ledger (A-03) — Bilal Kiryana Store",
 *  subtitle "Bilal Kiryana Store · 03004445556 — All Time. …". */
function headingPartyOf(
  rows: readonly (readonly unknown[])[],
  headingIndex: number,
): { name: string; phone: string | null } | null {
  let name: string | null = null;
  let phone: string | null = null;
  for (let i = 0; i < headingIndex; i += 1) {
    const text = cellText((rows[i] ?? [])[0]);
    if (!text) continue;
    const title = /^(?:customer|supplier) ledger \(a-0[34]\)\s*[—-]\s*(.+)$/i.exec(text);
    if (title) {
      name = title[1].trim();
      continue;
    }
    // Subtitle: "<name>[ · <phone>] — <range>. …"
    const sub = /^(.+?)\s+—\s+/.exec(text);
    if (sub && /balance|debit|credit/i.test(text)) {
      const head = sub[1].trim();
      const dot = head.lastIndexOf(" · ");
      if (dot > 0) {
        const maybePhone = head.slice(dot + 3).trim();
        if (normalizePhone(maybePhone)) {
          phone = maybePhone;
          if (!name) name = head.slice(0, dot).trim();
          continue;
        }
      }
      if (!name) name = head;
    }
  }
  return name ? { name, phone } : null;
}

function isBlankRow(row: readonly unknown[]): boolean {
  return row.every((c) => cellText(c) === "");
}

// ---------------------------------------------------------------------------
// Row parsing
// ---------------------------------------------------------------------------

const RATE_TYPES = ["retail", "wholesale", "distributor", "none"] as const;

function parseDirectoryRows(
  kind: "customers" | "suppliers",
  rows: readonly (readonly unknown[])[],
): PartyImportParse<DirectoryImportRow> {
  const label = partyImportLabel(kind);
  const heading = findHeadingRow(kind, rows);
  if (!heading) {
    return {
      rows: [],
      errors: [
        {
          row: 0,
          message: `This file does not look like a ${label} export — the heading row was not found. Expected headings: ${EXPECTED_HEADINGS[kind]}. Export the file again and import that file.`,
        },
      ],
      warnings: [],
      headingParty: null,
      totalDataRows: 0,
    };
  }
  const get = (row: readonly unknown[], field: FieldKey): unknown => {
    const c = heading.columns.get(field);
    return c === undefined ? undefined : row[c];
  };
  const text = (row: readonly unknown[], field: FieldKey): string | null => {
    const v = cellText(get(row, field));
    return v === "" || v === "—" ? null : v;
  };
  const out: DirectoryImportRow[] = [];
  const errors: ImportRowError[] = [];
  let totalDataRows = 0;
  for (let i = heading.index + 1; i < rows.length; i += 1) {
    const row = rows[i] ?? [];
    if (isBlankRow(row)) continue;
    totalDataRows += 1;
    const rowNumber = i + 1;
    const name = text(row, "name");
    if (!name) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber}: ${kind === "customers" ? "Customer" : "Supplier"} name is missing — this row will not be imported.`,
      });
      continue;
    }
    if (name.length > 120) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber}: name is longer than 120 characters — shorten it and import again.`,
      });
      continue;
    }
    const phone = text(row, "phone");
    const phoneNormalized = phone ? normalizePhone(phone) : null;
    if (phone && !phoneNormalized) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber} (${name}): phone "${phone}" does not look like a valid phone number — fix it and import again.`,
      });
      continue;
    }
    const email = text(row, "email");
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber} (${name}): email "${email}" does not look valid — fix it or leave it empty.`,
      });
      continue;
    }
    const balance = parseImportMoneyPaisa(get(row, "balance"));
    if (balance && "error" in balance) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber} (${name}): ${kind === "customers" ? "Outstanding" : "Payable"} amount ${balance.error} — fix it and import again.`,
      });
      continue;
    }
    const creditLimit = parseImportMoneyPaisa(get(row, "creditLimit"));
    if (creditLimit && "error" in creditLimit) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber} (${name}): Credit Limit ${creditLimit.error} — fix it and import again.`,
      });
      continue;
    }
    if (creditLimit && creditLimit.paisa < 0) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber} (${name}): Credit Limit cannot be negative.`,
      });
      continue;
    }
    let rateType = text(row, "rateType")?.toLowerCase() ?? null;
    if (rateType !== null && !(RATE_TYPES as readonly string[]).includes(rateType)) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber} (${name}): Rate Type "${rateType}" is not one of Retail, Wholesale, Distributor, None.`,
      });
      continue;
    }
    if (kind === "suppliers") rateType = null;
    out.push({
      rowNumber,
      name,
      phone,
      phoneNormalized,
      phone2: text(row, "phone2"),
      contactName: text(row, "contactName"),
      email,
      address: text(row, "address"),
      groupName: text(row, "groupName"),
      customerTypeName: text(row, "customerTypeName"),
      rateType,
      creditLimitPaisa: creditLimit ? creditLimit.paisa : null,
      balancePaisa: balance ? balance.paisa : null,
      cardNo: text(row, "cardNo"),
    });
  }
  return { rows: out, errors, warnings: [], headingParty: null, totalDataRows };
}

function parseLedgerRows(
  kind: "customer-ledger" | "supplier-ledger",
  rows: readonly (readonly unknown[])[],
  today: string,
): PartyImportParse<LedgerImportRow> {
  const label = partyImportLabel(kind);
  const heading = findHeadingRow(kind, rows);
  if (!heading) {
    return {
      rows: [],
      errors: [
        {
          row: 0,
          message: `This file does not look like a ${label} export — the heading row was not found. Expected headings: ${EXPECTED_HEADINGS[kind]}. Export the file again and import that file.`,
        },
      ],
      warnings: [],
      headingParty: null,
      totalDataRows: 0,
    };
  }
  const get = (row: readonly unknown[], field: FieldKey): unknown => {
    const c = heading.columns.get(field);
    return c === undefined ? undefined : row[c];
  };
  const text = (row: readonly unknown[], field: FieldKey): string =>
    cellText(get(row, field));
  const out: LedgerImportRow[] = [];
  const errors: ImportRowError[] = [];
  let totalDataRows = 0;
  for (let i = heading.index + 1; i < rows.length; i += 1) {
    const row = rows[i] ?? [];
    if (isBlankRow(row)) continue;
    const rowNumber = i + 1;
    const type = text(row, "type");
    const dateText = text(row, "date");
    // The export's totals row and empty-report line are not entries.
    if (type.toLowerCase() === "total" && dateText === "") continue;
    if (/^no rows in this report\.?$/i.test(dateText)) continue;
    totalDataRows += 1;
    const date = parseImportDate(get(row, "date"));
    if (!date) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber}: date "${dateText || "(empty)"}" could not be read — use a date like 2026-11-18 or 18 Nov 2026.`,
      });
      continue;
    }
    if (date > today) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber}: date ${date} is in the future — a ledger entry cannot be dated ahead.`,
      });
      continue;
    }
    const debit = parseImportMoneyPaisa(get(row, "debit"));
    const credit = parseImportMoneyPaisa(get(row, "credit"));
    if ((debit && "error" in debit) || (credit && "error" in credit)) {
      const bad = debit && "error" in debit ? `Debit ${debit.error}` : `Credit ${(credit as { error: string }).error}`;
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber}: ${bad} — fix it and import again.`,
      });
      continue;
    }
    const debitPaisa = debit ? debit.paisa : 0;
    const creditPaisa = credit ? credit.paisa : 0;
    if (debitPaisa < 0 || creditPaisa < 0) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber}: Debit and Credit must be positive amounts — the column says the direction, never a minus sign.`,
      });
      continue;
    }
    if (debitPaisa === 0 && creditPaisa === 0) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber}: both Debit and Credit are empty — there is no amount to import.`,
      });
      continue;
    }
    if (debitPaisa > 0 && creditPaisa > 0) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber}: both Debit and Credit have amounts — one entry moves the balance one way only. Split it into two rows.`,
      });
      continue;
    }
    const partyName = text(row, "partyName") || null;
    const partyPhone = text(row, "partyPhone") || null;
    if (partyPhone && !normalizePhone(partyPhone)) {
      errors.push({
        row: rowNumber,
        message: `Row ${rowNumber}: phone "${partyPhone}" does not look like a valid phone number.`,
      });
      continue;
    }
    // An entry this import wrote re-exports with its note as the
    // Description ("Imported: <description> — Ref: <ref>") and a
    // fresh TX ref — unwrap it back to the original description +
    // ref so importing that file again still reads as duplicates,
    // never as new money.
    let ref = text(row, "ref") === "—" ? "" : text(row, "ref");
    let description =
      text(row, "description") === "—" ? "" : text(row, "description");
    const unwrapped = parseImportedLedgerNote(description);
    if (unwrapped) {
      description = unwrapped.description;
      if (unwrapped.ref) ref = unwrapped.ref;
    }
    out.push({
      rowNumber,
      date,
      type,
      payMode: text(row, "payMode"),
      ref,
      description,
      debitPaisa,
      creditPaisa,
      // Stored sign (see header): customer Debit raises the amount
      // to receive; supplier Credit raises the amount to pay.
      signedPaisa:
        kind === "customer-ledger"
          ? debitPaisa - creditPaisa
          : creditPaisa - debitPaisa,
      partyName,
      partyPhone,
    });
  }
  return {
    rows: out,
    errors,
    warnings: [],
    headingParty: headingPartyOf(rows, heading.index),
    totalDataRows,
  };
}

/**
 * Parse spreadsheet rows (an .xlsx sheet read as arrays, or CSV
 * rows from parseCsvRows) for one import kind. Heading-name based:
 * column order does not matter and the Excel heading block above
 * the table is skipped.
 */
export function parsePartyImportRows(
  kind: "customers" | "suppliers",
  rows: readonly (readonly unknown[])[],
  opts?: { today?: string },
): PartyImportParse<DirectoryImportRow>;
export function parsePartyImportRows(
  kind: "customer-ledger" | "supplier-ledger",
  rows: readonly (readonly unknown[])[],
  opts?: { today?: string },
): PartyImportParse<LedgerImportRow>;
export function parsePartyImportRows(
  kind: PartyImportKind,
  rows: readonly (readonly unknown[])[],
  opts?: { today?: string },
): PartyImportParse<DirectoryImportRow> | PartyImportParse<LedgerImportRow> {
  if (kind === "customers" || kind === "suppliers") {
    return parseDirectoryRows(kind, rows);
  }
  return parseLedgerRows(kind, rows, opts?.today ?? importTodayPkt());
}

/** Parse CSV text for one import kind. */
export function parsePartyImportCsv(
  kind: "customers" | "suppliers",
  text: string,
  opts?: { today?: string },
): PartyImportParse<DirectoryImportRow>;
export function parsePartyImportCsv(
  kind: "customer-ledger" | "supplier-ledger",
  text: string,
  opts?: { today?: string },
): PartyImportParse<LedgerImportRow>;
export function parsePartyImportCsv(
  kind: PartyImportKind,
  text: string,
  opts?: { today?: string },
): PartyImportParse<DirectoryImportRow> | PartyImportParse<LedgerImportRow> {
  return parsePartyImportRows(kind as never, parseCsvRows(text), opts);
}

// ---------------------------------------------------------------------------
// Directory plan — new / duplicate, opening balance only for new
// ---------------------------------------------------------------------------

export type DuplicateChoice = "skip" | "update";

export interface ExistingParty {
  id: string;
  name: string;
  phone: string | null;
  /** customers.phone_normalized when stored; suppliers normalize
   *  from phone here. */
  phoneNormalized?: string | null;
  cardNo?: string | null;
}

export interface DirectoryPlanItem {
  row: DirectoryImportRow;
  action: "create" | "skip-duplicate" | "update" | "error";
  /** Existing party id, or "new:<rowNumber>" when the match is a
   *  party an earlier row of this same file creates. */
  existingId: string | null;
  existingName: string | null;
  /** Opening entry to write (create only; 0 = none). */
  openingPaisa: number;
  /** File balance NOT applied because the party already exists
   *  (0 when none / zero). Reported, never silently dropped. */
  balanceSkippedPaisa: number;
  message: string | null;
  warnings: string[];
}

export interface DirectoryPlan {
  items: DirectoryPlanItem[];
  counts: {
    create: number;
    duplicate: number;
    update: number;
    error: number;
    openingTotalPaisa: number;
    balanceSkippedCount: number;
    balanceSkippedPaisa: number;
  };
}

/**
 * Plan a directory import against the parties already in the
 * branch/tenant. Match by phone first, else exact name
 * (case-insensitive). Rows earlier in the same file count as
 * existing for later rows, so a file can never create the same
 * party twice. The balance column becomes an opening entry ONLY
 * for a newly created party; for an existing party it is reported
 * as skipped and the live balance is never touched.
 */
export function planDirectoryImport(
  kind: "customers" | "suppliers",
  rows: readonly DirectoryImportRow[],
  existing: readonly ExistingParty[],
  choice: DuplicateChoice,
  opts?: { knownCustomerTypeNames?: ReadonlySet<string> },
): DirectoryPlan {
  const byPhone = new Map<string, ExistingParty>();
  const byName = new Map<string, ExistingParty>();
  const cardHolder = new Map<string, ExistingParty>();
  for (const p of existing) {
    const norm = p.phoneNormalized ?? (p.phone ? normalizePhone(p.phone) : null);
    if (norm && !byPhone.has(norm)) byPhone.set(norm, p);
    const key = partyNameKey(p.name);
    if (!byName.has(key)) byName.set(key, p);
    if (p.cardNo) cardHolder.set(p.cardNo.trim().toLowerCase(), p);
  }
  const items: DirectoryPlanItem[] = [];
  const counts = {
    create: 0,
    duplicate: 0,
    update: 0,
    error: 0,
    openingTotalPaisa: 0,
    balanceSkippedCount: 0,
    balanceSkippedPaisa: 0,
  };
  for (const row of rows) {
    const warnings: string[] = [];
    if (
      kind === "customers" &&
      row.customerTypeName &&
      opts?.knownCustomerTypeNames &&
      ![...opts.knownCustomerTypeNames].some(
        (n) => partyNameKey(n) === partyNameKey(row.customerTypeName as string),
      )
    ) {
      warnings.push(
        `Customer Type "${row.customerTypeName}" does not exist here — the customer will be imported without a type. Create the type first if you need it.`,
      );
    }
    const match =
      (row.phoneNormalized ? byPhone.get(row.phoneNormalized) : undefined) ??
      byName.get(partyNameKey(row.name)) ??
      null;
    // A card number held by a DIFFERENT customer blocks the row:
    // silently moving a member card would break counter scans.
    if (kind === "customers" && row.cardNo) {
      const holder = cardHolder.get(row.cardNo.trim().toLowerCase());
      if (holder && (!match || holder.id !== match.id)) {
        items.push({
          row,
          action: "error",
          existingId: match?.id ?? null,
          existingName: match?.name ?? null,
          openingPaisa: 0,
          balanceSkippedPaisa: 0,
          message: `Card No. ${row.cardNo} already belongs to ${holder.name} — this row will not be imported.`,
          warnings,
        });
        counts.error += 1;
        continue;
      }
    }
    if (!match) {
      const openingPaisa = row.balancePaisa ?? 0;
      items.push({
        row,
        action: "create",
        existingId: null,
        existingName: null,
        openingPaisa,
        balanceSkippedPaisa: 0,
        message: null,
        warnings,
      });
      counts.create += 1;
      counts.openingTotalPaisa += openingPaisa;
      const planned: ExistingParty = {
        id: `new:${row.rowNumber}`,
        name: row.name,
        phone: row.phone,
        phoneNormalized: row.phoneNormalized,
        cardNo: row.cardNo,
      };
      if (row.phoneNormalized && !byPhone.has(row.phoneNormalized)) {
        byPhone.set(row.phoneNormalized, planned);
      }
      if (!byName.has(partyNameKey(row.name))) {
        byName.set(partyNameKey(row.name), planned);
      }
      if (row.cardNo) {
        cardHolder.set(row.cardNo.trim().toLowerCase(), planned);
      }
      continue;
    }
    const balanceSkippedPaisa = row.balancePaisa ?? 0;
    if (balanceSkippedPaisa !== 0) {
      counts.balanceSkippedCount += 1;
      counts.balanceSkippedPaisa += balanceSkippedPaisa;
    }
    const action = choice === "update" ? "update" : "skip-duplicate";
    items.push({
      row,
      action,
      existingId: match.id,
      existingName: match.name,
      openingPaisa: 0,
      balanceSkippedPaisa,
      message:
        action === "update"
          ? `Already exists (${match.name}) — details will be updated from the file. The balance in the file will not be applied; the live balance stays as it is.`
          : `Already exists (${match.name}) — this row will be skipped. The balance in the file will not be applied; the live balance stays as it is.`,
      warnings,
    });
    counts.duplicate += 1;
    if (action === "update") counts.update += 1;
  }
  return { items, counts };
}

// ---------------------------------------------------------------------------
// Ledger plan — idempotent duplicate detection
// ---------------------------------------------------------------------------

/** The note written on an imported ledger entry. The description
 *  and ref ride in the note so a re-import (and the ledger screen)
 *  can see exactly where the entry came from. */
export function importedLedgerNote(row: {
  description: string;
  ref: string;
  type?: string;
}): string {
  const desc = row.description.trim();
  const ref = row.ref.trim();
  if (desc && ref) return `Imported: ${desc} — Ref: ${ref}`;
  if (desc) return `Imported: ${desc}`;
  if (ref) return `Imported: Ref: ${ref}`;
  const type = (row.type ?? "").trim();
  return type ? `Imported: ${type}` : "Imported";
}

/** Read an imported entry's note back into description + ref.
 *  Null when the note is not an import note. */
export function parseImportedLedgerNote(
  note: string | null | undefined,
): { description: string; ref: string } | null {
  const text = (note ?? "").trim();
  if (!/^imported:/i.test(text)) return null;
  const rest = text.replace(/^imported:\s*/i, "");
  const refMatch = /^(.*?)\s*—\s*Ref:\s*(.+)$/.exec(rest);
  if (refMatch) {
    return { description: refMatch[1].trim(), ref: refMatch[2].trim() };
  }
  const onlyRef = /^Ref:\s*(.+)$/.exec(rest);
  if (onlyRef) return { description: "", ref: onlyRef[1].trim() };
  return { description: rest.trim(), ref: "" };
}

function keyPart(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Duplicate key for one ledger row of one party: party + day +
 * Debit + Credit + Ref + Description, all as the export prints
 * them. The day only — an imported entry is stamped at noon, so
 * the exported time changes while the day never does.
 */
export function ledgerImportKey(args: {
  partyKey: string;
  date: string;
  debitPaisa: number;
  creditPaisa: number;
  ref: string;
  description: string;
}): string {
  return [
    args.partyKey,
    args.date,
    String(args.debitPaisa),
    String(args.creditPaisa),
    keyPart(args.ref === "—" ? "" : args.ref),
    keyPart(args.description === "—" ? "" : args.description),
  ].join("|");
}

/**
 * The duplicate key of an entry already in the ledger, computed
 * from its EXPORTED form (the same Debit/Credit split, Ref # and
 * plain Description partyLedgerExportTable prints) — so a file
 * exported from this party matches its own original entries, and
 * an earlier import matches through its note. `ref` is the
 * exported Ref # (bill ref / GRN no / TX ref / return no, "" when
 * the export prints a dash).
 */
export function existingLedgerEntryImportKey(args: {
  partyKind: LedgerPartyKind;
  partyKey: string;
  /** YYYY-MM-DD day of the entry (Asia/Karachi). */
  date: string;
  kind: string;
  signedPaisa: number;
  note: string | null;
  ref: string;
}): string {
  const { debit_paisa, credit_paisa } = ledgerDebitCredit(
    args.partyKind,
    args.signedPaisa,
  );
  const imported = parseImportedLedgerNote(args.note);
  if (imported) {
    return ledgerImportKey({
      partyKey: args.partyKey,
      date: args.date,
      debitPaisa: debit_paisa,
      creditPaisa: credit_paisa,
      ref: imported.ref || args.ref,
      description: imported.description,
    });
  }
  const description =
    plainLedgerEntryDescription({
      partyKind: args.partyKind,
      kind: args.kind,
      amountPaisa: args.signedPaisa,
      note: args.note,
    }) || "";
  return ledgerImportKey({
    partyKey: args.partyKey,
    date: args.date,
    debitPaisa: debit_paisa,
    creditPaisa: credit_paisa,
    ref: stripLedgerUuids(args.ref) || "",
    description,
  });
}

export interface LedgerPlanItem {
  row: LedgerImportRow;
  partyKey: string;
  action: "import" | "skip-duplicate";
}

export interface LedgerPlan {
  items: LedgerPlanItem[];
  counts: {
    import: number;
    duplicate: number;
    debitTotalPaisa: number;
    creditTotalPaisa: number;
    /** Net stored-amount change if committed (signed). */
    netSignedPaisa: number;
  };
}

/**
 * Plan a ledger import. `existingKeyCounts` is the multiset of
 * duplicate keys already in the ledger (existingLedgerEntryImportKey
 * per entry, scoped to the parties + branch being imported into).
 * Each file row that matches consumes one existing entry; rows
 * beyond the existing count import — so re-importing the same
 * exported ledger is all skipped, and importing it into a fresh
 * party imports every row and the balance ties the export total.
 */
export function planLedgerImport(
  rows: readonly { row: LedgerImportRow; partyKey: string }[],
  existingKeyCounts: ReadonlyMap<string, number>,
): LedgerPlan {
  const remaining = new Map(existingKeyCounts);
  const items: LedgerPlanItem[] = [];
  const counts = {
    import: 0,
    duplicate: 0,
    debitTotalPaisa: 0,
    creditTotalPaisa: 0,
    netSignedPaisa: 0,
  };
  for (const { row, partyKey } of rows) {
    const key = ledgerImportKey({
      partyKey,
      date: row.date,
      debitPaisa: row.debitPaisa,
      creditPaisa: row.creditPaisa,
      ref: row.ref,
      description: row.description,
    });
    const have = remaining.get(key) ?? 0;
    if (have > 0) {
      remaining.set(key, have - 1);
      items.push({ row, partyKey, action: "skip-duplicate" });
      counts.duplicate += 1;
    } else {
      items.push({ row, partyKey, action: "import" });
      counts.import += 1;
      counts.debitTotalPaisa += row.debitPaisa;
      counts.creditTotalPaisa += row.creditPaisa;
      counts.netSignedPaisa += row.signedPaisa;
    }
  }
  return { items, counts };
}
