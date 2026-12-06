---
'@swirls/shuttle': minor
---

Shuttle runs on `@swirls/looms` 0.35.0, which it pins exactly. A host on Shuttle moves to Looms 0.35.0 with it, and takes on its breaking changes: `WaitOutcome.cause` is required and `waitOutcome` returns null for a payload whose `output` is null; `WorkflowNodeContext` has required `attempt`, `steps`, `polling` and `poll`, and `NodeResult` a `poll` case; workflow views gain a `waiting` status and `failure`; the `nodes` projection records `skipCause`; and an agent that reaches its turn limit says "The agent stopped after N turns without finishing: its limit is maxTurns: N" instead of "Max turns exceeded (N)". Shuttle itself needed no change for these.

The Archil process client returns flow-control credit when `onOutput` has taken a piece of output, not when it arrives, and waits for a promise `onOutput` returns before handing over the next piece, so a slow reader slows the sandbox's output instead of piling it up in memory; a process's exit is reported after the output before it. Archil's `detached` answer to a `detach()` now ends the process's output cleanly, and `wait()` then rejects with "Process is disconnected" instead of never settling; a `detached` nobody asked for fails the process as lost before its exit, as Archil's SDK reads it.
