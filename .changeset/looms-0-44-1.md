---
'@swirls/shuttle': patch
---

Runs on `@swirls/looms` 0.44.1. A host that pins Looms beside Shuttle moves to 0.44.1 with this release; nothing else changes for it.

Looms 0.44.1 gives a Cloudflare Queue send 15 seconds to be answered, then sends the same attempt again. Before, a send that was never answered held up its run for 15 minutes.
