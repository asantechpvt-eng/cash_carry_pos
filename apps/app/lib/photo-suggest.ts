// "Suggest image" — server side of the menu-item photo picker.
//
// Flow:
//   1. GET /api/menu/photo-suggest?q=… calls searchSuggestedPhotos().
//      Providers FAN OUT in parallel — Pexels when PEXELS_API_KEY is
//      set, plus the keyless Openverse and Wikimedia Commons APIs —
//      each on its own short timeout, merged round-robin. (The old
//      single-source design rode entirely on the anonymous Openverse
//      tier, which answers in 14–22 s or throttles outright; Commons
//      answers in ~1 s. One dead provider must never hang the picker.)
//      A thin result (< 6) retries once with the broadened query
//      (last word dropped). Results are cached in memory for 10
//      minutes, and each result is ALSO registered in a tenant-scoped
//      store under an opaque id.
//   2. The browser only ever receives { id, thumbUrl, source,
//      photographer, pageUrl } — NEVER the full image URL.
//   3. At item Confirm, the create/update route passes the id back
//      and resolveSuggestedPhoto() downloads THAT URL server-side,
//      verifies it exactly like an upload (content-type + magic bytes
//      + ≤2 MB), and stores it on the tenant media volume — the item
//      ends up with a LOCAL /api/media URL, never a hotlink.
//
// Why the id indirection (the SSRF story): a client-supplied URL would
// let any menu-writing session make the server fetch arbitrary
// addresses. Here the client can only name an id we minted during a
// search, and the id resolves to a URL the configured provider
// returned. On top of that: https only, a host allowlist for Pexels
// (images.pexels.com — the only host its API serves files from),
// https re-checked on every redirect hop (≤3), a hard byte cap read
// as a stream, and the magic-byte sniff as the final gate — the same
// gates uploads pass through in lib/media.ts.
//
// Both caches are per-process Maps (single app container per
// environment, like the rest of the app's in-memory state). A restart
// simply expires in-flight suggestions: the save then fails loudly
// with "pick it again", never silently.
import { randomUUID } from "node:crypto";
import { MAX_PHOTO_BYTES, sniffPhoto, storePhoto, type PhotoKind } from "@/lib/media";
import {
  broadenPhotoQuery,
  mergePhotoRecords,
  normalizeOpenverse,
  normalizePexels,
  normalizePhotoQuery,
  normalizeWikimediaCommons,
  type SuggestedPhotoRecord,
} from "@/lib/photo-providers";

export class PhotoSuggestError extends Error {
  readonly status: number;
  readonly userMessage: string;
  constructor(status: number, userMessage: string, detail?: string) {
    super(detail ?? userMessage);
    this.name = "PhotoSuggestError";
    this.status = status;
    this.userMessage = userMessage;
  }
}

/** What the browser is allowed to see about one suggestion. */
export interface PublicSuggestedPhoto {
  id: string;
  thumbUrl: string;
  source: string;
  photographer: string | null;
  pageUrl: string | null;
}

interface StoredSuggestion extends SuggestedPhotoRecord {
  id: string;
}

const SEARCH_CACHE_TTL_MS = 10 * 60_000;
const RECORD_TTL_MS = 30 * 60_000;
const RATE_LIMIT_MAX = 30; // searches per tenant per window
const RATE_LIMIT_WINDOW_MS = 5 * 60_000;
// Every provider gets its own short leash and the picker fans out, so
// the worst case is one leash for the exact query plus one for the
// broadened retry — ~10 s total, never an open-ended spinner.
const PROVIDER_TIMEOUT_MS = 5_000;
const BROADEN_BELOW = 6; // fewer merged results than this → retry broader
const MERGED_CAP = 24;
const DOWNLOAD_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

const searchCache = new Map<
  string,
  { at: number; photos: StoredSuggestion[] }
>();
const records = new Map<
  string,
  { tenantId: string; photo: StoredSuggestion; expiresAt: number }
>();
const rateHits = new Map<string, number[]>();

function pruneStores(now: number) {
  if (records.size > 500) {
    for (const [id, rec] of records) {
      if (rec.expiresAt <= now) records.delete(id);
    }
  }
  if (searchCache.size > 200) {
    for (const [key, hit] of searchCache) {
      if (now - hit.at > SEARCH_CACHE_TTL_MS) searchCache.delete(key);
    }
  }
}

function checkRateLimit(tenantId: string, now: number) {
  const hits = (rateHits.get(tenantId) ?? []).filter(
    (t) => now - t < RATE_LIMIT_WINDOW_MS,
  );
  if (hits.length >= RATE_LIMIT_MAX) {
    rateHits.set(tenantId, hits);
    throw new PhotoSuggestError(
      429,
      "Too many photo searches just now — wait a minute and try again.",
    );
  }
  hits.push(now);
  rateHits.set(tenantId, hits);
}

