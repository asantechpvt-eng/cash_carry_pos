// Unit checks for the stock-photo normalization (photo-providers.ts).
// Payloads are RECORDED SHAPES — trimmed copies of real API responses
// (Openverse /v1/images/, Pexels /v1/search) — so the tests need no
// network and no API key. Run: node --test lib/photo-providers.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  broadenPhotoQuery,
  mergePhotoRecords,
  normalizeOpenverse,
  normalizePexels,
  normalizePhotoQuery,
  normalizeWikimediaCommons,
  type SuggestedPhotoRecord,
} from "./photo-providers.ts";

// Trimmed from an Openverse response for q="zinger burger".
const OPENVERSE_SAMPLE = {
  result_count: 3,
  page_count: 1,
  results: [
    {
      id: "9f2c1c6e-0000-4000-8000-000000000001",
      title: "Chicken burger",
      foreign_landing_url: "https://www.flickr.com/photos/foodie/51234567890/",
      url: "https://live.staticflickr.com/65535/51234567890_abcdef1234_b.jpg",
      creator: "Jane Foodie",
      license: "by",
      license_version: "2.0",
      provider: "flickr",
      source: "flickr",
      thumbnail:
        "https://api.openverse.org/v1/images/9f2c1c6e-0000-4000-8000-000000000001/thumb/",
    },
    {
      id: "9f2c1c6e-0000-4000-8000-000000000002",
      title: "Burger on a plate",
      foreign_landing_url: "https://commons.wikimedia.org/wiki/File:Burger.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/b/b0/Burger.jpg/1280px-Burger.jpg",
      creator: null,
      license: "cc0",
      provider: "wikimedia",
      source: "wikimedia",
      // no thumbnail field — must fall back to url
    },
    {
      id: "9f2c1c6e-0000-4000-8000-000000000003",
      title: "Broken entry (http only — must be dropped)",
      foreign_landing_url: "http://example.com/photo",
      url: "http://insecure.example.com/burger.jpg",
      creator: "Nobody",
      provider: "flickr",
      source: "flickr",
    },
  ],
};

// Trimmed from a Pexels response for query="zinger burger".
const PEXELS_SAMPLE = {
  total_results: 2,
  photos: [
    {
      id: 1639557,
      url: "https://www.pexels.com/photo/1639557/",
      photographer: "Valeria Boltneva",
      src: {
        original:
          "https://images.pexels.com/photos/1639557/pexels-photo-1639557.jpeg",
        large2x:
          "https://images.pexels.com/photos/1639557/pexels-photo-1639557.jpeg?auto=compress&cs=tinysrgb&w=1260&h=750&dpr=2",
        large:
          "https://images.pexels.com/photos/1639557/pexels-photo-1639557.jpeg?auto=compress&cs=tinysrgb&w=1260&h=750&dpr=1",
        medium:
          "https://images.pexels.com/photos/1639557/pexels-photo-1639557.jpeg?auto=compress&cs=tinysrgb&w=350",
        small:
          "https://images.pexels.com/photos/1639557/pexels-photo-1639557.jpeg?auto=compress&cs=tinysrgb&w=175",
      },
      alt: "A burger on a wooden board",
    },
    {
      id: 9999999,
      url: "https://www.pexels.com/photo/9999999/",
      photographer: null,
      src: {
        original:
          "https://images.pexels.com/photos/9999999/pexels-photo-9999999.jpeg",
        // no large2x/large — full must fall back to original;
        // no medium/small — thumb must fall back to the full URL
      },
      alt: "",
    },
  ],
};

test("openverse: normalizes results, falls back, drops non-https", () => {
  const out = normalizeOpenverse(OPENVERSE_SAMPLE);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    provider: "openverse",
    thumbUrl:
      "https://api.openverse.org/v1/images/9f2c1c6e-0000-4000-8000-000000000001/thumb/",
    fullUrl: "https://live.staticflickr.com/65535/51234567890_abcdef1234_b.jpg",
    source: "Flickr",
    photographer: "Jane Foodie",
    pageUrl: "https://www.flickr.com/photos/foodie/51234567890/",
  });
  assert.equal(out[1].source, "Wikimedia Commons");
  assert.equal(out[1].photographer, null);
  assert.equal(out[1].thumbUrl, out[1].fullUrl); // thumbnail fallback
});

