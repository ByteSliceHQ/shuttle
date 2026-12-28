---
'@swirls/shuttle': patch
---

Runs on `@swirls/looms` 0.43.2. A host that pins Looms beside Shuttle moves to 0.43.2 with this release; nothing else changes for it.

Looms 0.43.2 recovers a run whose Durable Object has lost its alarm. The object still took the alarm as set, so nothing fired, its projectors were not delivered to, and a finished session could read as running for good. An alarm that is past due is now set again the next time the object is called or its run is written to.
