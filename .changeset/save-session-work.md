---
'@swirls/shuttle': minor
---

Saving a session's work when it stops is now part of the session. A save that fails is tried again, up to five times over a few minutes, where it used to be tried once and only leave a warning in the Worker's log. The session records what came of it in new events, `shuttle.work.save_requested`, `shuttle.work.saved` and `shuttle.work.save_failed`, and its feed says when its work could not be saved. A move that was waiting for the session to stop is no longer made if the session has started working again, and one that fails is recorded as `shuttle.sandbox.move_failed`.