/**
 * One provider's answer. `answered` separates "the library responded"
 * (even with zero photos — a truthful empty) from "this source is
 * down/throttled/timed out" (its silence must not empty the grid, but
 * if EVERY source is silent the search itself has failed).
 */
interface ProviderOutcome {
  answered: boolean;
  records: SuggestedPhotoRecord[];
}

/** Fetch one provider, on its own leash. Never throws. */
async function fetchProviderJson(
  provider: string,
  url: string,
  headers: Record<string, string>,
): Promise<{ answered: boolean; json: unknown }> {
  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(
        `photo-suggest: ${provider} answered ${res.status} — continuing without it`,
      );
      return { answered: false, json: null };
    }
    return { answered: true, json: await res.json().catch(() => null) };
  } catch (err) {
    console.error(
      `photo-suggest: ${provider} unreachable (${err instanceof Error ? err.message : String(err)}) — continuing without it`,
    );
    return { answered: false, json: null };
  }
}

const PROVIDER_UA = "AsanTechPOS/1.0 (menu photo suggestions)";

async function searchPexels(
  query: string,
  apiKey: string,
): Promise<ProviderOutcome> {
  const url =
    "https://api.pexels.com/v1/search?per_page=12&query=" +
    encodeURIComponent(query);
  const { answered, json } = await fetchProviderJson("pexels", url, {
    Authorization: apiKey,
  });
  return { answered, records: answered ? normalizePexels(json) : [] };
}

async function searchOpenverse(query: string): Promise<ProviderOutcome> {
  const url =
    "https://api.openverse.org/v1/images/?page_size=12&filter_dead=false&q=" +
    encodeURIComponent(query);
  const { answered, json } = await fetchProviderJson("openverse", url, {
    "User-Agent": PROVIDER_UA,
  });
  return { answered, records: answered ? normalizeOpenverse(json) : [] };
}

async function searchWikimediaCommons(
  query: string,
): Promise<ProviderOutcome> {
  const params = new URLSearchParams({
    action: "query",
    generator: "search",
    gsrsearch: `${query} filetype:bitmap`,
    gsrnamespace: "6", // File:
    gsrlimit: "20",
    prop: "imageinfo",
    iiprop: "url|extmetadata|mime",
    iiurlwidth: "400",
    format: "json",
  });
  const { answered, json } = await fetchProviderJson(
    "wikimedia",
    `https://commons.wikimedia.org/w/api.php?${params.toString()}`,
    { "User-Agent": PROVIDER_UA },
  );
  return {
    answered,
    records: answered ? normalizeWikimediaCommons(json) : [],
  };
}

/**
 * Fan one query out to every configured provider IN PARALLEL and
 * merge what comes back. Total time is bounded by the single
 * per-provider timeout, however many sources are dead.
 */
async function searchAllProviders(
  query: string,
): Promise<{ answered: boolean; records: SuggestedPhotoRecord[] }> {
  const searches: Promise<ProviderOutcome>[] = [];
  const pexelsKey = process.env.PEXELS_API_KEY?.trim();
  if (pexelsKey) searches.push(searchPexels(query, pexelsKey));
  searches.push(searchOpenverse(query), searchWikimediaCommons(query));
  const outcomes = await Promise.all(searches);
  return {
    answered: outcomes.some((o) => o.answered),
    records: mergePhotoRecords(
      outcomes.map((o) => o.records),
      MERGED_CAP,
    ),
  };
}

/**
 * Search stock photos for the picker. Throws PhotoSuggestError with a
 * user-facing message (and HTTP status) on rate-limit/provider failure;
 * resolves to [] when the library answered but found nothing.
 */
export async function searchSuggestedPhotos(
  tenantId: string,
  rawQuery: string,
): Promise<PublicSuggestedPhoto[]> {
  const now = Date.now();
  pruneStores(now);
  checkRateLimit(tenantId, now);
  const query = normalizePhotoQuery(rawQuery);
  const cacheKey = query.toLowerCase();
  const cached = searchCache.get(cacheKey);
  let stored: StoredSuggestion[];
  if (cached && now - cached.at < SEARCH_CACHE_TTL_MS) {
    stored = cached.photos;
  } else {
    const first = await searchAllProviders(query);
    if (!first.answered) {
      // Every source is silent — a real failure, said plainly. (A
      // source that answers with zero photos is a truthful empty
      // grid instead, handled by the caller as "no photos found".)
      throw new PhotoSuggestError(
        502,
        "The photo library couldn't be reached — check the connection, or upload your own photo.",
      );
    }
    let found = first.records;
    if (found.length < BROADEN_BELOW) {
      // Thin pickings under the dish's exact name — retry once with
      // the last word dropped ("zinger burger" → "zinger") and merge
      // whatever the broader net catches.
      const broader = broadenPhotoQuery(query);
      if (broader) {
        const second = await searchAllProviders(broader);
        if (second.records.length > 0) {
          found = mergePhotoRecords([found, second.records], MERGED_CAP);
        }
      }
    }
    stored = found.map((photo) => ({ ...photo, id: randomUUID() }));
    searchCache.set(cacheKey, { at: now, photos: stored });
    for (const photo of stored) {
      records.set(photo.id, {
        tenantId,
        photo,
        expiresAt: now + RECORD_TTL_MS,
      });
    }
  }
  return stored.map((photo) => ({
    id: photo.id,
    thumbUrl: photo.thumbUrl,
    source: photo.source,
    photographer: photo.photographer,
    pageUrl: photo.pageUrl,
  }));
}

