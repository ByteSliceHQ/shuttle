---
'@swirls/shuttle': minor
---

The session and reflect catalogs are exported from `@swirls/shuttle/core/session` and `@swirls/shuttle/core/reflect`, and `@swirls/shuttle/core/session-events` exports `SessionEvent`, the typed union of every event a session's run records, with `SessionEventOf<type>`. Every reducer writes its state type, so a key the state does not declare is a type error.