test("openverse: wikimedia originals route to an 800px rendition for download", () => {
  const payload = {
    results: [
      {
        // A real Commons original (6016px, multi-MB): as-is it could be
        // picked but never saved — the 2 MB gate rejects it at Confirm.
        url: "https://upload.wikimedia.org/wikipedia/commons/4/4b/KFC_-_Chicken_Zinger_Burger_-_Kolkata_2013-02-08_4443.JPG",
        source: "wikimedia",
        creator: "Biswarup Ganguly",
      },
      {
        // Already a rendition URL — passes through untouched.
        url: "https://upload.wikimedia.org/wikipedia/commons/thumb/b/b0/Burger.jpg/1280px-Burger.jpg",
        source: "wikimedia",
      },
      {
        // Non-raster original — untouched (the sniff gate's business).
        url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Diagram.svg",
        source: "wikimedia",
      },
    ],
  };
  const out = normalizeOpenverse(payload);
  assert.equal(out.length, 3);
  assert.equal(
    out[0].fullUrl,
    "https://commons.wikimedia.org/wiki/Special:FilePath/KFC_-_Chicken_Zinger_Burger_-_Kolkata_2013-02-08_4443.JPG?width=800",
  );
  assert.equal(
    out[1].fullUrl,
    "https://upload.wikimedia.org/wikipedia/commons/thumb/b/b0/Burger.jpg/1280px-Burger.jpg",
  );
  assert.equal(
    out[2].fullUrl,
    "https://upload.wikimedia.org/wikipedia/commons/a/ab/Diagram.svg",
  );
});

test("openverse: malformed payloads yield an empty list, never a throw", () => {
  assert.deepEqual(normalizeOpenverse(null), []);
  assert.deepEqual(normalizeOpenverse({}), []);
  assert.deepEqual(normalizeOpenverse({ results: "nope" }), []);
  assert.deepEqual(normalizeOpenverse({ results: [null, 42, {}] }), []);
});

test("pexels: prefers large2x for download, medium for the thumb", () => {
  const out = normalizePexels(PEXELS_SAMPLE);
  assert.equal(out.length, 2);
  assert.equal(out[0].provider, "pexels");
  assert.equal(out[0].source, "Pexels");
  assert.equal(out[0].photographer, "Valeria Boltneva");
  assert.ok(out[0].fullUrl.includes("dpr=2"));
  assert.ok(out[0].thumbUrl.includes("w=350"));
  assert.equal(out[0].pageUrl, "https://www.pexels.com/photo/1639557/");
  // Fallbacks on the sparse entry.
  assert.ok(out[1].fullUrl.endsWith("pexels-photo-9999999.jpeg"));
  assert.equal(out[1].thumbUrl, out[1].fullUrl);
  assert.equal(out[1].photographer, null);
});

test("pexels: malformed payloads yield an empty list, never a throw", () => {
  assert.deepEqual(normalizePexels(undefined), []);
  assert.deepEqual(normalizePexels({ photos: [{ src: {} }] }), []);
});

test("results are capped at 12", () => {
  const many = {
    results: Array.from({ length: 30 }, (_, i) => ({
      url: `https://cdn.example.com/img-${i}.jpg`,
      source: "flickr",
    })),
  };
  assert.equal(normalizeOpenverse(many).length, 12);
});

