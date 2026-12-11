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
const remoteLock = document.querySelector("#remote-lock");
const remoteUnlock = document.querySelector("#remote-unlock");
const remoteState = document.querySelector("#remote-state");
const buttons = [btn, remoteLock, remoteUnlock];
const enable = enabled => buttons.forEach(button => { button.disabled = !enabled; });

async function poll(id, action, expiresAt, update) {
  let aPollWorked = false;
  // Allow one final check after expiry for an acknowledgement already in the feed.
  do {
    try {
      const reply = await request("/api/status?id=" + encodeURIComponent(id) + "&action=" + action);
      aPollWorked = true;
      if (reply.confirmed) {
        update("Confirmed", "ESP32 reply: " + reply.value);
        return;
      }
    } catch {
      update("Pending", "Could not check for the reply yet. Retrying…");
    }
    if (Date.now() >= expiresAt) break;
    await pause(5000);
  } while (true);
  update("No confirmation", aPollWorked ? "The test window ended without a matching reply. Check Serial Monitor." : "Could not read the status feed. Check the backend connection.");
}

async function runTest(action) {
  const update = action === "ping" ? show : (label, detail) => {
    remoteState.textContent = label + " · " + detail;
  };
  enable(false);
  update("Sending", "Posting a bench request…");
  try {
    const route = action === "ping" ? "/api/ping" : "/api/bench/" + action;
    const { id, reused, expiresAt } = await request(route, { method: "POST", headers: { "X-Bench-Request": action } });
    update("Pending", (reused ? "Still waiting for request " : "Sent request ") + id + ".");
    await poll(id, action, expiresAt || Date.now() + 120000, update);
  } catch (err) { update("Could not send", err.message); }
  finally { enable(true); }
}
btn.onclick = () => runTest("ping");
remoteLock.onclick = () => runTest("lock");
remoteUnlock.onclick = () => runTest("unlock");
request("/api/mode").then(({ mock }) => {
  mode.textContent = mock ? "LOCAL SIMULATION" : "ADAFRUIT IO";
  enable(true);
}).catch(() => show("Unavailable", "The dashboard could not connect to its backend."));

/* Browser-only demonstration. No demo state or actions reach /api or a lock. */
const q = selector => document.querySelector(selector);
const list = q("#phone-list");
let phones = [];
try {
  const saved = JSON.parse(localStorage.getItem("esp32-demo-phones-v1") || "[]");
  if (Array.isArray(saved)) phones = saved.slice(0, 12)
    .filter(p => p && typeof p.name === "string" && ["Android", "iPhone"].includes(p.platform))
    .map(p => ({ name: p.name.slice(0, 40), platform: p.platform, near: false }));
} catch {}
let locked = true, shut = true, waitingForDoor = false, timer = null;
let note = "Changes here stay in this browser.";
const anyNear = () => phones.some(p => p.near);

function persistPhones() {
  try {
    localStorage.setItem("esp32-demo-phones-v1", JSON.stringify(phones.map(({ name, platform }) => ({ name, platform }))));
  } catch {}
}
function updateDemoStatus() {
  q("#lock-heading").textContent = locked ? "Locked" : "Unlocked";
  q("#demo-door-state").textContent = shut ? "Door shut" : "Door open";
  q("#demo-door").textContent = shut ? "Simulate door opening" : "Simulate door closing";
  q("#demo-note").textContent = note;
  q("#demo-power").textContent = anyNear() ? "ESP32 model: awake (phone nearby)." :
    timer !== null ? "ESP32 model: 10-second grace period." : "ESP32 model: sleep eligible (no phone nearby).";
}
function requestLock() {
  waitingForDoor = !shut;
  if (shut) locked = true;
  note = shut ? "Simulated latch locked." : "Lock requested. Close the simulated door first.";
}
function presenceChanged(wasNear) {
  const isNear = anyNear();
  if (!wasNear && isNear) {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    waitingForDoor = false;
    locked = false;
    note = "First demo phone arrived. Simulated latch unlocked.";
  } else if (wasNear && !isNear) {
    note = "Last demo phone left. Waiting 10 seconds before relocking.";
    timer = setTimeout(() => {
      timer = null;
      if (!anyNear()) requestLock();
      updateDemoStatus();
    }, 10000);
  }
  updateDemoStatus();
}
function button(label, action) {
  const el = document.createElement("button");
  el.type = "button"; el.className = "secondary"; el.textContent = label;
  el.addEventListener("click", action);
  return el;
}
function renderPhones() {
  list.replaceChildren();
  if (!phones.length) {
    const row = document.createElement("li");
    row.className = "muted"; row.textContent = "No demo phones yet."; list.append(row);
    return;
  }
  phones.forEach((p, i) => {
    const row = document.createElement("li"); row.className = "phone-row";
    const label = document.createElement("span");
    label.textContent = p.name + " · " + p.platform + " · " + (p.near ? "Near" : "Away");
    const actions = document.createElement("div"); actions.className = "actions";
    const toggle = button(p.near ? "Set away" : "Set near", () => {
      const before = anyNear(); p.near = !p.near; presenceChanged(before); renderPhones();
    });
    const remove = button("Remove", () => {
      const before = anyNear(); phones.splice(i, 1); persistPhones(); presenceChanged(before); renderPhones();
      q("#phone-note").textContent = p.name + " removed from this demo.";
    });
    toggle.setAttribute("aria-label", toggle.textContent + ": " + p.name);
    remove.setAttribute("aria-label", "Remove " + p.name);
    actions.append(toggle, remove); row.append(label, actions); list.append(row);
  });
}
q("#phone-form").addEventListener("submit", event => {
  event.preventDefault();
  const form = event.currentTarget;
  const name = form.elements.phone.value.trim();
  if (!name) return;
  if (phones.length >= 12) { q("#phone-note").textContent = "Remove a demo phone before adding another."; return; }
  phones.push({ name, platform: form.elements.platform.value, near: false });
  persistPhones(); renderPhones(); form.reset();
  q("#phone-note").textContent = name + " added as a demo phone.";
});
q("#demo-unlock").addEventListener("click", () => {
  if (timer !== null) clearTimeout(timer);
  timer = null; locked = false; waitingForDoor = false;
  note = "Simulated latch unlocked."; updateDemoStatus();
});
q("#demo-lock").addEventListener("click", () => { requestLock(); updateDemoStatus(); });
q("#demo-door").addEventListener("click", () => {
  if (shut && locked) { note = "Unlock the simulated latch before opening the door."; }
  else {
    shut = !shut;
    note = shut ? "Simulated door shut." : "Simulated door open.";
    if (shut && waitingForDoor) requestLock();
  }
  updateDemoStatus();
});
renderPhones();
updateDemoStatus();
