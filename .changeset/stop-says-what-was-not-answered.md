---
'@swirls/shuttle': patch
---

Stopping a session says once which messages it stopped before answering, and stops only agents that are in a turn.

- A message a person sent while an agent worked (an idea folded into the brief, a task waiting behind a long command) got no reply when the session was stopped: the transcript showed only "Stopped". The agent's "Stopped" line now reads "Stopped before answering “…”. It is taken up when the session goes on.", once per message, however many agents the message reached.
- `stopHeadlessSession` (and `headlessSessions(host).stop`) stops only agents in a turn: with a model call to make, a tool call or child agent to wait on, or a message to answer. An agent at rest has no turn to stop, so a session stopped twice, or ended after a stop, no longer adds another "Stopped" line for its conductor. A thread whose state does not read as a Looms agent's is stopped as before.
