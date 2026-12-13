// Custom Report Builder export shaping (owner Dec 14, 2026:
// "report builder mn hr kism ki report ham generate kr skyn" +
// "waha sy report bna k print krty wkt design bilkul perfect ay
// or cards [na] ay" — every kind of report from the builder, and
// the print/download carries ONLY the report).
//
// The builder preview and the server download must be the SAME
// report: the columns ticked, the group-by, the sort and the
// search typed on screen are applied to the export table here,
// generically, by column key — so every dataset (old and new)
// honours them without a per-kind branch. Title/subtitle are the
// builder's own (dataset label + date/filter line only — never a
// description paragraph, never summary cards).
import type { ExportColumn, ExportTable } from "./retail-export.ts";

export interface BuilderExportOptions {
  /** Ticked column keys, in display order. Empty = all columns. */
  cols?: string[];
  /** Column key to group rows by (sums the numeric columns). */
  groupBy?: string | null;
  sortBy?: string | null;
  sortDir?: "asc" | "desc";
  /** Free-text search — a row stays when any cell contains it. */
  search?: string;
  title?: string;
  subtitle?: string;
}

const NUMERIC = new Set(["money", "int", "qty"]);

function num(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : (value as number);
  return Number.isFinite(n) ? n : 0;
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

/** Parse + bound the builder params off an export URL. */
export function parseBuilderExportOptions(
  params: URLSearchParams,
): BuilderExportOptions {
  const clean = (v: string | null, max: number) =>
    v === null ? undefined : v.slice(0, max);
  const colsRaw = clean(params.get("cols"), 600);
  return {
    cols: colsRaw
      ? colsRaw.split(",").map((c) => c.trim()).filter(Boolean).slice(0, 40)
      : undefined,
    groupBy: clean(params.get("group_by"), 80) || null,
    sortBy: clean(params.get("sort_by"), 80) || null,
    sortDir: params.get("sort_dir") === "desc" ? "desc" : "asc",
    search: clean(params.get("search"), 120),
    title: clean(params.get("report_title"), 120),
    subtitle: clean(params.get("report_subtitle"), 240),
  };
}

export function applyBuilderExportOptions(
  table: ExportTable,
  opts: BuilderExportOptions,
): ExportTable {
  let columns: ExportColumn[] = table.columns;
  let rows: unknown[][] = table.rows.map((r) => [...r]);
  let totals: unknown[] | undefined = table.totals
    ? [...table.totals]
    : undefined;

  // Search first, on the full row, so a hidden column can still
  // match (the preview searches every field the same way).
  const needle = (opts.search ?? "").trim().toLowerCase();
  if (needle) {
    rows = rows.filter((r) =>
      r.some((c) => cellText(c).toLowerCase().includes(needle)),
    );
    totals = undefined; // recomputed below from the kept rows
  }

  // Group by one column: group value + row count + a sum per
  // numeric column (percent columns drop — a summed percent is a
  // lie). Totals are the sums over every grouped row.
  const groupIdx = opts.groupBy
    ? columns.findIndex((c) => c.key === opts.groupBy)
    : -1;
  if (groupIdx >= 0) {
    // Rates/averages/limits/days never sum — a grouped total of
    // them is a lie, so they drop out of the grouped report.
    const NO_SUM = /days since|margin|\brate\b|unit cost|avg|average|limit/i;
    const numericIdx = columns
      .map((c, i) => ({ c, i }))
      .filter(
        ({ c, i }) =>
          i !== groupIdx && NUMERIC.has(c.format ?? "") && !NO_SUM.test(c.header),
      )
      .map(({ i }) => i);
    const groups = new Map<string, { count: number; sums: number[] }>();
    for (const r of rows) {
      const key = cellText(r[groupIdx]) || "—";
      const g = groups.get(key) ?? {
        count: 0,
        sums: numericIdx.map(() => 0),
      };
      g.count += 1;
      numericIdx.forEach((ci, k) => {
        // Round to 3dp so qty sums never print float dust
        // (41551.664000000004) in CSV/PDF/Excel.
        g.sums[k] = Math.round((g.sums[k] + num(r[ci])) * 1000) / 1000;
      });
      groups.set(key, g);
    }
    const groupCol = columns[groupIdx];
    columns = [
      { key: groupCol.key, header: groupCol.header },
      { key: "row_count", header: "Rows", format: "int" },
      ...numericIdx.map((i) => columns[i]),
    ];
    rows = [...groups.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([key, g]) => [key, g.count, ...g.sums]);
    totals = [
      "Total",
      rows.reduce((s, r) => s + num(r[1]), 0),
      ...numericIdx.map((_, k) =>
        rows.reduce((s, r) => s + num(r[2 + k]), 0),
      ),
    ];
  }

  // Ticked columns (after grouping, so group sums can be unticked
  // too; the group column itself always stays).
  if (opts.cols && opts.cols.length > 0) {
    const keep = columns
      .map((c, i) => ({ c, i }))
      .filter(
        ({ c }, pos) =>
          opts.cols!.includes(c.key) || (groupIdx >= 0 && pos === 0),
      );
    if (keep.length > 0 && keep.length < columns.length) {
      rows = rows.map((r) => keep.map(({ i }) => r[i]));
      totals = totals ? keep.map(({ i }) => totals![i]) : undefined;
      columns = keep.map(({ c }) => c);
    }
  }

  // Sort (grouped rows arrive name-sorted; an explicit sort wins).
  const sortIdx = opts.sortBy
    ? columns.findIndex((c) => c.key === opts.sortBy)
    : -1;
  if (sortIdx >= 0) {
    const dir = opts.sortDir === "desc" ? -1 : 1;
    const numeric = NUMERIC.has(columns[sortIdx].format ?? "");
    rows = [...rows].sort((a, b) => {
      const cmp = numeric
        ? num(a[sortIdx]) - num(b[sortIdx])
        : cellText(a[sortIdx]).localeCompare(cellText(b[sortIdx]));
      return cmp * dir;
    });
  }

  // A search narrowed the rows but no group recomputed the totals:
  // sum the numeric columns over the kept rows so the totals band
  // always ties the rows above it.
  if (needle && groupIdx < 0) {
    totals = columns.map((c, i) =>
      i === 0
        ? "Total"
        : NUMERIC.has(c.format ?? "")
          ? rows.reduce((s, r) => s + num(r[i]), 0)
          : "",
    );
  }

  return {
    ...table,
    title: opts.title?.trim() ? opts.title.trim() : table.title,
    // Builder downloads carry the date/filter line only — the
    // source report's description paragraph never rides along.
    subtitle: opts.subtitle?.trim() ? opts.subtitle.trim() : undefined,
    columns,
    rows,
    totals,
    rowFlags: undefined,
  };
}
