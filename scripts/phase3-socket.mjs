// Phase 3 realtime test — raw Engine.IO (polling) client, no deps.
// Proves the tenant-room wall end to end: while a till order is created
// for tenant A, a socket in tenant A's room receives order.created +
// ticket.created, a socket in tenant B's room receives NOTHING about it,
// and the kitchen's acknowledgement rings tenant A's room too.
// Env: APP_BASE, RT_BASE (default http://realtime:4000).

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const RT_BASE = process.env.RT_BASE || "http://realtime:4000";
const file = process.argv[2];
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}
const TS = Date.now().toString(36);

let failures = 0;
function report(ok, label, evidence) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label} — ${evidence}`);
  if (!ok) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Listener {
  constructor(tenantId) {
    this.tenantId = tenantId;
    this.events = [];
    this.sid = null;
    this.stopped = false;
  }
  url() {
    return `${RT_BASE}/socket.io/?EIO=4&transport=polling&tenantId=${this.tenantId}`;
  }
  async connect() {
    const res = await fetch(`${this.url()}&t=${Date.now()}`);
    const text = await res.text();
    const data = JSON.parse(text.slice(text.indexOf("{")));
    this.sid = data.sid;
    await this.post("40"); // namespace connect; room join is via query param
    await this.pollOnce(3000);
  }
  async post(body) {
    await fetch(`${this.url()}&sid=${this.sid}`, {
      method: "POST",
      headers: { "content-type": "text/plain; charset=utf-8" },
      body,
    }).catch(() => {});
  }
  ingest(text) {
    for (const pkt of text.split("\x1e")) {
      if (!pkt) continue;
      if (pkt === "2") {
        void this.post("3"); // pong
        continue;
      }
      if (pkt.startsWith("42")) {
        try {
          const [ev, payload] = JSON.parse(pkt.slice(2));
          this.events.push({ ev, payload });
        } catch { /* not an event packet */ }
      }
    }
  }
  async pollOnce(timeoutMs) {
    try {
      const res = await fetch(`${this.url()}&sid=${this.sid}`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      this.ingest(await res.text());
    } catch { /* long-poll timeout — loop again */ }
  }
  async runFor(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end && !this.stopped) {
      await this.pollOnce(6000);
    }
  }
  async waitFor(pred, timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const hit = this.events.find(pred);
      if (hit) return hit;
      await sleep(120);
    }
    return null;
  }
}

async function login(email, password) {
  const res = await fetch(`${APP_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const set = res.headers.get("set-cookie") || "";
  const m = set.match(/asantech_session=([^;]+)/);
  return m ? `asantech_session=${m[1]}` : null;
}
async function call(cookie, method, path, body) {
  const res = await fetch(`${APP_BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const cookieA = await login(cfg.A_EMAIL, cfg.A_PASSWORD);
if (!cookieA) {
  console.log("FAIL  R0. could not log in tenant A");
  process.exit(1);
}

// Prepare a sale for tenant A.
const branchesA = await call(cookieA, "GET", "/api/branches");
const branchId = branchesA.data?.branches?.[0]?.id;
const item = await call(cookieA, "POST", "/api/menu/items", {
  name: `P3 Socket Fries ${TS}`, price: "300",
});
const itemId = item.data?.item?.id;
let sessionId = null;
{
  let open = await call(cookieA, "POST", "/api/till/sessions", {
    branchId, openingFloatPaisa: 0,
  });
  if (open.status === 409 && open.data?.session?.id) {
    const oldId = open.data.session.id;
    const detail = await call(cookieA, "GET", `/api/till/sessions/${oldId}`);
    const expected = detail.data?.summary?.expected_paisa ?? 0;
    await call(cookieA, "POST", `/api/till/sessions/${oldId}/close`, { blindCountPaisa: expected });
    open = await call(cookieA, "POST", "/api/till/sessions", {
      branchId, openingFloatPaisa: 0,
    });
  }
  sessionId = open.data?.session?.id;
}
if (!branchId || !itemId || !sessionId) {
  console.log(`FAIL  R0. setup incomplete branch=${branchId} item=${itemId} session=${sessionId}`);
  process.exit(1);
}

// Both rooms listen BEFORE the sale happens.
const listenerA = new Listener(cfg.A_TENANT_ID);
const listenerB = new Listener(cfg.B_TENANT_ID);
await listenerA.connect();
await listenerB.connect();
const runA = listenerA.runFor(25000);
const runB = listenerB.runFor(25000);

const created = await call(cookieA, "POST", "/api/till/orders", {
  branchId, tillSessionId: sessionId, type: "takeaway",
  lines: [{ itemId, qty: 1 }],
});
const order = created.data?.order;
const ticket = (created.data?.tickets ?? [])[0];
report(created.status === 201 && Boolean(ticket?.id),
  "R1. order created with a kitchen ticket", `status=${created.status} ticket=${ticket?.id}`);

const gotTicket = await listenerA.waitFor(
  (e) => e.ev === "ticket.created" && e.payload?.orderId === order?.id,
  15000,
);
report(Boolean(gotTicket),
  "R2. tenant A socket received ticket.created for the order, live",
  `events so far: ${listenerA.events.map((e) => e.ev).join(",") || "none"}`);

const gotOrder = await listenerA.waitFor(
  (e) => e.ev === "order.created" && e.payload?.orderId === order?.id,
  5000,
);
report(Boolean(gotOrder), "R3. tenant A socket received order.created", `found=${Boolean(gotOrder)}`);

if (ticket?.id) {
  await call(cookieA, "POST", `/api/kds/tickets/${ticket.id}/acknowledge`);
  const gotAck = await listenerA.waitFor(
    (e) => e.ev === "ticket.acknowledged" && e.payload?.ticketId === ticket.id,
    15000,
  );
  report(Boolean(gotAck),
    "R4. tenant A socket received ticket.acknowledged after the kitchen ack",
    `found=${Boolean(gotAck)}`);
} else {
  report(false, "R4. no ticket to acknowledge", "skipped");
}

// Give B every chance to (wrongly) receive something, then judge.
await sleep(2500);
listenerA.stopped = true;
listenerB.stopped = true;
await Promise.race([Promise.allSettled([runA, runB]), sleep(8000)]);
const bLeaks = listenerB.events.filter(
  (e) => JSON.stringify(e.payload ?? {}).includes(order?.id ?? "___none___"),
);
const bTicketEvents = listenerB.events.filter((e) => e.ev.startsWith("ticket."));
report(bLeaks.length === 0 && bTicketEvents.length === 0,
  "R5. tenant B socket received NOTHING about tenant A's order (room isolation)",
  `B events=${listenerB.events.length} leaks=${bLeaks.length} ticketEvents=${bTicketEvents.length}`);

console.log(failures === 0 ? "== PHASE3 SOCKET: ALL PASSED ==" : `== PHASE3 SOCKET: ${failures} FAILED ==`);
process.exit(failures ? 1 : 0);
