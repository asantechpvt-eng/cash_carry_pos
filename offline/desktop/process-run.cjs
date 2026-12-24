// Cold-start ki jad (owner Dec 24, 2026: "jugar walay hal se
// nahi ho raha, permanent solution karo"): restart ke baad
// wala loading circle kisi cursor setting se nahi aata —
// Windows woh circle tab dikhata hai jab app ka main (UI)
// process khud busy/freeze ho aur window ke messages ka
// jawab na de. Hamari apni boot chain mein woh freeze ham
// khud banate thay: stale process ki pehchan aur kill ke
// liye tasklist/taskkill SPAWNSYNC se chalte thay — slow
// shop PC (antivirus ke sath) par har sync spawn main
// process ko seconds tak rok deta tha, aur ye sab bilkul
// cold start ke doran hota tha (window khul raha hai,
// launcher start ho raha hai). UI thread ruka = window
// jawab nahi deti = Windows busy circle dikhata hai.
//
// Pakka hal isi liye startup ko halka karna hai, cursor ko
// chhupana nahi: boot ke raste ki HAR process call async
// (spawn, kabhi spawnSync nahi) taake main process hamesha
// window ke messages ka jawab deta rahe. Ye module usi ke
// helpers hai — runCapture kabhi reject nahi karta, timeout
// par process kill karke null code deta hai.

// tasklist /FO CSV output mein hamari app ki pehchan: image
// name mein Cash/Carry/Offline POS/electron aaye tab hi woh
// pid hamara hai — pid reuse par kisi aur program ko kabhi
// haath nahi lagta (purana sync code bhi yahi check karta
// tha, ab pure function hai taake pin ho sakay).
function tasklistShowsPos(stdout) {
  return /Cash|Carry|Offline POS|electron/i.test(String(stdout || ""));
}

function runCapture(cmd, args, { timeoutMs = 10_000 } = {}) {
  return new Promise((resolve) => {
    let child = null;
    let out = "";
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      resolve({ code, stdout: out });
    };
    try {
      const { spawn } = require("node:child_process");
      child = spawn(cmd, args, { windowsHide: true });
    } catch {
      finish(null);
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish(null);
    }, timeoutMs);
    if (timer.unref) timer.unref();
    if (child.stdout) child.stdout.on("data", (d) => { out += d; });
    child.on("error", () => { clearTimeout(timer); finish(null); });
    child.on("close", (code) => { clearTimeout(timer); finish(code ?? null); });
  });
}

// Async intezaar — main process ko block kiye baghair.
// NOTE: timer unref NAHI karte — delay ka kaam hi intezaar
// karwana hai; unref ho to jahan ye akela pending handle ho
// (masalan Node 22 ke test runner mein, ya boot ke kisi
// akelay await par) event loop pehle khaali ho jata hai aur
// waada kabhi resolve nahi hota (CI run 237/120 mein delay
// wala pin isi wajah se cancelled hua — Node 24 ka runner
// loop ko zinda rakhta hai, is liye local par nazar nahi aaya).
function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

module.exports = { tasklistShowsPos, runCapture, delay };
