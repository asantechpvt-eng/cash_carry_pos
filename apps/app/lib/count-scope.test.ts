import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findScopeConflict,
  scopeConflictMessage,
  type OpenCountScope,
} from "./count-scope.ts";

const A = "11111111-1111-1111-1111-111111111111";
const B = "22222222-2222-2222-2222-222222222222";
const open = (section_id: string | null): OpenCountScope => ({
  id: `count-${section_id ?? "all"}`,
  section_id,
});

test("no open counts — any scope may open", () => {
  assert.equal(findScopeConflict([], null), null);
  assert.equal(findScopeConflict([], A), null);
});

test("an all-sections open count blocks everything", () => {
  assert.equal(findScopeConflict([open(null)], null)?.section_id, null);
  assert.notEqual(findScopeConflict([open(null)], A), null);
});

test("a section open count blocks a new all-sections count", () => {
  assert.notEqual(findScopeConflict([open(A)], null), null);
});

test("same section conflicts; a different section does not", () => {
  assert.notEqual(findScopeConflict([open(A)], A), null);
  assert.equal(findScopeConflict([open(A)], B), null);
  assert.equal(findScopeConflict([open(A), open(B)], null) === null, false);
});

test("conflict messages name the blocker plainly", () => {
  const nameOf = (id: string) => (id === A ? "BBQ" : null);
  assert.match(
    scopeConflictMessage(open(null), null, nameOf),
    /all-sections stock count is already open/,
  );
  assert.match(scopeConflictMessage(open(A), null, nameOf), /already open/);
  assert.match(
    scopeConflictMessage(open(null), A, nameOf),
    /all-sections stock count is already open/,
  );
  assert.match(scopeConflictMessage(open(A), A, nameOf), /BBQ/);
  assert.match(scopeConflictMessage(open(A), A, () => null), /this section/);
});
