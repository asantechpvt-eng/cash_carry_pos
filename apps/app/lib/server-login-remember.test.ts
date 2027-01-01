import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// (Owner Jan 1 2027, item 5, point 3) The Server tab remembers
// its login on the main computer: a Server account sign-in is
// always issued as the long remembered session, so the tab is
// found signed in when the software opens. Other accounts keep
// the login form's own remember choice.
const routeSrc = readFileSync(
  join(process.cwd(), "app/api/auth/login/route.ts"),
  "utf8",
);
const authSrc = readFileSync(join(process.cwd(), "lib/auth.ts"), "utf8");

test("the login route forces the remembered session for the server account only", () => {
  assert.match(routeSrc, /const effectiveRemember = remember \|\| isServerAccount;/);
  assert.match(routeSrc, /remember: effectiveRemember,/);
  assert.match(routeSrc, /setSessionCookie\(token, effectiveRemember\)/);
});

test("the remembered session is the 30-day one", () => {
  assert.match(authSrc, /REMEMBER_TTL_SECONDS = 60 \* 60 \* 24 \* 30/);
});
