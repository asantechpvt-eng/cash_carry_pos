// Stock-photo providers for the menu item "Suggest image" picker.
//
// This module is PURE: it only reshapes provider JSON into our
// normalized record. No fetches, no env reads, no app imports — so the
// normalization can be unit-tested with recorded payloads
// (photo-providers.test.ts) without a network or an API key. The
// server-side search/download/store flow lives in photo-suggest.ts.
//
// Normalized record notes:
//  - thumbUrl  — what the picker grid + form preview display.
//  - fullUrl   — the file the SERVER downloads at save time. It is
//    deliberately never sent to the browser (see photo-suggest.ts):
//    the client only ever holds an opaque suggestion id, so the
//    download path can only fetch URLs our own search issued.
//  - source    — human library name ("Pexels", "Flickr", …) shown as
//    the credit line in the picker, like the reference's "Source".
//  - pageUrl   — the photo's page on the source site (licence/credit).

export type PhotoProviderId = "openverse" | "pexels" | "wikimedia";

export interface SuggestedPhotoRecord {
  provider: PhotoProviderId;
  thumbUrl: string;
  fullUrl: string;
  source: string;
  photographer: string | null;
  pageUrl: string | null;
}

export const MAX_SUGGESTIONS = 12;

function httpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (!s.startsWith("https://")) return null;
  try {
    return new URL(s).toString();
  } catch {
    return null;
  }
}

function cleanText(value: unknown, max = 120): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s ? s.slice(0, max) : null;
}

/**
 * Commons extmetadata values (Artist above all) are HTML snippets —
 * '<a href="…">Jane</a>' — so the credit line needs the tags stripped
 * and the common entities decoded before it is display text.
 */
function stripHtmlText(value: unknown, max = 120): string | null {
  if (typeof value !== "string") return null;
  const s = value
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return s ? s.slice(0, max) : null;
}

// Openverse `source` values are lowercase slugs ("flickr", "wikimedia"…).
const OPENVVERSE_SOURCE_NAMES: Record<string, string> = {
  flickr: "Flickr",
  wikimedia: "Wikimedia Commons",
  stocksnap: "StockSnap",
  rawpixel: "Rawpixel",
  pexels: "Pexels",
  pixabay: "Pixabay",
  wordpress: "WordPress Photo Directory",
  openverse: "Openverse",
};

