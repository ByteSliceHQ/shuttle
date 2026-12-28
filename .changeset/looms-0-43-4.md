---
'@swirls/shuttle': patch
---

Runs on `@swirls/looms` 0.43.4. A host that pins Looms beside Shuttle moves to 0.43.4 with this release; nothing else changes for it.

Looms 0.43.4 fixes a step that could sit for a minute or more before it ran. A worker that took the step before the host had heard that its send went through was turned away, and the step was only sent again after a timeout.
