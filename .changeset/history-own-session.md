---
'@swirls/shuttle': minor
---

An agent's history tools read only its own session. `session_status`, `query_events` and `friction` refuse a `runId` other than the session or its reflection, where before they read any run whose id they were given, in any organization. `run_tree` lists the session's own runs and no longer takes a `correlationId`. A session pointed at with `@` still reaches the agents as a digest, checked against what the sender may open.
