// cursor-guard.cjs pins (owner Dec 24, 2026): circle wala
// masla app ke ANDAR se handle hoga — koi system setting nahi
// badlegi. Guard sirf tab mouseMove reassert bhejta hai jab
// window focused + visible ho aur cursor asal mein window ke
// andar ho; point hamesha window-relative hota hai.
const test = require("node:test");
const assert = require("node:assert/strict");
const { REASSERT_INTERVAL_MS, cursorReassertPoint, shouldReassert } = require("./cursor-guard.cjs");

const bounds = { x: 100, y: 50, width: 1200, height: 800 };
const base = { bounds, focused: true, minimized: false, visible: true };

test("window ke andar wale cursor ka relative point banta hai", () => {
  assert.deepEqual(cursorReassertPoint({ ...base, cursor: { x: 350, y: 250 } }), { x: 250, y: 200 });
  assert.equal(shouldReassert({ ...base, cursor: { x: 350, y: 250 } }), true);
});

test("kenare par (0,0) valid hai, bahar wala point reject hai", () => {
  assert.deepEqual(cursorReassertPoint({ ...base, cursor: { x: 100, y: 50 } }), { x: 0, y: 0 });
  assert.equal(cursorReassertPoint({ ...base, cursor: { x: 99, y: 50 } }), null);
  assert.equal(cursorReassertPoint({ ...base, cursor: { x: 1300, y: 50 } }), null);
  assert.equal(cursorReassertPoint({ ...base, cursor: { x: 350, y: 850 } }), null);
});

test("unfocused / minimized / hidden window par kabhi nahi", () => {
  const cursor = { x: 350, y: 250 };
  assert.equal(cursorReassertPoint({ ...base, cursor, focused: false }), null);
  assert.equal(cursorReassertPoint({ ...base, cursor, minimized: true }), null);
  assert.equal(cursorReassertPoint({ ...base, cursor, visible: false }), null);
});

test("missing state par null, crash nahi", () => {
  assert.equal(cursorReassertPoint(), null);
  assert.equal(cursorReassertPoint({}), null);
  assert.equal(cursorReassertPoint({ ...base, cursor: null }), null);
});

test("interval 2s hai — halka, musalsal bojh nahi", () => {
  assert.equal(REASSERT_INTERVAL_MS, 2000);
});
