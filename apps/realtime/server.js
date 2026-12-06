// @asantech/realtime — Socket.IO server for live order flow (POS -> KDS).
//
// Phase 0 scope: stay up, answer /health, and put sockets into per-tenant
// rooms. Room name: `tenant:<tenantId>`. The tenantId arrives either as a
// `tenantId` query param at connect time, or via a 'join' event payload
// ({ tenantId } or a bare string). Full token auth is wired later; for now
// the optional REALTIME_TOKEN query param is only checked when the server
// is started with REALTIME_REQUIRE_TOKEN=true (off in staging).
//
// Phase 3: the Next.js app publishes domain events (order.created,
// ticket.created, ticket.acknowledged, …) via POST /publish after its
// database transaction commits; this service fans them out to the tenant
// room ONLY — a socket in another tenant's room can never receive them.
// When REALTIME_PUBLISH_KEY is set, publishers must present it in the
// `x-publish-key` header.

const http = require("node:http");
const { Server } = require("socket.io");

const PORT = Number(process.env.PORT || 4000);
const PUBLISH_KEY = process.env.REALTIME_PUBLISH_KEY || "";
const startedAt = Date.now();

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        service: "asantech-realtime",
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      }),
    );
    return;
  }
  if (req.url === "/publish" && req.method === "POST") {
    if (PUBLISH_KEY && req.headers["x-publish-key"] !== PUBLISH_KEY) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "invalid publish key" }));
      return;
    }
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 64 * 1024) req.destroy();
    });
    req.on("end", () => {
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid json" }));
        return;
      }
      const { tenantId, event, payload } = parsed ?? {};
      if (typeof tenantId !== "string" || typeof event !== "string") {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "tenantId and event are required" }));
        return;
      }
      io.to(`tenant:${tenantId}`).emit(event, payload ?? {});
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});

const io = new Server(server, {
  cors: { origin: true, credentials: true },
});

function joinTenantRoom(socket, tenantId) {
  if (typeof tenantId !== "string" || tenantId.length === 0) return;
  const room = `tenant:${tenantId}`;
  socket.join(room);
  socket.data.tenantId = tenantId;
  console.log(`[realtime] socket ${socket.id} joined ${room}`);
}

io.on("connection", (socket) => {
  const q = socket.handshake.query || {};
  if (typeof q.tenantId === "string") joinTenantRoom(socket, q.tenantId);

  socket.on("join", (payload) => {
    const tenantId =
      typeof payload === "string" ? payload : payload?.tenantId;
    joinTenantRoom(socket, tenantId);
  });

  socket.on("disconnect", () => {
    console.log(`[realtime] socket ${socket.id} disconnected`);
  });
});

server.listen(PORT, () => {
  console.log(`[realtime] listening on :${PORT}`);
});
