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
const matches = (record, id) => record?.value === "SLEEP_PONG:" + id;
const withinWait = recordedAt => Number.isFinite(Date.parse(recordedAt)) && Date.now() - Date.parse(recordedAt) < 120_000;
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
async function sendPing(id) {
  const value = "SLEEP_PING:" + id;
  if (!mock) return aio("lock-request", "POST", value);
  mockRequest = { value, created_at: new Date().toISOString() };
  setTimeout(() => { mockReply = { value: "SLEEP_PONG:" + id, created_at: new Date().toISOString() }; }, 6000);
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
    if (req.method === "POST" && route === "/api/ping") {
      // Same-origin UI only; no CORS or public request endpoint.
      if (req.headers["x-bench-request"] !== "ping" || (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin"))
        return safeJson(res, 403, { error: "Send pings from the dashboard." });
      if (posting) return safeJson(res, 409, { error: "Another request is being sent." });
      posting = true;
      try {
        const [previous, reply] = await Promise.all([latest("lock-request"), latest("lock-status")]);
        const prevId = /^SLEEP_PING:([1-9][0-9]{0,9})$/.exec(previous?.value || "")?.[1];
        if (prevId && withinWait(previous.created_at) && !matches(reply, prevId))
          return safeJson(res, 200, { id: prevId, reused: true });
        const id = Math.max(Math.floor(Date.now() / 1000), lastId + 1, (Number(prevId) || 0) + 1);
        if (id > 2147483647) return safeJson(res, 409, { error: "Test ID is outside the ESP32 sketch's range." });
        await sendPing(id);
        lastId = id;
        return safeJson(res, 201, { id: String(id), reused: false });
      } finally { posting = false; }
    }
    if (req.method === "GET" && route === "/api/status") {
      const id = url.searchParams.get("id") || "";
      if (!idPattern.test(id)) return safeJson(res, 400, { error: "Invalid test ID." });
      const reply = await latest("lock-status");
      return safeJson(res, 200, { confirmed: matches(reply, id), confirmedAt: matches(reply, id) ? reply.created_at : null });
    }
    return safeJson(res, 404, { error: "Not found." });
  } catch (err) {
    console.error(err.name, err.message);
    return safeJson(res, 502, { error: "Could not check Adafruit IO. Check the configuration and try again." });
  }
});
server.listen(Number(process.env.PORT || 3000), mock ? "127.0.0.1" : "0.0.0.0");
