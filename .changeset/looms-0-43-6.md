---
'@swirls/shuttle': patch
---

Runs on `@swirls/looms` 0.43.6. A host that pins Looms beside Shuttle moves to 0.43.6 with this release; nothing else changes for it.

Looms 0.43.5 fixes a retry, timer or delivery on Cloudflare that could come 5 to 50 seconds late, or not at all, when an alarm fired on the exact millisecond it was set for. Looms 0.43.6 fixes a canceled run that kept asking its finished child runs to stop until the host refused the calls.
