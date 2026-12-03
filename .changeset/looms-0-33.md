---
'@swirls/shuttle': minor
---

Shuttle runs on `@swirls/looms` 0.33.0, which it pins exactly. A host on Shuttle moves to Looms 0.33.0 with it, and takes on Looms's breaking changes since 0.31.1: a function tool's context has the required `toolCallId`, `effectId`, `ids` and `progress`, the `conversation` and `tokenUsage` projections changed shape, and `defaultAgentCompactor` returns a promise. Shuttle's session and playbook threads read the agent events Looms added (`agent.reply`, `agent.tool.progress`, `agent.turn.retrying`), and the session header says "Signed out" when the host refuses a session's log, instead of failing on a connection state it did not know.
