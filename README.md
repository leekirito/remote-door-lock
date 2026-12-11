# ESP32 bench dashboard
This project sends test pings only. It does not unlock anything and does not collect Wi-Fi passwords. It works with the existing ESP32 sleep-ping sketch: the request feed is `lock-request`, the reply feed is `lock-status`, and payloads are `SLEEP_PING:<id>` and `SLEEP_PONG:<id>`.

## First: preview it on Windows
1. Extract the ZIP. Open a terminal in the extracted `esp32-bench-dashboard` folder (where `package.json` lives). Check `node --version` (use a supported Node.js version 22 or newer).
2. In PowerShell run `$env:MOCK="1"; npm start`. No package installation is needed.
3. Open http://localhost:3000 and click **Send test ping**. It should show **Pending**, then **Confirmed** after about 6–10 seconds. Local simulation does not contact Adafruit or the ESP32. Press Ctrl+C to stop afterward.

## Later: connect and deploy
- Put only these project files (no credentials) in a new GitHub repository. Use a Render **Web Service**, not a Static Site: the Node server keeps the Adafruit key out of the browser. [Render's Node quickstart](https://render.com/docs/deploy-node-express-app)
- Language: Node. Build: `npm install`. Start: `npm start`. Health check: `/health`. Use the generated **HTTPS** URL. Do not use free tier for an actual door.
- In Render's environment variables, set `AIO_USERNAME`, `AIO_KEY` (the replacement Active Key), and `DASHBOARD_PASSWORD` (a unique random password, at least 24 characters). Do not set `MOCK` on Render. Do not send these values in chat or commit them.
- Open the HTTPS URL and sign in as `bench` with your dashboard password. With the ESP32 running the sleep test, click **Send test ping**. Verify the exact matching reply arrives. The free Render service or ESP32 may take time to wake. This is a bench test, not a reliable entry system.
- The app only looks at the most recent Adafruit feed values. Avoid mixing manual and dashboard writes during the test. A pending request is reused for up to two minutes to avoid replacing it with another. The displayed timeout does not expire the harmless feed value. Production commands need secure device authentication, expiry and durable replay protection; none of those are provided here.
