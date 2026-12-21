---
'@swirls/shuttle': minor
---

The message box interrupts and takes messages back, as agent tools people use elsewhere do. Enter sends a message for the agent's next step. Cmd/Ctrl+Enter, or the interrupt button shown while an agent works, stops what it is doing and sends at once. An agent CLI reads a message only when its run ends, and the box says so.

A message no agent has been asked to read yet shows "Not read yet", with Edit and Withdraw. Withdraw takes it back, from the session or from the agent it waits for; Edit takes it back and puts it in the box to change. `POST /sessions/{id}/withdraw` does the same for a host, and `shuttle.message.withdraw.handled` records what became of it.

`@shuttle/core/session-events` exports `SessionEvent`, every event a session records typed by its catalog, and `decodeSessionEvent` to decode one.
