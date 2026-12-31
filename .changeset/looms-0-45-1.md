---
'@swirls/shuttle': patch
---

Runs on `@swirls/looms` 0.45.1. A host that pins Looms beside Shuttle moves to 0.45.1 with this
release.

A session whose turns are stopped three times, or restarted and then stopped, no longer ends for good
at the next message. A session that has already failed that way stays failed.
