const btn = document.querySelector("#send");
const state = document.querySelector("#state");
const detail = document.querySelector("#detail");
const mode = document.querySelector("#mode");
const pause = ms => new Promise(done => setTimeout(done, ms));
async function request(url, options) {
  const res = await fetch(url, { cache: "no-store", ...options });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function show(label, description) {
  state.textContent = label;
  detail.textContent = description;
}
async function poll(id) {
  const until = Date.now() + 120_000;
  let aPollWorked = false;
  do {
    try {
      const reply = await request("/api/status?id=" + encodeURIComponent(id));
      aPollWorked = true;
      if (reply.confirmed) {
        show("Confirmed", "Matching reply: SLEEP_PONG:" + id);
        return;
      }
    } catch {
      show("Pending", "Could not check for the reply yet. Retrying…");
    }
    await pause(5000);
  } while (Date.now() < until);
  show("No reply yet", aPollWorked ? "No matching reply arrived within two minutes. Check the ESP32's Serial Monitor." : "Could not read the status feed. Check the backend or Adafruit IO connection.");
}
btn.onclick = async () => {
  btn.disabled = true;
  show("Sending", "Posting a test request…");
  try {
    const { id, reused } = await request("/api/ping", { method: "POST", headers: { "X-Bench-Request": "ping" } });
    show("Pending", (reused ? "Still waiting for " : "Sent ") + "SLEEP_PING:" + id + ". Waiting for its matching reply.");
    await poll(id);
  } catch (err) { show("Could not send", err.message); }
  finally { btn.disabled = false; }
};
request("/api/mode").then(({ mock }) => {
  mode.textContent = mock ? "LOCAL SIMULATION" : "ADAFRUIT IO";
  btn.disabled = false;
}).catch(() => show("Unavailable", "The dashboard could not connect to its backend."));
