---
'@swirls/shuttle': minor
---

A session's events are read typed end to end. The feed, the activity fold, the event list, mentions, the pull request card and the workspace's activity all decode each event by the catalog that declares it and switch on its type, in place of reading fields out of JSON. An event that does not decode is left out.

A session's start input has one schema, `SessionInputSchema` in `core/session`, which Looms checks at launch and the session's thread and feed both read. The session's wait tags have one too, `SessionWaitTagSchema`, and the event that woke a wait is decoded with `decodeSessionEventInput`.
