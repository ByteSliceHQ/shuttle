---
'@swirls/shuttle': patch
---

Diagnostics after a write come back at once, and the sandbox image's agent bridge starts under Node.

Where the generated bridge is synced into a sandbox, every write of a TypeScript file waited five seconds for the language server and got no diagnostics. The bundled command started a second language server inside itself and never exited. In an image built from the bridge's own files, neither the bridge nor the diagnostics command could start at all, because their imports had no file extension.
