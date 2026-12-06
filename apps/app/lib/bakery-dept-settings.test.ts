// Phase B/D5 pure tests — bakery / department-store settings, part 2
// (lib/bakery-dept-settings.ts, migration 151).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bakeryDeptSettingsPatchIsEmpty,
  parseBakeryDeptSettingsPatch,
  resolveBakeryDeptSettings,
} from "./bakery-dept-settings.ts";

test("defaults: auto-transfer OFF, both scopes chain-wide", () => {
  assert.deepEqual(resolveBakeryDeptSettings(null), {
    bakery_auto_transfer_on_complete: false,
    dept_scheme_scope: "chain",
    dept_loyalty_scope: "chain",
  });
  assert.deepEqual(resolveBakeryDeptSettings({}), {
    bakery_auto_transfer_on_complete: false,
    dept_scheme_scope: "chain",
    dept_loyalty_scope: "chain",
  });
});

test("stored values resolve; bad scope values fall back to chain", () => {
  assert.deepEqual(
    resolveBakeryDeptSettings({
      bakery_auto_transfer_on_complete: true,
      dept_scheme_scope: "branch",
      dept_loyalty_scope: "branch",
    }),
    {
      bakery_auto_transfer_on_complete: true,
      dept_scheme_scope: "branch",
      dept_loyalty_scope: "branch",
    },
  );
  assert.equal(
    resolveBakeryDeptSettings({ dept_scheme_scope: "department" }).dept_scheme_scope,
    "chain",
  );
  assert.equal(
    resolveBakeryDeptSettings({ dept_loyalty_scope: null }).dept_loyalty_scope,
    "chain",
  );
});

test("patch parser: snake_case + camelCase, scope must be chain|branch", () => {
  assert.deepEqual(
    parseBakeryDeptSettingsPatch({
      bakeryAutoTransferOnComplete: true,
      dept_scheme_scope: "branch",
    }),
    {
      patch: {
        bakery_auto_transfer_on_complete: true,
        dept_scheme_scope: "branch",
      },
    },
  );
  assert.ok(
    "error" in
      parseBakeryDeptSettingsPatch({ dept_scheme_scope: "department" }),
  );
  assert.ok(
    "error" in
      parseBakeryDeptSettingsPatch({ bakery_auto_transfer_on_complete: "yes" }),
  );
  assert.equal(bakeryDeptSettingsPatchIsEmpty({}), true);
  assert.equal(
    bakeryDeptSettingsPatchIsEmpty({ dept_loyalty_scope: "branch" }),
    false,
  );
});
