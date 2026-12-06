---
'@swirls/shuttle': patch
---

Runs on `@swirls/looms` 0.35.1. A host that pins Looms beside Shuttle moves to 0.35.1 with this release; nothing else changes for it.

Looms 0.35.1 settles a workflow node failed by its effect once, so a failure policy (skip, fallback or retry) acts on it once. Before, under load a skipped node could read as failed to the steps after it, a fallback could run twice or lose its value, and a retry could use up an attempt and ignore its result.
