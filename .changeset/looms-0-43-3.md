---
'@swirls/shuttle': patch
---

Runs on `@swirls/looms` 0.43.3. A host that pins Looms beside Shuttle moves to 0.43.3 with this release; nothing else changes for it.

Looms 0.43.3 fixes two problems with runs that launch other runs. A run no longer waits forever for a child that finished before the wait for it was recorded. Canceling a run also cancels a child it was in the middle of launching.
