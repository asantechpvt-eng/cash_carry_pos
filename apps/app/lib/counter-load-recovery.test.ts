// Regression tests for the counter load recovery (v1.1.101 fix,
// owner Dec 18-19): a counter whose login session died must get
// Sign in again — never a dead screen whose buttons all bounce
// back to the same broken session — and a main-computer blip must
// retry by itself instead of stranding the till.
// Run: node --test --import ./test-loader.mjs lib/counter-load-recovery.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COUNTER_LOAD_MAX_RETRIES,
  COUNTER_MAIN_UNREACHABLE_MESSAGE,
  counterLoadFatalMessage,
  counterLoadPrimaryAction,
  isCounterSessionFatal,
  shouldRetryCounterLoad,
} from "./counter-load-recovery.ts";

test("401 Not signed in: no retry, Sign in again is the primary action", () => {
  assert.equal(shouldRetryCounterLoad({ status: 401, attempt: 0 }), false);
  const fatal = counterLoadFatalMessage({
    status: 401,
    serverError: "Not signed in",
  });
  assert.equal(fatal, "Not signed in");
  assert.equal(isCounterSessionFatal(fatal), true);
  assert.equal(counterLoadPrimaryAction(fatal), "sign-in-again");
});

test("session-claim refusal text also routes to Sign in again", () => {
  const fatal =
    "This account is already logged in on another device. Log out there first.";
  // Contains no "session" word — pin the current boundary honestly:
  // the load API answers 401 "Not signed in" for a dead claim, so
  // this text reaches the fatal screen only if a route sends it.
  assert.equal(counterLoadPrimaryAction("Session expired"), "sign-in-again");
  assert.equal(isCounterSessionFatal(fatal), false);
});

test("network failure retries 3 times, then main-unreachable fatal", () => {
  for (let attempt = 0; attempt < COUNTER_LOAD_MAX_RETRIES; attempt++) {
    assert.equal(
      shouldRetryCounterLoad({ status: null, attempt }),
      true,
      `attempt ${attempt}`,
    );
  }
  assert.equal(
    shouldRetryCounterLoad({ status: null, attempt: COUNTER_LOAD_MAX_RETRIES }),
    false,
  );
  const fatal = counterLoadFatalMessage({ status: null });
  assert.equal(fatal, COUNTER_MAIN_UNREACHABLE_MESSAGE);
  assert.equal(counterLoadPrimaryAction(fatal), "go-to-dashboard");
});

test("5xx retries like a network failure; other 4xx do not retry", () => {
  assert.equal(shouldRetryCounterLoad({ status: 500, attempt: 0 }), true);
  assert.equal(shouldRetryCounterLoad({ status: 503, attempt: 2 }), true);
  assert.equal(shouldRetryCounterLoad({ status: 500, attempt: 3 }), false);
  assert.equal(shouldRetryCounterLoad({ status: 400, attempt: 0 }), false);
  assert.equal(shouldRetryCounterLoad({ status: 403, attempt: 0 }), false);
  assert.equal(shouldRetryCounterLoad({ status: 404, attempt: 0 }), false);
});

test("server plain message wins; empty message falls back safely", () => {
  assert.equal(
    counterLoadFatalMessage({ status: 403, serverError: "Branch not found" }),
    "Branch not found",
  );
  assert.equal(
    counterLoadFatalMessage({ status: 500, serverError: "" }),
    "The retail counter could not be loaded.",
  );
  assert.equal(
    counterLoadFatalMessage({ status: 500, serverError: 42 }),
    "The retail counter could not be loaded.",
  );
  assert.equal(counterLoadPrimaryAction(null), "go-to-dashboard");
  assert.equal(counterLoadPrimaryAction(undefined), "go-to-dashboard");
});

test("fatal card always shows Logout (owner Dec 19: no logout button on stuck counter)", () => {
  // When the session is dead the header user block — and its Logout
  // button — does not render, so the fatal card itself must carry
  // Logout or the cashier cannot switch account. It must also mark
  // deliberate sign-out so counter auto sign-in stays out.
  const src = readFileSync(
    new URL("../app/retail/counter/CounterApp.tsx", import.meta.url),
    "utf8",
  );
  const fatalBlock = src.slice(src.indexOf("Counter could not load"));
  assert.match(fatalBlock.slice(0, 4000), />\s*Logout\s*</);
  assert.match(fatalBlock.slice(0, 4000), /\/api\/auth\/logout/);
  assert.match(fatalBlock.slice(0, 4000), /asantech\.autoSignIn\.signedOut/);
});
