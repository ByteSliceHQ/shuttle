---
'@swirls/shuttle': minor
---

Add an unattended headless preview browser (`browse_preview`) for both native Shuttle agents and vendor harnesses, plus per-sandbox image selection for local `microsandbox` sessions:

- `ShuttleToolbox.previewBrowser` (`access: 'read'`), `ShuttleInstructions.previewBrowser`, `createBrowsePreviewTool`, `ShuttleHost.previewBrowser`, and `defineShuttleAgent({ previewBrowser })` expose `browse_preview` (`open`, `read`, `click`, `fill`, `screenshot`, `together`, `close`) restricted to loopback preview origins and optional `allowedPorts`, with a browser of its own for each agent, backed by `agent-browser` (Chromium by default, `SHUTTLE_BROWSER_ENGINE=obscura` opt-in).
- Vendor harnesses receive `browse_preview` over Shuttle's stdio MCP server with inline PNG screenshot blocks.
- `packages/sandbox/Dockerfile.browser` layers `agent-browser` and Chromium onto the base sandbox image so standard coding sessions stay slim; `MICROSANDBOX_SANDBOXES` (`MicrosandboxPolicy` and `microsandboxSpecHeaders`) lets hosts select a per-sandbox image and size locally just as `ARCHIL_SANDBOXES` does on Archil.
