---
'@swirls/shuttle': patch
---

An agent message no longer offers "Open preview on port N" for a port it names only on
127.0.0.1 or [::1], since a server bound there cannot be previewed. The agents' instructions now
say so, and that a preview is served over https, so pages must open WebSockets with wss.

A session shown with no workspace above it keeps its open tabs in the browser's localStorage, under
`shuttle.tabs:<runId>`, so they come back after a reload and in another browser tab. With a
workspace, the workspace run keeps them as before.
