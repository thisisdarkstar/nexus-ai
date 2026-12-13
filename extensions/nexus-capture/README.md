# Nexus Capture - Cross-Browser MV3 HAR 1.2 Extension (Chrome, Edge & Firefox)

Optional Manifest V3 extension that lets an operator record authenticated browser traffic in an authorized session and export **HAR 1.2 JSON** directly for import into **Nexus AI -> HTTP Studio -> Import HAR 1.2**.

## Install Unpacked

### Chrome / Edge / Brave
1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `extensions/nexus-capture/`.

### Firefox (`>= 121`)
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...** and select `extensions/nexus-capture/manifest.json`.
   *(In Firefox, if prompted on first run after install, grant extension host permissions for target sites or click **Always Allow on This Site** via the puzzle/extensions toolbar icon.)*

## Usage & Privacy

- Set an optional **Scope Host Filter**, click **Start Capture**, interact with the target application, then click **Download HAR 1.2** and import into Nexus AI.
- Sensitive headers (`Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`, `X-Auth-Token`) are **redacted by default** on export unless you explicitly uncheck credential redaction in the popup.
- Capture is strictly opt-in via the popup toggle and holds at most 400 recent entries in non-persistent background memory.
