import assert from "node:assert/strict";
import test from "node:test";
import {
  API_GET_TIMEOUT_MS,
  API_LONG_TIMEOUT_MS,
  API_TIMEOUT_MESSAGE,
  API_WRITE_TIMEOUT_MS,
  api,
  isNetworkFailure,
} from "./client.ts";

// Owner Dec 23, 2026: Counter 2 mouse load icon chal raha, gaib
// nahi ho raha. Hung request kabhi settle nahi hoti thi, busy
// state hamesha rehta tha. Ab har api() call timeout par throw
// karti hai taake loading reset ho.
test("api timeouts are bounded and plain English", () => {
  assert.ok(API_GET_TIMEOUT_MS > 0 && API_GET_TIMEOUT_MS <= 30_000);
  assert.ok(API_WRITE_TIMEOUT_MS > 0 && API_WRITE_TIMEOUT_MS <= 45_000);
  assert.equal(
    API_TIMEOUT_MESSAGE,
    "The server did not answer. Please try again.",
  );
});

test("timeout counts as network failure for calm error text", () => {
  const err = new Error(API_TIMEOUT_MESSAGE);
  err.name = "TimeoutError";
  assert.equal(isNetworkFailure(err), true);
});

// Owner live Dec 24, 2026: the data reset page hit the 45 s write
// timeout, showed "server did not answer", and the owner retried —
// while the server finished the reset and committed it. Long
// operations get a long bound so the page waits for the real
// answer, and a per-call override exists for them.
test("long operations get a minutes-long timeout bound", () => {
  assert.ok(API_LONG_TIMEOUT_MS >= 10 * 60_000);
});

test("api honours a per-call timeout override", async () => {
  const originalFetch = globalThis.fetch;
  // A server that answers after 120 ms: too slow for a 20 ms
  // override (must time out), fine for a 5 s one (must succeed).
  globalThis.fetch = (async (_input: unknown, init?: { signal?: AbortSignal }) => {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, 120);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(t);
        reject(new Error("aborted"));
      });
    });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    await assert.rejects(
      api("/slow", { method: "POST", timeoutMs: 20 }),
      (e: unknown) => e instanceof Error && e.name === "TimeoutError",
    );
    const data = await api<{ ok: boolean }>("/slow", {
      method: "POST",
      timeoutMs: 5_000,
    });
    assert.equal(data.ok, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
