const http = require("node:http");
const { createHash, timingSafeEqual } = require("node:crypto");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const mock = process.env.MOCK === "1";
const { AIO_USERNAME, AIO_KEY, DASHBOARD_PASSWORD } = process.env;
if (!mock && (!AIO_USERNAME || !AIO_KEY || !DASHBOARD_PASSWORD || DASHBOARD_PASSWORD.length < 24)) {
  console.error("Set AIO_USERNAME, AIO_KEY and a unique DASHBOARD_PASSWORD (24+ characters). For a local simulation, set MOCK=1.");
  process.exit(1);
}
const digest = str => createHash("sha256").update(str).digest();
const expected = digest("Basic " + Buffer.from("bench:" + DASHBOARD_PASSWORD).toString("base64"));
const assets = new Map([["/", ["index.html", "text/html"]], ["/app.js", ["app.js", "text/javascript"]], ["/style.css", ["style.css", "text/css"]]]
  .map(([route, [name, type]]) => [route, [readFileSync(path.join(__dirname, "public", name)), type]]));
const idPattern = /^[1-9][0-9]{0,9}$/;
const responses = new Map([["ping", "SLEEP_PONG"], ["lock", "BENCH_LOCKED"], ["unlock", "BENCH_UNLOCKED"]]);
const matches = (record, action, id) => record?.value === responses.get(action) + ":" + id;
function decodeRequest(record) {
  const value = record?.value || "";
  const ping = /^SLEEP_PING:([1-9][0-9]{0,9})$/.exec(value);
  if (ping) return { id: ping[1], action: "ping", expiresAt: Date.parse(record.created_at) + 120_000 };
  const cmd = /^BENCH_(LOCK|UNLOCK):([1-9][0-9]{0,9}):([0-9]{10})$/.exec(value);
  return cmd ? { id: cmd[2], action: cmd[1].toLowerCase(), expiresAt: Number(cmd[3]) * 1000 } : null;
}
let mockRequest, mockReply, posting = false, lastId = 0;

async function aio(key, method = "GET", value) {
  const suffix = method === "GET" ? "?limit=1" : "";
  const url = "https://io.adafruit.com/api/v2/" + encodeURIComponent(AIO_USERNAME) + "/feeds/" + key + "/data" + suffix;
  const r = await fetch(url, {
    method, redirect: "error", signal: AbortSignal.timeout(8_000),
    headers: { "X-AIO-Key": AIO_KEY, "Content-Type": "application/json" },
    ...(value == null ? {} : { body: JSON.stringify({ value }) })
  });
  if (!r.ok) throw new Error("Adafruit IO returned HTTP " + r.status);
  const data = await r.json();
  return method === "GET" ? data[0] : data;
}
async function latest(key) {
  return mock ? (key === "lock-request" ? mockRequest : mockReply) : aio(key);
}
async function sendRequest(action, id, expires) {
  const value = action === "ping" ? "SLEEP_PING:" + id : "BENCH_" + action.toUpperCase() + ":" + id + ":" + expires;
  if (!mock) return aio("lock-request", "POST", value);
  mockRequest = { value, created_at: new Date().toISOString() };
  setTimeout(() => { mockReply = { value: responses.get(action) + ":" + id, created_at: new Date().toISOString() }; }, 6000);
}
function safeJson(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (req.method === "GET" && req.url === "/health") return safeJson(res, 200, { live: true });
  if (!mock && !timingSafeEqual(digest(req.headers.authorization || ""), expected)) {
    res.setHeader("WWW-Authenticate", 'Basic realm="ESP32 bench dashboard", charset="UTF-8"');
    return safeJson(res, 401, { error: "Sign in to the dashboard." });
  }
  try {
    const url = new URL(req.url, "http://localhost");
    const route = url.pathname;
    if (req.method === "GET" && assets.has(route)) {
      const [data, type] = assets.get(route);
      res.writeHead(200, { "Content-Type": type + "; charset=utf-8" }); res.end(data); return;
    }
    if (req.method === "GET" && route === "/api/mode") return safeJson(res, 200, { mock });
    if (req.method === "POST" && (route === "/api/ping" || route === "/api/bench/lock" || route === "/api/bench/unlock")) {
      const action = route.split("/").at(-1);
      if (req.headers["x-bench-request"] !== action || (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin"))
        return safeJson(res, 403, { error: "Send commands from the dashboard." });
      if (posting) return safeJson(res, 409, { error: "Another request is being sent." });
      posting = true;
      try {
        const [previous, reply] = await Promise.all([latest("lock-request"), latest("lock-status")]);
        const prev = decodeRequest(previous);
        if (prev && Date.now() < prev.expiresAt && !matches(reply, prev.action, prev.id)) {
          if (prev.action !== action) return safeJson(res, 409, { error: "A different bench request is still pending. Wait for it to finish or expire." });
          return safeJson(res, 200, { id: prev.id, reused: true, expiresAt: prev.expiresAt });
        }
        const now = Math.floor(Date.now() / 1000);
        const id = Math.max(now, lastId + 1, (Number(prev?.id) || 0) + 1);
        if (id > 2147483647 || id > now + 5) return safeJson(res, 409, { error: "Previous ID is ahead of the server clock. Try in a few seconds." });
        const expires = now + 120;
        await sendRequest(action, id, expires);
        lastId = id;
        return safeJson(res, 201, { id: String(id), reused: false, expiresAt: expires * 1000 });
      } finally { posting = false; }
    }
    if (req.method === "GET" && route === "/api/status") {
      const id = url.searchParams.get("id") || "";
      const action = url.searchParams.get("action") || "ping";
      if (!idPattern.test(id) || !responses.has(action)) return safeJson(res, 400, { error: "Invalid test ID or action." });
      const reply = await latest("lock-status");
      const confirmed = matches(reply, action, id);
      return safeJson(res, 200, { confirmed, confirmedAt: confirmed ? reply.created_at : null, value: confirmed ? reply.value : null });
    }
    return safeJson(res, 404, { error: "Not found." });
  } catch (err) {
    console.error(err.name, err.message);
    return safeJson(res, 502, { error: "Could not check Adafruit IO. Check the configuration and try again." });
  }
});
server.listen(Number(process.env.PORT || 3000), mock ? "127.0.0.1" : "0.0.0.0");
