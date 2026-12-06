// Client-side CSV export: serialize rows with the same RFC-4180
// escaping the importer parses (lib/csv.ts toCsvValue) and hand the
// file to the browser as a download. Used by the list-page action bars
// (Inventory / Menu items / Customers) to export what is already on
// screen — no extra API round-trip, no server endpoint to gate.
import { toCsvValue } from "./csv";

export type CsvRow = readonly (string | number | null | undefined)[];

export function serializeCsv(rows: readonly CsvRow[]): string {
  return (
    rows
      .map((r) => r.map((c) => toCsvValue(c == null ? "" : String(c))).join(","))
      .join("\r\n") + "\r\n"
  );
}

export function downloadCsv(filename: string, rows: readonly CsvRow[]): void {
  // BOM prefix so Excel opens the file as UTF-8 (Urdu names survive).
  const blob = new Blob(["\uFEFF" + serializeCsv(rows)], {
    type: "text/csv;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