// Trimmed from a REAL Commons API response for
// gsrsearch="zinger burger filetype:bitmap" (Oct 2026): pages is a
// MAP keyed by pageid, order rides on `index`, the original `url`
// carries utm params, and Artist is an HTML snippet.
const COMMONS_SAMPLE = {
  query: {
    pages: {
      "200652044": {
        pageid: 200652044,
        ns: 6,
        title: "File:Zinger Burger Perth.jpg",
        index: 2,
        imageinfo: [
          {
            url: "https://upload.wikimedia.org/wikipedia/commons/e/ef/Zinger_Burger_Perth.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
            thumburl:
              "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/ef/Zinger_Burger_Perth.jpg/500px-Zinger_Burger_Perth.jpg",
            descriptionurl:
              "https://commons.wikimedia.org/wiki/File:Zinger_Burger_Perth.jpg",
            mime: "image/jpeg",
            extmetadata: {
              Artist: {
                value:
                  '<a href="//commons.wikimedia.org/wiki/User:Ronnie" title="User:Ronnie">Ronnie</a>',
              },
            },
          },
        ],
      },
      "111": {
        pageid: 111,
        ns: 6,
        title: "File:Karahi diagram.svg",
        index: 1,
        imageinfo: [
          {
            url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Karahi_diagram.svg",
            thumburl:
              "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Karahi_diagram.svg/500px-Karahi_diagram.svg.png",
            descriptionurl:
              "https://commons.wikimedia.org/wiki/File:Karahi_diagram.svg",
            mime: "image/svg+xml",
            extmetadata: { Artist: { value: "Drawer" } },
          },
        ],
      },
      "222": {
        pageid: 222,
        ns: 6,
        title: "File:No imageinfo page",
        index: 3,
      },
    },
  },
};

test("wikimedia: normalizes the pages map in index order, raster only", () => {
  const out = normalizeWikimediaCommons(COMMONS_SAMPLE);
  // The SVG page (index 1) is dropped as non-raster; the page with no
  // imageinfo is dropped; only the JPEG survives.
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], {
    provider: "wikimedia",
    thumbUrl:
      "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/ef/Zinger_Burger_Perth.jpg/500px-Zinger_Burger_Perth.jpg",
    fullUrl:
      "https://commons.wikimedia.org/wiki/Special:FilePath/Zinger_Burger_Perth.jpg?width=800",
    source: "Wikimedia Commons",
    photographer: "Ronnie", // HTML stripped from the Artist credit
    pageUrl: "https://commons.wikimedia.org/wiki/File:Zinger_Burger_Perth.jpg",
  });
});

test("wikimedia: malformed payloads yield an empty list, never a throw", () => {
  assert.deepEqual(normalizeWikimediaCommons(null), []);
  assert.deepEqual(normalizeWikimediaCommons({}), []);
  assert.deepEqual(normalizeWikimediaCommons({ query: { pages: null } }), []);
  assert.deepEqual(
    normalizeWikimediaCommons({ query: { pages: { "1": { index: 1 } } } }),
    [],
  );
});

test("query cleanup: collapse whitespace, trim, cap", () => {
  assert.equal(normalizePhotoQuery("  zinger   burger  "), "zinger burger");
  assert.equal(normalizePhotoQuery("karahi"), "karahi");
  assert.equal(normalizePhotoQuery("x".repeat(120)).length, 80);
});

test("broaden: drop the last word; null when nothing sensible to drop", () => {
  assert.equal(broadenPhotoQuery("zinger burger"), "zinger");
  assert.equal(broadenPhotoQuery("chicken tikka masala"), "chicken tikka");
  assert.equal(broadenPhotoQuery("  zinger   burger "), "zinger");
  assert.equal(broadenPhotoQuery("karahi"), null);
  assert.equal(broadenPhotoQuery("a b"), null); // remainder too short
});

function rec(fullUrl: string, pageUrl: string | null = null): SuggestedPhotoRecord {
  return {
    provider: "wikimedia",
    thumbUrl: fullUrl,
    fullUrl,
    source: "Wikimedia Commons",
    photographer: null,
    pageUrl,
  };
}

test("merge: round-robin across providers, dedupe by file and page, cap", () => {
  const a = [rec("https://x/1.jpg", "https://p/1"), rec("https://x/2.jpg")];
  const b = [
    rec("https://x/3.jpg"),
    rec("https://x/1.jpg", "https://p/9"), // same file as a[0] — dropped
    rec("https://x/4.jpg", "https://p/1"), // same PAGE as a[0] — dropped
  ];
  const merged = mergePhotoRecords([a, b], 24);
  assert.deepEqual(
    merged.map((r) => r.fullUrl),
    ["https://x/1.jpg", "https://x/3.jpg", "https://x/2.jpg"],
  );
  const capped = mergePhotoRecords([a, b], 2);
  assert.equal(capped.length, 2);
  assert.deepEqual(mergePhotoRecords([], 24), []);
});
