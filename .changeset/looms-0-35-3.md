---
'@swirls/shuttle': patch
---

Runs on `@swirls/looms` 0.35.3. A host that pins Looms beside Shuttle moves to 0.35.3 with this release; nothing else changes for it.

Looms 0.35.3 answers a stopped tool call where the model expects it. Before, when an agent was stopped while it waited on a tool (a conductor waiting on its worker, or a worker inside a long tool call) and a message had reached it while the tool ran, the stopped call's result was put at the end of its conversation, after that message. The model provider then refused every later turn of that agent ("tool_use ids were found without tool_result blocks immediately after"), so a session stopped with an idea steered to its agents (`stopHeadlessSession`, or the stop button) failed on the next message it was sent instead of going on.
