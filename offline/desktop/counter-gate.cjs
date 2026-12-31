// Counter gate (owner disconnect, server-side enforcement).
//
// The POS app itself listens on loopback only (127.0.0.1:3101).
// This gate is the only LAN-facing door (0.0.0.0:3100): every
// counter request passes it, and a counter the owner disconnected
// is refused here — mid-session, after restarts, and even if
// someone opens the main computer address directly in a browser.
// Before this, disconnect was only a flag in the discovery reply:
// the counter app showed the disconnected screen voluntarily, but
// the POS API stayed open to that computer.
//
// Only the heartbeat / connect-status paths stay open for a
// blocked counter, so it can tell "disconnected by owner" apart
// from "main server is off" and reopen by itself on reconnect.
// Nothing is deleted and no session is invalidated: reconnecting
// from the main computer restores the counter exactly as it was,
// draft and login included.

const http = require("node:http");
const net = require("node:net");
const { isLoopbackAddress } = require("./connected-systems.cjs");

const GATE_PORT = 3100;
const INTERNAL_APP_PORT = 3101;

// Heartbeat / connect status only. Everything else — pages, API,
// realtime upgrade — is refused for a disconnected counter.
const ALWAYS_ALLOWED_PATHS = new Set(["/api/health", "/api/counter-status"]);

const DISCONNECTED_MESSAGE =
  "Main server disconnected. This counter has been disconnected " +
  "from the main server. Please ask the owner to connect it again " +
  "from the main computer (Counter History > Connected Systems > Connect).";

function pathnameOf(url) {
  try {
    return new URL(url || "/", "http://gate").pathname;
  } catch {
    return "/";
  }
}

// Pure decision, unit-tested: loopback (the main computer itself)
// is never blocked; a blocked LAN address may only heartbeat.
function gateDecision({ remoteAddress, url, blocked, isLoopback = isLoopbackAddress }) {
  if (isLoopback(remoteAddress)) return "allow";
  if (!blocked) return "allow";
  if (ALWAYS_ALLOWED_PATHS.has(pathnameOf(url))) return "allow";
  return "block";
}

function sendBlocked(req, res) {
  const path = pathnameOf(req.url);
  res.writeHead(403, {
    "Cache-Control": "no-store",
    "Content-Type": path.startsWith("/api/")
      ? "application/json"
      : "text/html; charset=utf-8",
  });
  if (path.startsWith("/api/")) {
    res.end(JSON.stringify({ ok: false, error: DISCONNECTED_MESSAGE, disconnected: true }));
  } else {
    res.end(
      "<!doctype html><html><head><meta charset=\"utf-8\">" +
      "<title>Main server disconnected</title></head>" +
      "<body style=\"font-family:Segoe UI,Arial,sans-serif;background:#3d0f0f;" +
      "color:#fff;display:flex;flex-direction:column;align-items:center;" +
      "justify-content:center;height:100vh;margin:0;text-align:center;padding:24px\">" +
      "<h1>Main server disconnected</h1>" +
      "<p>This counter has been disconnected from the main server.<br>" +
      "Please ask the owner to connect it again from the main computer " +
      "(Counter History &gt; Connected Systems &gt; Connect).</p>" +
      "<p>Your bill and shop data are safe.</p></body></html>",
    );
  }
}

// isBlockedAddress(address) is consulted on EVERY request, so an
// owner disconnect or reconnect takes effect on the counter's
// very next request — no restart of either computer.
function createCounterGate({ targetPort = INTERNAL_APP_PORT, isBlockedAddress, log = () => {}, isLoopback = isLoopbackAddress }) {
  const blockedNow = (req) => {
    try {
      return !!isBlockedAddress(req.socket.remoteAddress);
    } catch {
      return false;
    }
  };
  const server = http.createServer((req, res) => {
    if (gateDecision({ remoteAddress: req.socket.remoteAddress, url: req.url, blocked: blockedNow(req), isLoopback }) === "block") {
      log(`Disconnected counter ${req.socket.remoteAddress} refused: ${req.method} ${pathnameOf(req.url)}`);
      return sendBlocked(req, res);
    }
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: targetPort,
        method: req.method,
        path: req.url,
        headers: {
          ...req.headers,
          host: req.headers.host || `127.0.0.1:${targetPort}`,
          // The gate is the only witness that saw the real socket
          // address. Stamp it over any client-supplied value so
          // the app can distinguish this machine from a counter
          // without trusting a forgeable Host header.
          "x-cc-remote-address": req.socket.remoteAddress || "",
        },
      },
      (up) => {
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      }
      res.end(JSON.stringify({ ok: false, error: "Main server is starting. Please wait." }));
    });
    req.pipe(upstream);
  });
  // Realtime / websocket upgrades follow the same rule: a blocked
  // counter gets no socket; an allowed one is piped through raw.
  server.on("upgrade", (req, socket, head) => {
    if (gateDecision({ remoteAddress: socket.remoteAddress, url: req.url, isLoopback, blocked: (() => { try { return !!isBlockedAddress(socket.remoteAddress); } catch { return false; } })() }) === "block") {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const upstream = net.connect(targetPort, "127.0.0.1", () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      upstream.write(lines.join("\r\n") + "\r\n\r\n");
      if (head && head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  server.on("error", (e) => log(`Counter gate: ${e.message}`));
  return server;
}

module.exports = {
  GATE_PORT,
  INTERNAL_APP_PORT,
  ALWAYS_ALLOWED_PATHS,
  DISCONNECTED_MESSAGE,
  gateDecision,
  createCounterGate,
};
