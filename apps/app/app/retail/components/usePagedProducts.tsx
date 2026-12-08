"use client";

// (speed round 3, owner Dec 8 "Hr ak ak tab foran khulni chaye")
// Shared server-paged product list for the whole-catalog edit
// screens (Prices, Branch Prices, Labels, Receive): one 100-row
// page + server search through GET /api/retail/products?light=1,
// the same shape Products/Stock/Schemes already use. The screen
// keeps its own selection/edit state keyed by product id, so
// paging or searching never loses an unsaved edit.

import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet } from "@/lib/client";
import { btnGhostCls } from "../../components/ui";

export const PRODUCT_PAGE_SIZE = 100;

export interface PagedProducts<T> {
  rows: T[];
  total: number;
  loaded: boolean;
  page: number;
  setPage: (page: number) => void;
  search: string;
  setSearch: (search: string) => void;
  reload: () => void;
}

/** Extra query params a screen pins on every page fetch
 *  (e.g. { bins: "1" } for Barcode Labels). */
export function usePagedProducts<T extends { id: string }>(
  extraParams?: Record<string, string>,
  onError?: (message: string) => void,
): PagedProducts<T> {
  const [rows, setRows] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const seqRef = useRef(0);
  const extraKey = JSON.stringify(extraParams ?? {});

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);
  // A new search restarts at page 1.
  useEffect(() => {
    setPage(0);
  }, [debouncedSearch]);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const params = new URLSearchParams({
        light: "1",
        totals: "0",
        limit: String(PRODUCT_PAGE_SIZE),
        offset: String(page * PRODUCT_PAGE_SIZE),
        ...(JSON.parse(extraKey) as Record<string, string>),
      });
      if (debouncedSearch) params.set("q", debouncedSearch);
      const data = await apiGet<{ products: T[]; total: number }>(
        `/api/retail/products?${params.toString()}`,
      );
      if (seq !== seqRef.current) return;
      setRows(data.products ?? []);
      setTotal(data.total ?? 0);
      // A page emptied by edits steps back one page.
      if ((data.products ?? []).length === 0 && page > 0 && (data.total ?? 0) > 0) {
        setPage(page - 1);
      }
    } catch (e) {
      if (seq !== seqRef.current) return;
      onError?.(e instanceof Error ? e.message : "Failed to load products");
    } finally {
      if (seq === seqRef.current) setLoaded(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, debouncedSearch, extraKey, reloadTick]);

  useEffect(() => {
    void load();
  }, [load]);

  return {
    rows,
    total,
    loaded,
    page,
    setPage,
    search,
    setSearch,
    reload: () => setReloadTick((t) => t + 1),
  };
}

/** Fetch every product matching a search, in 500-row pages — only
 *  on an explicit user action (e.g. "Select all shown" on Prices),
 *  never on screen open. */
export async function fetchAllMatchingProducts<T extends { id: string }>(
  search: string,
  extraParams?: Record<string, string>,
): Promise<T[]> {
  const out: T[] = [];
  let offset = 0;
  for (;;) {
    const params = new URLSearchParams({
      light: "1",
      totals: "0",
      limit: "500",
      offset: String(offset),
      ...(extraParams ?? {}),
    });
    if (search.trim()) params.set("q", search.trim());
    const data = await apiGet<{ products: T[]; total: number }>(
      `/api/retail/products?${params.toString()}`,
    );
    out.push(...(data.products ?? []));
    offset += (data.products ?? []).length;
    if (offset >= (data.total ?? 0) || (data.products ?? []).length === 0) break;
  }
  return out;
}

/** Fetch specific products by id (chunked at the API's 500 cap). */
export async function fetchProductsByIds<T extends { id: string }>(
  ids: readonly string[],
  extraParams?: Record<string, string>,
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const params = new URLSearchParams({
      light: "1",
      totals: "0",
      ids: ids.slice(i, i + 500).join(","),
      ...(extraParams ?? {}),
    });
    const data = await apiGet<{ products: T[] }>(
      `/api/retail/products?${params.toString()}`,
    );
    out.push(...(data.products ?? []));
  }
  return out;
}

/** Exact code lookup (SKU / barcode / alt-barcode / unit barcode),
 *  chunked at the API's 1000 cap. */
export async function fetchProductsByCodes<T extends { id: string }>(
  codes: readonly string[],
  extraParams?: Record<string, string>,
): Promise<T[]> {
  const out: T[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < codes.length; i += 1000) {
    const params = new URLSearchParams({
      light: "1",
      totals: "0",
      codes: codes.slice(i, i + 1000).join(","),
      ...(extraParams ?? {}),
    });
    const data = await apiGet<{ products: T[] }>(
      `/api/retail/products?${params.toString()}`,
    );
    for (const p of data.products ?? []) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        out.push(p);
      }
    }
  }
  return out;
}

/** The Products-screen pager, shared: ← Previous / Showing x–y of
 *  N / Next →. Renders nothing when everything fits one page. */
export function ProductPager({
  page,
  total,
  onPage,
}: {
  page: number;
  total: number;
  onPage: (page: number) => void;
}) {
  if (total <= PRODUCT_PAGE_SIZE) return null;
  return (
    <div className="mt-3 flex items-center justify-center gap-3 text-xs text-muted">
      <button
        type="button"
        className={btnGhostCls}
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
      >
        ← Previous
      </button>
      <span>
        Showing {page * PRODUCT_PAGE_SIZE + 1}–
        {Math.min((page + 1) * PRODUCT_PAGE_SIZE, total)} of {total}
      </span>
      <button
        type="button"
        className={btnGhostCls}
        disabled={(page + 1) * PRODUCT_PAGE_SIZE >= total}
        onClick={() => onPage(page + 1)}
      >
        Next →
      </button>
    </div>
  );
}