async function downloadVerified(url: string, provider: string): Promise<Buffer> {
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    throw new PhotoSuggestError(400, "That photo's address is not usable — pick another one.");
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== "https:") {
      throw new PhotoSuggestError(
        400,
        "That photo isn't served over a secure connection — pick another one.",
      );
    }
    if (provider === "pexels" && current.hostname !== "images.pexels.com") {
      throw new PhotoSuggestError(
        400,
        "That photo didn't come from the photo library — pick another one.",
      );
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(current, {
        redirect: "manual",
        signal: controller.signal,
        headers: { "User-Agent": "AsanTechPOS/1.0 (menu photo suggestions)" },
      });
    } catch (err) {
      throw new PhotoSuggestError(
        502,
        "Couldn't download that photo — pick another one, or upload your own.",
        `photo download failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location || hop === MAX_REDIRECTS) {
        throw new PhotoSuggestError(
          502,
          "Couldn't download that photo — pick another one, or upload your own.",
          `photo download: redirect dead-end at hop ${hop}`,
        );
      }
      current = new URL(location, current);
      continue;
    }
    if (!res.ok) {
      throw new PhotoSuggestError(
        502,
        "Couldn't download that photo — pick another one, or upload your own.",
        `photo download answered ${res.status}`,
      );
    }
    const contentType = (res.headers.get("content-type") ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (
      contentType !== "image/jpeg" &&
      contentType !== "image/png" &&
      contentType !== "image/webp"
    ) {
      throw new PhotoSuggestError(
        400,
        "That link didn't return a JPG, PNG or WebP photo — pick another one.",
        `photo download content-type: ${contentType || "(none)"}`,
      );
    }
    const declared = Number(res.headers.get("content-length") ?? NaN);
    if (Number.isFinite(declared) && declared > MAX_PHOTO_BYTES) {
      throw new PhotoSuggestError(
        400,
        "That photo is larger than 2 MB — pick another one.",
      );
    }
    // Stream with a hard cap (a lying content-length must not OOM us).
    const reader = res.body?.getReader();
    if (!reader) {
      throw new PhotoSuggestError(
        502,
        "Couldn't download that photo — pick another one, or upload your own.",
      );
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_PHOTO_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new PhotoSuggestError(
          400,
          "That photo is larger than 2 MB — pick another one.",
        );
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, total);
  }
  // Unreachable (the loop always returns or throws), but TS wants it.
  throw new PhotoSuggestError(502, "Couldn't download that photo — pick another one.");
}

/**
 * Redeem a suggestion id at item save time: download the photo the
 * picker chose, verify it like an upload, and store it on the tenant
 * media volume. Returns the local public path plus the record (for
 * the audit entry). Throws PhotoSuggestError — the caller must fail
 * the whole save with that message; nothing is stored on failure
 * except an orphaned file when the caller's own write fails later,
 * which the caller deletes (same pattern as the photo upload route).
 */
export interface ResolvedSuggestion {
  publicPath: string;
  photo: SuggestedPhotoRecord;
}

export async function resolveSuggestedPhoto(
  tenantId: string,
  suggestionId: string,
): Promise<ResolvedSuggestion> {
  const rec = records.get(suggestionId);
  if (!rec || rec.tenantId !== tenantId || rec.expiresAt <= Date.now()) {
    throw new PhotoSuggestError(
      400,
      "That suggested photo has expired — open Suggest image and pick it again.",
    );
  }
  const buf = await downloadVerified(rec.photo.fullUrl, rec.photo.provider);
  const kind: PhotoKind | null = sniffPhoto(buf);
  if (!kind) {
    throw new PhotoSuggestError(
      400,
      "That link didn't return a real JPG, PNG or WebP photo — pick another one.",
    );
  }
  const publicPath = await storePhoto(tenantId, buf, kind.ext);
  return { publicPath, photo: rec.photo };
}
