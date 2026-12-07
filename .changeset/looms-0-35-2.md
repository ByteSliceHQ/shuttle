---
'@swirls/shuttle': patch
---

Runs on `@swirls/looms` 0.35.2. A host that pins Looms beside Shuttle moves to 0.35.2 with this release; nothing else changes for it.

Looms 0.35.2 emits the reply a stopped turn owes once. Before, stopping a session's agent while it had a message waiting for an answer (`stopHeadlessSession`, or the stop button) made it emit its stopped reply again on every later event, so the session never came to rest and did not answer the next message it was sent. A host that replied to the waiting messages itself before stopping a turn, to avoid this, can stop the turn alone.