function openverseSourceName(slug: string | null): string {
  if (!slug) return "Openverse";
  const known = OPENVVERSE_SOURCE_NAMES[slug.toLowerCase()];
  if (known) return known;
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

/**
 * Wikimedia Commons originals are unbounded — a 6000px, multi-MB file
 * is normal there — far past the 2 MB cap every stored photo must
 * pass, so a suggestion pointing at the raw original could be picked
 * in the UI yet never saved (the download rejects it at Confirm;
 * caught by the staging battery, Oct 2026). Commons' Special:FilePath
 * serves a width-limited rendition of the same file and redirects to
 * it (the download path already follows ≤3 https redirects), so route
 * Commons downloads through it at 800px — the width uploads are
 * resized to. Non-raster originals (svg/tif) and URLs that already
 * name a rendition pass through untouched: the sniff gate rejects
 * the exotic formats loudly, as before.
 */
function wikimediaDownloadUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  if (u.hostname !== "upload.wikimedia.org") return url;
  const parts = u.pathname.split("/").filter(Boolean);
  // /wikipedia/commons/<h>/<hh>/<file> — the original-file layout.
  if (parts.length !== 5 || parts[0] !== "wikipedia" || parts[1] !== "commons") {
    return url;
  }
  const file = parts[4];
  if (!/\.(jpe?g|png)$/i.test(file)) return url;
  let name = file;
  try {
    name = decodeURIComponent(file);
  } catch {
    /* keep the raw segment */
  }
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(name)}?width=800`;
}

/**
 * Openverse GET /v1/images/ response:
 *   { results: [{ url, thumbnail, foreign_landing_url, creator,
 *                 source, provider, license, ... }] }
 * `url` is the image file on the source's own host; `thumbnail` is a
 * smaller rendition (falls back to `url` when absent). For Wikimedia
 * Commons the download URL is the 800px rendition, not the original
 * (see wikimediaDownloadUrl).
 */
export function normalizeOpenverse(payload: unknown): SuggestedPhotoRecord[] {
  const results =
    payload && typeof payload === "object"
      ? (payload as { results?: unknown }).results
      : undefined;
  if (!Array.isArray(results)) return [];
  const out: SuggestedPhotoRecord[] = [];
  for (const raw of results) {
    if (out.length >= MAX_SUGGESTIONS) break;
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const rawFullUrl = httpsUrl(r.url);
    if (!rawFullUrl) continue;
    const fullUrl = wikimediaDownloadUrl(rawFullUrl);
    const thumbUrl = httpsUrl(r.thumbnail) ?? fullUrl;
    out.push({
      provider: "openverse",
      thumbUrl,
      fullUrl,
      source: openverseSourceName(cleanText(r.source) ?? cleanText(r.provider)),
      photographer: cleanText(r.creator),
      pageUrl: httpsUrl(r.foreign_landing_url),
    });
  }
  return out;
}

/**
 * Pexels GET /v1/search response:
 *   { photos: [{ url, photographer, src: { original, large2x, large,
 *                medium, small, ... }, alt }] }
 * `src` files are all on images.pexels.com. The full download prefers
 * large2x (big enough for an 800px tile, far smaller than original).
 */
export function normalizePexels(payload: unknown): SuggestedPhotoRecord[] {
  const photos =
    payload && typeof payload === "object"
      ? (payload as { photos?: unknown }).photos
      : undefined;
  if (!Array.isArray(photos)) return [];
  const out: SuggestedPhotoRecord[] = [];
  for (const raw of photos) {
    if (out.length >= MAX_SUGGESTIONS) break;
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const src =
      r.src && typeof r.src === "object"
        ? (r.src as Record<string, unknown>)
        : {};
    const fullUrl =
      httpsUrl(src.large2x) ?? httpsUrl(src.large) ?? httpsUrl(src.original);
    if (!fullUrl) continue;
    const thumbUrl =
      httpsUrl(src.medium) ?? httpsUrl(src.small) ?? fullUrl;
    out.push({
      provider: "pexels",
      thumbUrl,
      fullUrl,
      source: "Pexels",
      photographer: cleanText(r.photographer),
      pageUrl: httpsUrl(r.url),
    });
  }
  return out;
}

/**
 * Wikimedia Commons API (action=query, generator=search over File:
 * pages, prop=imageinfo) response:
 *   { query: { pages: { "<pageid>": { title, index, imageinfo:
 *     [{ url, thumburl, descriptionurl, mime,
 *        extmetadata: { Artist: { value } } }] } } } }
 * `pages` is a MAP, not an array — the search-relevance order rides
 * on each page's `index`. `url` is the original on
 * upload.wikimedia.org (with utm query params the API adds — stripped
 * here), so the download URL goes through the same 800px
 * Special:FilePath rendition as Openverse-sourced Commons files.
 * Only raster photos the save path can verify are kept (jpg/png/webp
 * by mime, falling back to the file extension when mime is absent).
 */
export function normalizeWikimediaCommons(
  payload: unknown,
): SuggestedPhotoRecord[] {
  const pages =
    payload && typeof payload === "object"
      ? (payload as { query?: { pages?: unknown } }).query?.pages
      : undefined;
  if (!pages || typeof pages !== "object") return [];
  const rows = Object.values(pages as Record<string, unknown>).filter(
    (p): p is Record<string, unknown> => !!p && typeof p === "object",
  );
  rows.sort((a, b) => {
    const ia = typeof a.index === "number" ? a.index : Number.MAX_SAFE_INTEGER;
    const ib = typeof b.index === "number" ? b.index : Number.MAX_SAFE_INTEGER;
    return ia - ib;
  });
  const out: SuggestedPhotoRecord[] = [];
  for (const page of rows) {
    if (out.length >= MAX_SUGGESTIONS) break;
    const infos = Array.isArray(page.imageinfo) ? page.imageinfo : [];
    const ii =
      infos[0] && typeof infos[0] === "object"
        ? (infos[0] as Record<string, unknown>)
        : null;
    if (!ii) continue;
    let rawFull = httpsUrl(ii.url);
    if (!rawFull) continue;
    try {
      const u = new URL(rawFull);
      u.search = "";
      u.hash = "";
      rawFull = u.toString();
    } catch {
      /* keep the URL as returned */
    }
    const mime = cleanText(ii.mime)?.toLowerCase() ?? null;
    const raster = mime
      ? ["image/jpeg", "image/png", "image/webp"].includes(mime)
      : /\.(jpe?g|png|webp)(\?|$)/i.test(rawFull);
    if (!raster) continue;
    const fullUrl = wikimediaDownloadUrl(rawFull);
    const thumbUrl = httpsUrl(ii.thumburl) ?? fullUrl;
    const ext =
      ii.extmetadata && typeof ii.extmetadata === "object"
        ? (ii.extmetadata as Record<string, unknown>)
        : {};
    const artist =
      ext.Artist && typeof ext.Artist === "object"
        ? (ext.Artist as Record<string, unknown>).value
        : null;
    out.push({
      provider: "wikimedia",
      thumbUrl,
      fullUrl,
      source: "Wikimedia Commons",
      photographer: stripHtmlText(artist),
      pageUrl: httpsUrl(ii.descriptionurl),
    });
  }
  return out;
}

/** Whitespace/length cleanup shared by the route and the picker. */
export function normalizePhotoQuery(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 80);
}

/**
 * The broadened retry for a thin search: drop the LAST word
 * ("zinger burger" → "zinger", "chicken tikka masala" →
 * "chicken tikka"). Returns null when there is nothing sensible to
 * drop (a single word, or the remainder would be < 2 characters).
 */
export function broadenPhotoQuery(query: string): string | null {
  const words = normalizePhotoQuery(query).split(" ").filter(Boolean);
  if (words.length < 2) return null;
  const broad = words.slice(0, -1).join(" ");
  return broad.length >= 2 ? broad : null;
}

/**
 * Merge per-provider lists into one grid: ROUND-ROBIN across the
 * lists (so no single source fills the whole grid), deduped by the
 * download URL and by the source page URL (the same Commons file
 * arrives from both Openverse and Commons direct, under the same
 * Special:FilePath rendition URL). Capped at `cap`.
 */
export function mergePhotoRecords(
  lists: SuggestedPhotoRecord[][],
  cap = 24,
): SuggestedPhotoRecord[] {
  const seen = new Set<string>();
  const out: SuggestedPhotoRecord[] = [];
  const longest = lists.reduce((m, l) => Math.max(m, l.length), 0);
  for (let i = 0; i < longest && out.length < cap; i++) {
    for (const list of lists) {
      if (out.length >= cap) break;
      const rec = list[i];
      if (!rec) continue;
      if (seen.has(rec.fullUrl)) continue;
      if (rec.pageUrl && seen.has(rec.pageUrl)) continue;
      seen.add(rec.fullUrl);
      if (rec.pageUrl) seen.add(rec.pageUrl);
      out.push(rec);
    }
  }
  return out;
}
