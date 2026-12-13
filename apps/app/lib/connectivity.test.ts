import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyUnreachable,
  fetchWithRetries,
} from "./connectivity.ts";

test("classifyUnreachable: browser offline is 'browser', otherwise 'server'", () => {
  assert.equal(classifyUnreachable(true), "browser");
  assert.equal(classifyUnreachable(false), "server");
});

test("fetchWithRetries: succeeds first try with one call", async () => {
  let calls = 0;
  const res = { ok: true } as Response;
  const out = await fetchWithRetries("/api/me", undefined, {
    fetchFn: (async () => {
      calls += 1;
      return res;
    }) as typeof fetch,
    sleep: async () => {},
  });
  assert.equal(out, res);
  assert.equal(calls, 1);
});

test("fetchWithRetries: retries failures, then returns the success", async () => {
  let calls = 0;
  const sleeps: number[] = [];
  const res = { ok: true } as Response;
  const out = await fetchWithRetries("/api/me", undefined, {
    attempts: 3,
    fetchFn: (async () => {
      calls += 1;
      if (calls < 3) throw new TypeError("Failed to fetch");
      return res;
    }) as typeof fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  assert.equal(out, res);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [800, 1600]);
});

test("fetchWithRetries: throws the last error after all attempts fail", async () => {
  let calls = 0;
  const last = new TypeError("Failed to fetch");
  await assert.rejects(
    fetchWithRetries("/api/me", undefined, {
      attempts: 3,
      fetchFn: (async () => {
        calls += 1;
        throw last;
      }) as typeof fetch,
      sleep: async () => {},
    }),
    (e: unknown) => e === last,
  );
  assert.equal(calls, 3);
});

test("fetchWithRetries: an HTTP 5xx is returned, never retried", async () => {
  let calls = 0;
  const res = { ok: false, status: 503 } as Response;
  const out = await fetchWithRetries("/api/me", undefined, {
    fetchFn: (async () => {
      calls += 1;
      return res;
    }) as typeof fetch,
    sleep: async () => {},
  });
  assert.equal(out, res);
  assert.equal(calls, 1);
});

test("fetchWithRetries: a hanging fetch times out per attempt and retries", async () => {
  let calls = 0;
  await assert.rejects(
    fetchWithRetries("/api/me", undefined, {
      attempts: 2,
      timeoutMs: 10,
      fetchFn: ((input: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          calls += 1;
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation timed out.", "TimeoutError")),
          );
        })) as typeof fetch,
      sleep: async () => {},
    }),
    (e: unknown) => e instanceof DOMException && e.name === "TimeoutError",
  );
  assert.equal(calls, 2);
});

import { recordProbeFailure, OFFLINE_FAILURES_TO_DECLARE } from "./connectivity.ts";

test("recordProbeFailure: one failure never declares, sustained does", () => {
  const first = recordProbeFailure(0);
  assert.equal(first.failures, 1);
  assert.equal(first.declare, false);
  let streak = first.failures;
  let verdict = first;
  while (!verdict.declare) {
    verdict = recordProbeFailure(streak);
    streak = verdict.failures;
  }
  assert.equal(streak, OFFLINE_FAILURES_TO_DECLARE);
  assert.equal(recordProbeFailure(streak).declare, true);
});
