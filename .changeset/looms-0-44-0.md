---
'@swirls/shuttle': minor
---

Runs on `@swirls/looms` 0.44.0. A host that pins Looms beside Shuttle moves to 0.44.0 with this release; nothing else changes for it.

A session now rides out an outage of what it depends on. Work the queue refuses is sent again for about an hour instead of failing within seconds, and a session's events are delivered for as long as it takes instead of being given up on after about two minutes.
