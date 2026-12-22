---
'@swirls/shuttle': minor
---

An agent in a long session keeps sight of what it was last asked for. A helper's report and the plan a host gives are marked as reports, so they no longer take the place of the person's latest request when the conversation is summarized. `session_status` returns that request as `latestRequest` beside the task the agent started with, and `query_events` leaves billing events out unless `typePrefix` names them.
