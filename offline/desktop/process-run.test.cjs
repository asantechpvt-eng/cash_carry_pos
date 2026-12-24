// Cold-start jad fix ke pins (owner Dec 24, 2026: restart
// par loading circle ka permanent hal jugar se nahi, jad
// se): boot ke raste ki process pehchan/kill ab async hai
// taake Electron main (UI) process kabhi freeze na ho —
// freeze hi Windows ko busy circle dikhane par majboor
// karta tha.
const test = require("node:test");
const assert = require("node:assert/strict");
const { tasklistShowsPos, runCapture, delay } = require("./process-run.cjs");

test("tasklist pehchan: hamari app ke image names match hote hain", () => {
  assert.equal(tasklistShowsPos('"Cash & Carry Offline POS.exe","1234","Console","1","120,000 K"'), true);
  assert.equal(tasklistShowsPos('"CashCarryOfflinePOS.exe","1234","Console","1","120,000 K"'), true);
  assert.equal(tasklistShowsPos('"electron.exe","1234","Console","1","120,000 K"'), true);
});

test("tasklist pehchan: pid reuse par doosra program kabhi match nahi", () => {
  assert.equal(tasklistShowsPos('"chrome.exe","1234","Console","1","120,000 K"'), false);
  assert.equal(tasklistShowsPos('"notepad.exe","1234","Console","1","120,000 K"'), false);
  assert.equal(tasklistShowsPos("INFO: No tasks are running which match the specified criteria."), false);
  assert.equal(tasklistShowsPos(""), false);
  assert.equal(tasklistShowsPos(null), false);
  assert.equal(tasklistShowsPos(undefined), false);
});

test("runCapture: asal command ka output aur exit code deta hai, kabhi reject nahi", async () => {
  const r = await runCapture(process.execPath, ["-e", "process.stdout.write('pos-ok')"], { timeoutMs: 10_000 });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /pos-ok/);
});

test("runCapture: ghalat command par bhi resolve hota hai (code null)", async () => {
  const r = await runCapture("cc-no-such-command-xyz", [], { timeoutMs: 5_000 });
  assert.equal(r.code, null);
});

test("runCapture: timeout par process kill karke null code deta hai", async () => {
  const started = Date.now();
  const r = await runCapture(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { timeoutMs: 300 });
  assert.equal(r.code, null);
  assert.ok(Date.now() - started < 10_000, "timeout ke baad intezaar khatam ho");
});

test("delay: waade ke sath waqt par resolve hota hai", async () => {
  const started = Date.now();
  await delay(50);
  assert.ok(Date.now() - started >= 40);
});
